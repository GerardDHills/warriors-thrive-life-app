/* Bloodstream Rush · multiplayer
 * Friends race together, each on their own phone with their own Life App profile.
 * One device creates a room and gets a 4-letter code; everyone else joins with it.
 * A TV or laptop can join as the "big screen" and show every racer's view in split screen.
 *
 * Network: peer-to-peer WebRTC through PeerJS (no game server needed; the free PeerJS
 * broker only introduces the devices). The room creator is the hub: it runs the AI
 * Warriors and relays everyone's position about 10 times a second. Each phone drives its
 * own kart, so steering always feels instant. Cleared blockages, shared crystals and
 * Team Heal are sent to everyone.
 * Add ?mplocal to the URL to test with several tabs on one computer (no internet needed).
 */
"use strict";
(() => {
  const QS_ = new URLSearchParams(location.search);
  const LOCAL = QS_.has("mplocal");
  const PREFIX = "wt-bloodstream-rush-";
  const MAX_RACERS = 4;
  const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ"; // no I or O
  const PEERJS = "https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js";

  const S = {
    role: null,        // "host" | "guest"
    code: "", myPid: "", players: [], board: 1,
    inRace: false, sendT: 0, resT: 0, sent: "",
  };
  let peer = null, hostConn = null;
  const conns = new Map(); // host: pid -> connection

  /* ---------- transport ---------- */
  function loadPeerJS() {
    if (LOCAL || window.Peer) return Promise.resolve();
    return new Promise((res, rej) => {
      const sc = document.createElement("script");
      sc.src = PEERJS; sc.onload = res; sc.onerror = () => rej(new Error("offline"));
      document.head.appendChild(sc);
    });
  }
  // A stand-in for PeerJS that links tabs of one browser (tests and demos)
  function LocalPeer(id) {
    const me = id || "p" + Math.random().toString(36).slice(2, 8);
    const h = {}, cs = new Map();
    const emit = (e, ...a) => h[e] && h[e](...a);
    const bc = new BroadcastChannel("wt-rush-local");
    const mk = (other) => {
      const ch = {};
      const c = { peer: other, open: false, on: (e, f) => (ch[e] = f),
        send: (d) => bc.postMessage({ to: other, from: me, kind: "data", d }),
        close: () => { bc.postMessage({ to: other, from: me, kind: "close" }); cs.delete(other); },
        _emit: (e, ...a) => { if (e === "open") c.open = true; ch[e] && ch[e](...a); } };
      cs.set(other, c); return c;
    };
    bc.onmessage = ({ data: m }) => {
      if (m.to !== me) return;
      if (m.kind === "hello") { const c = mk(m.from); emit("connection", c); setTimeout(() => { c._emit("open"); bc.postMessage({ to: m.from, from: me, kind: "welcome" }); }, 5); }
      else if (m.kind === "welcome") cs.get(m.from) && cs.get(m.from)._emit("open");
      else if (m.kind === "data") cs.get(m.from) && cs.get(m.from)._emit("data", m.d);
      else if (m.kind === "close") { const c = cs.get(m.from); cs.delete(m.from); c && c._emit("close"); }
    };
    const p = { id: me, on: (e, f) => (h[e] = f),
      connect(other) { const c = mk(other); bc.postMessage({ to: other, from: me, kind: "hello" }); setTimeout(() => { if (!c.open) emit("error", { type: "peer-unavailable" }); }, 1500); return c; },
      destroy() { [...cs.values()].forEach((c) => c.close()); bc.close(); }, reconnect() {} };
    setTimeout(() => emit("open", me), 5);
    return p;
  }
  const makePeer = (id) => (LOCAL ? LocalPeer(id) : new window.Peer(id, { debug: 0 }));
  const sendAll = (m, except) => { for (const [pid, c] of conns) if (pid !== except && c.open) try { c.send(m); } catch {} };
  const toHost = (m) => { if (hostConn && hostConn.open) try { hostConn.send(m); } catch {} };

  /* ---------- people ---------- */
  const nick = () => ($("mpNick").value || "").trim().slice(0, 12) || prof.nickname || "Racer";
  const meEntry = () => ({ pid: S.myPid, nick: nick(), warrior: me.warrior, kart: me.kart, watch: $("mpWatch").checked, host: S.role === "host" });
  const myEntry = () => S.players.find((p) => p.pid === S.myPid);
  // Two racers can't drive the same Warrior. Whoever picked first keeps them.
  function fixWarriors() {
    const taken = new Set();
    for (const p of S.players) {
      if (p.watch) continue;
      if (taken.has(p.warrior)) p.warrior = WARRIORS.find((w) => !taken.has(w.id)).id;
      taken.add(p.warrior);
    }
  }
  function upsert(entry) {
    const i = S.players.findIndex((p) => p.pid === entry.pid);
    if (i < 0) S.players.push(entry); else S.players[i] = { ...S.players[i], ...entry };
    // racers beyond the limit watch instead
    let n = 0; for (const p of S.players) if (!p.watch && ++n > MAX_RACERS) p.watch = true;
    fixWarriors();
  }
  function broadcastLobby() {
    const m = { t: "lobby", players: S.players, board: S.board, code: S.code };
    sendAll(m);
    adoptMe();
    if (state === "lobby") renderLobby();
  }
  // the host may have moved me to a free Warrior
  function adoptMe() {
    const e = myEntry(); if (!e) return;
    if (e.warrior !== me.warrior) { me.warrior = e.warrior; toast(`${WARRIORS.find((w) => w.id === e.warrior).name} is yours — your pick was taken`, 2400); }
    $("mpWatch").checked = !!e.watch;
  }
  // push my choices to the room
  function syncMe() {
    const e = meEntry(), key = JSON.stringify([e.nick, e.warrior, e.kart, e.watch]);
    if (key === S.sent) return; S.sent = key;
    store.set("wt-race-nick", e.nick);
    if (S.role === "host") { upsert(e); broadcastLobby(); } else toHost({ t: "pick", ...e });
  }

  /* ---------- rooms ---------- */
  function err(t) { $("mpErr").textContent = t; ["mpHost", "mpJoin"].forEach((id) => ($(id).disabled = false)); }
  async function create() {
    err(""); $("mpHost").disabled = true;
    try { await loadPeerJS(); } catch { return err("Couldn't reach the internet. Multiplayer needs a connection."); }
    S.code = Array.from({ length: 4 }, () => ALPHA[Math.floor(Math.random() * ALPHA.length)]).join("");
    peer = makePeer(PREFIX + S.code);
    peer.on("open", (id) => {
      S.role = "host"; S.myPid = id; S.players = []; S.sent = ""; S.board = me.board || 1;
      MP.live = true; upsert(meEntry()); S.sent = JSON.stringify([nick(), me.warrior, me.kart, $("mpWatch").checked]);
      go("lobby");
    });
    peer.on("connection", (c) => {
      c.on("open", () => {
        if (S.inRace) { try { c.send({ t: "full", why: "That race already started. Join when it's back in the lobby." }); } catch {} setTimeout(() => c.close(), 300); return; }
        conns.set(c.peer, c);
      });
      c.on("data", (d) => onHost(c.peer, d));
      c.on("close", () => drop(c.peer));
    });
    peer.on("error", (e) => {
      if (e.type === "unavailable-id") { peer.destroy(); create(); return; }
      if (!MP.live) err("Couldn't open a room. Check your connection and try again.");
    });
    peer.on("disconnected", () => { try { peer.reconnect(); } catch {} });
  }
  async function join() {
    const code = ($("mpCode").value || "").toUpperCase().replace(/[^A-Z]/g, "");
    if (code.length !== 4) return err("Room codes have 4 letters.");
    err(""); $("mpJoin").disabled = true;
    try { await loadPeerJS(); } catch { return err("Couldn't reach the internet. Multiplayer needs a connection."); }
    peer = makePeer();
    peer.on("open", (id) => {
      S.role = "guest"; S.myPid = id; S.code = code; S.sent = "";
      hostConn = peer.connect(PREFIX + code, { reliable: true });
      hostConn.on("open", () => { MP.live = true; const e = meEntry(); S.sent = JSON.stringify([e.nick, e.warrior, e.kart, e.watch]); toHost({ t: "hi", ...e }); });
      hostConn.on("data", onGuest);
      hostConn.on("close", () => hostGone());
    });
    peer.on("error", (e) => {
      if (e.type === "peer-unavailable") { cleanup(); err(`No room called ${code}. Check the code on your friend's screen.`); }
      else if (!MP.live) { cleanup(); err("Couldn't connect. Check your connection and try again."); }
    });
  }
  function cleanup() {
    try { peer && peer.destroy(); } catch {}
    peer = null; hostConn = null; conns.clear();
    Object.assign(S, { role: null, players: [], inRace: false, resT: 0, sent: "" });
    MP.live = false; MP.picking = false;
    document.body.classList.remove("watching");
    // put the solo-race buttons back
    $("again").textContent = "Race again"; $("restart").classList.remove("hidden");
    document.querySelectorAll('#results [data-go="pickK"]').forEach((b) => b.classList.remove("hidden"));
    $("resLearn").classList.remove("hidden");
  }
  function leave() {
    if (S.role === "host") sendAll({ t: "closed" }); else toHost({ t: "bye" });
    setTimeout(cleanup, 150);
    MP.live = false;
  }
  function drop(pid) {
    conns.delete(pid);
    const p = S.players.find((q) => q.pid === pid);
    S.players = S.players.filter((q) => q.pid !== pid);
    if (S.inRace && R) {
      const r = R.racers.find((q) => q.pid === pid);
      if (r) { r.left = true; buildProgress(); if (R.P) toast(`${r.nick || r.name} left the race`, 1800); }
      sendAll({ t: "left", pid });
    } else broadcastLobby();
    if (p && state === "lobby") renderLobby();
  }
  function hostGone() {
    if (!MP.live) return;
    const racing = S.inRace && R && R.P && (state === "race" || state === "card" || state === "pause" || state === "count");
    cleanup();
    if (racing) {
      // finish on your own: friends and the host's AI karts drop off the road
      R.racers = R.racers.filter((r) => !r.remote);
      buildProgress(); toast("The room closed. Finish the race on your own!", 2800);
    } else { go("mpMenu"); err("The room closed."); }
  }

  /* ---------- messages ---------- */
  function onHost(pid, d) {
    if (d.t === "hi" || d.t === "pick") { upsert({ pid, nick: String(d.nick || "Racer").slice(0, 12), warrior: d.warrior, kart: d.kart, watch: !!d.watch, host: false }); broadcastLobby(); }
    else if (d.t === "st") applyState(d.r);
    else if (d.t === "gone") { applyGone(d.o); sendAll(d, pid); }
    else if (d.t === "gift" || d.t === "heal") { applyGift(d); sendAll(d, pid); }
    else if (d.t === "bye") drop(pid);
  }
  function onGuest(d) {
    if (d.t === "lobby") {
      S.players = d.players; S.board = d.board; S.code = d.code;
      if (state === "mpMenu") go("lobby");
      adoptMe();
      if (state === "lobby") renderLobby();
    } else if (d.t === "start") begin(d);
    else if (d.t === "snap") for (const a of d.rs) applyState(a);
    else if (d.t === "gone") applyGone(d.o);
    else if (d.t === "gift" || d.t === "heal") applyGift(d);
    else if (d.t === "left") { const r = R && R.racers.find((q) => q.pid === d.pid); if (r) { r.left = true; buildProgress(); } }
    else if (d.t === "toLobby") { S.inRace = false; if (state === "results" || state === "watch") { music.pause(); go("lobby"); } }
    else if (d.t === "closed") hostGone();
    else if (d.t === "full") { cleanup(); go("mpMenu"); err(d.why || "That room is full."); }
  }

  /* ---------- racing ---------- */
  function start() {
    const racing = S.players.filter((p) => !p.watch);
    if (!racing.length) { $("lbNote").textContent = "Someone needs to race! Turn off 📺 on at least one device."; return; }
    fixWarriors();
    const humanW = new Set(racing.map((p) => p.warrior));
    const aiW = WARRIORS.filter((w) => !humanW.has(w.id)).map((w) => w.id);
    const kartPool = KARTS.map((k) => k.id).filter((k) => !racing.some((p) => p.kart === k)).sort(() => Math.random() - 0.5);
    const slots = [3, 4, 2, 5, 1, 6, 0], grid = new Array(7);
    racing.forEach((p, i) => (grid[slots[i]] = { w: p.warrior, kart: p.kart, kind: "human", pid: p.pid, nick: p.nick }));
    let a = 0;
    for (let i = 0; i < 7; i++) if (!grid[i]) { grid[i] = { w: aiW[a], kart: kartPool[a % kartPool.length], kind: "ai" }; a++; }
    const startZ = 40 * SEG;
    grid.forEach((g, i) => { g.z = startZ - i * 260; g.x = [-0.55, 0.55][i % 2]; });
    const m = { t: "start", board: S.board, grid };
    sendAll(m); begin(m);
  }
  function begin(m) {
    const grid = m.grid.map((g) => ({ ...g, kind: g.kind === "human" && g.pid === S.myPid ? "me" : g.kind }));
    MP.picking = false; S.inRace = true; S.resT = 0; S.sendT = 0;
    newRaceMP({ board: m.board, grid, simAI: S.role === "host" });
    document.body.classList.toggle("watching", !R.P);
    $("restart").classList.add("hidden");
    audioInit(); countdown();
  }
  const r1 = (v) => Math.round(v * 10) / 10;
  function pack(r) {
    const n = r.remote && r.net ? r.net : { z: r.z, x: r.x, sp: r.speed };
    return [r.id, Math.round(n.z), Math.round(n.x * 1000) / 1000, Math.round(n.sp), r1(r.trapped), r.seq > 0 ? 1 : 0, r1(r.stun), r1(r.boost), r.impact, r.remote ? (r.bagN || 0) : r.bag.length, r.finish == null ? null : r1(r.finish)];
  }
  function applyState(a) {
    if (!R) return;
    const r = R.racers.find((q) => q.id === a[0]);
    if (!r || r === R.P || !r.remote) return;
    r.net = { z: a[1], x: a[2], sp: a[3], at: performance.now() };
    if (r.z === 0 || Math.abs(r.z - a[1]) > 6000) r.z = a[1];
    Object.assign(r, { trapped: a[4], seq: a[5], stun: a[6], boost: a[7], impact: a[8], bagN: a[9] });
    if (a[10] != null && r.finish == null) {
      r.finish = a[10];
      if (state === "results") fillResults();
      if (R.P && r.human && R.P.finish == null) toast(`🏁 ${r.nick || r.name} finished!`, 1600);
    }
  }
  function applyGone(list) {
    if (!R) return;
    for (const [s, k] of list) { const o = SEGS[s] && SEGS[s].objs[k]; if (o && !o.gone) { o.gone = true; o.burst = R.t; } }
  }
  function applyGift(d) {
    const P = R && R.P; if (!P) return;
    if (d.t === "gift" && d.to === P.id) {
      if (P.bag.length < 3) P.bag.push(d.type); else P.boost = Math.max(P.boost, 1.5);
      const C = CRYSTALS.find((c) => c.id === d.type);
      toast(`${d.nick} shared ${C.icon} ${C.name} with you!`, 2200);
      sfx.share(); updateBag(); warriorSay(d.from, "share", true);
    }
    if (d.t === "heal" && d.ids.includes(P.id)) {
      P.stun = 0; P.trapped = 0; P.slow = 0; P.boost = Math.max(P.boost, 2);
      toast(`💚 ${d.nick} healed you!`, 2000); sfx.power();
    }
  }
  const myNick = () => (myEntry() || {}).nick || nick();
  function relay(m) { if (S.role === "host") sendAll(m); else toHost(m); }

  /* ---------- the big screen: split view, one panel per racer ---------- */
  function rects(n, w, h) {
    const g = Math.round(4 * DPR);
    if (n <= 1) return [[0, 0, w, h]];
    if (n === 2) return w >= h ? [[0, 0, (w - g) / 2, h], [(w + g) / 2, 0, (w - g) / 2, h]] : [[0, 0, w, (h - g) / 2], [0, (h + g) / 2, w, (h - g) / 2]];
    const hw = (w - g) / 2, hh = (h - g) / 2;
    return [[0, 0, hw, hh], [hw + g, 0, hw, hh], [0, hh + g, hw, hh], [hw + g, hh + g, hw, hh]];
  }
  const order = () => [...R.racers].filter((r) => !r.left).sort((a, b) => (a.finish ?? 1e9) - (b.finish ?? 1e9) || b.z - a.z);
  function label(t, x, y, px, fill, align = "left", stroke = "#3a0518") {
    ctx.font = `${Math.round(px)}px "Lilita One",sans-serif`; ctx.textAlign = align; ctx.lineJoin = "round";
    ctx.lineWidth = px * 0.16; ctx.strokeStyle = stroke; ctx.strokeText(t, x, y);
    ctx.fillStyle = fill; ctx.fillText(t, x, y);
  }
  function chip(x, y, w, h) { ctx.fillStyle = "rgba(20,6,30,.72)"; ctx.beginPath(); ctx.roundRect ? ctx.roundRect(x, y, w, h, h / 2) : ctx.rect(x, y, w, h); ctx.fill(); }
  function panelHud(r, x, y, w, h, place) {
    const u = Math.min(w, h) / 360;
    ctx.save(); ctx.translate(x, y);
    // who is driving
    ctx.font = `${Math.round(17 * u)}px "Lilita One",sans-serif`;
    const tag = `${r.nick} · ${r.name}`, tw = ctx.measureText(tag).width;
    chip(10 * u, 10 * u, tw + 52 * u, 34 * u);
    const face = img(`img/faces/${r.id}.webp`);
    if (ready(face)) { ctx.save(); ctx.beginPath(); ctx.arc(27 * u, 27 * u, 14 * u, 0, 7); ctx.clip(); ctx.drawImage(face, 13 * u, 13 * u, 28 * u, 28 * u); ctx.restore(); }
    ctx.strokeStyle = r.color; ctx.lineWidth = 2.5 * u; ctx.beginPath(); ctx.arc(27 * u, 27 * u, 14 * u, 0, 7); ctx.stroke();
    ctx.fillStyle = "#fff"; ctx.textAlign = "left"; ctx.fillText(tag, 47 * u, 33 * u);
    // the organ you're in
    const Z = ZONES[segAt(r.z).zi]; label(Z.name, w - 14 * u, 33 * u, 16 * u, "#fff7ef", "right");
    // place, big and bold
    const ord = ordinal(place), num = String(place), suf = ord.slice(num.length);
    const big = 62 * u;
    label(num, 16 * u, h - 46 * u, big, place === 1 ? "#ffc23d" : place <= 3 ? "#ff8a3d" : "#5ee7ff");
    ctx.font = `${Math.round(big)}px "Lilita One",sans-serif`; const nw = ctx.measureText(num).width;
    label(suf, 18 * u + nw, h - 46 * u, big * 0.45, place === 1 ? "#ffc23d" : place <= 3 ? "#ff8a3d" : "#5ee7ff");
    // impact and crystals
    chip(14 * u, h - 38 * u, 150 * u, 28 * u);
    ctx.font = `${Math.round(15 * u)}px "Lilita One",sans-serif`; ctx.fillStyle = "#fff"; ctx.textAlign = "left";
    ctx.fillText(`💎 ${r.impact}   🎒 ${r.bagN || 0}/3`, 24 * u, h - 18 * u);
    // progress bar along the bottom
    const pw = w * 0.42, px = w - pw - 16 * u, py = h - 26 * u;
    ctx.fillStyle = "rgba(0,0,0,.45)"; ctx.fillRect(px, py, pw, 8 * u);
    ctx.fillStyle = r.color; ctx.fillRect(px, py, pw * clamp(r.z / TRACK_LEN, 0, 1), 8 * u);
    if (r.finish != null) label("FINISHED! 🏁", w / 2, h * 0.42, 40 * u, "#ffc23d", "center");
    else if (r.trapped > 0) label("Caught by The Society!", w / 2, h * 0.3, 20 * u, "#ff4361", "center");
    else if (r.seq > 0) label("Stuck in the spleen! 🌀", w / 2, h * 0.3, 20 * u, "#c79bff", "center");
    ctx.restore();
  }
  function standings(x, y, w, h) {
    const u = Math.min(w, h) / 360;
    ctx.save(); ctx.translate(x, y);
    const g = ctx.createLinearGradient(0, 0, w, h); g.addColorStop(0, "#541e5a"); g.addColorStop(1, "#240a28");
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
    label("Standings", w / 2, 40 * u, 28 * u, "#ffc23d", "center");
    const rows = order(), rh = Math.min(34 * u, (h - 110 * u) / rows.length);
    rows.forEach((r, i) => {
      const ry = 60 * u + i * rh;
      if (r.human) { ctx.fillStyle = "rgba(255,194,61,.16)"; ctx.fillRect(w * 0.1, ry, w * 0.8, rh - 3 * u); }
      const f = img(`img/faces/${r.id}.webp`), cy = ry + rh / 2 - 1.5 * u, rr = rh * 0.38;
      ctx.font = `${Math.round(rh * 0.5)}px "Lilita One",sans-serif`; ctx.fillStyle = "#fff"; ctx.textAlign = "left";
      ctx.fillText(String(i + 1), w * 0.13, cy + rh * 0.18);
      if (ready(f)) { ctx.save(); ctx.beginPath(); ctx.arc(w * 0.24, cy, rr, 0, 7); ctx.clip(); ctx.drawImage(f, w * 0.24 - rr, cy - rr, rr * 2, rr * 2); ctx.restore(); }
      ctx.fillStyle = r.human ? "#ffc23d" : "#fff7ef";
      ctx.fillText(r.nick ? `${r.nick} (${r.name})` : r.name, w * 0.24 + rr + 8 * u, cy + rh * 0.18);
      ctx.textAlign = "right"; ctx.fillStyle = "#5dffa0"; ctx.fillText(`${r.impact} 💎`, w * 0.88, cy + rh * 0.18);
    });
    label(`Room ${S.code}`, w / 2, h - 18 * u, 18 * u, "#5ee7ff", "center");
    ctx.restore();
  }
  function renderSplit() {
    ctx.fillStyle = "#12040e"; ctx.fillRect(0, 0, W, H);
    const hs = R.racers.filter((r) => r.human && !r.left);
    if (!hs.length) { label("Waiting for racers…", W / 2, H / 2, 40 * DPR, "#ffc23d", "center"); return; }
    const box = rects(hs.length, W, H), ord = order();
    hs.forEach((r, i) => { const [x, y, w, h] = box[i]; renderView(r, x, y, w, h); panelHud(r, x, y, w, h, ord.indexOf(r) + 1); });
    if (hs.length === 3) standings(...box[3]);
  }

  /* ---------- lobby ---------- */
  function renderLobby() {
    $("lbCode").textContent = S.code;
    const host = S.role === "host";
    $("lbPlayers").innerHTML = S.players.map((p) => {
      const W_ = WARRIORS.find((w) => w.id === p.warrior), K = KART[p.kart] || KARTS[0];
      return `<div class="lb-p${p.pid === S.myPid ? " me" : ""}" style="--wc:${p.watch ? "#5ee7ff" : W_.color}">
        ${p.watch ? `<div class="lb-tv">📺</div>` : `<img class="lb-face" src="img/faces/${W_.id}.webp" alt="">`}
        <div class="lb-who"><b>${esc(p.nick)}${p.pid === S.myPid ? " (you)" : ""}</b><span>${p.watch ? "Big screen" : `${W_.name} · ${K.name}`}</span></div>
        ${p.watch ? "" : `<img class="lb-kart" src="img/karts/${K.id}.webp" alt="">`}
        ${p.host ? `<span class="lb-badge">Host</span>` : ""}</div>`;
    }).join("") + (S.players.filter((p) => !p.watch).length < MAX_RACERS ? `<p class="lb-wait">Waiting for friends… share code <b>${S.code}</b><br><small>Up to ${MAX_RACERS} racers. AI Warriors fill the other karts.</small></p>` : "");
    const mine = myEntry() || meEntry();
    $("lbMine").classList.toggle("hidden", !!mine.watch);
    $("lbBoards").innerHTML = Object.entries(BOARDS).map(([n, B]) => `<button data-b="${n}" class="${+n === +S.board ? "on" : ""}"${host ? "" : " disabled"}>Board ${n}: ${B.name}</button>`).join("");
    $("lbBoards").querySelectorAll("[data-b]").forEach((b) => (b.onclick = () => { sfx.tap(); S.board = +b.dataset.b; me.board = S.board; broadcastLobby(); }));
    $("lbStart").classList.toggle("hidden", !host);
    $("lbStart").disabled = !S.players.some((p) => !p.watch);
    $("lbNote").textContent = host ? "You're the host. Start when everyone's in." : "Waiting for the host to start the race…";
    $("lbWatchT").checked = !!mine.watch;
  }
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

  /* ---------- wiring ---------- */
  $("mpNick").value = store.get("wt-race-nick", "") || prof.nickname || "";
  $("mpBtn").addEventListener("click", () => { audioInit(); go("mpMenu"); });
  $("mpHost").addEventListener("click", create);
  $("mpJoin").addEventListener("click", join);
  $("mpCode").addEventListener("input", (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4); });
  $("mpCode").addEventListener("keydown", (e) => { if (e.key === "Enter") join(); });
  $("mpLeave").addEventListener("click", () => { leave(); go("mpMenu"); });
  $("lbStart").addEventListener("click", start);
  $("lbWarrior").addEventListener("click", () => { MP.picking = true; go("pickW"); });
  $("lbKart").addEventListener("click", () => { MP.picking = true; go("pickK"); });
  $("lbWatchT").addEventListener("change", (e) => { $("mpWatch").checked = e.target.checked; syncMe(); renderLobby(); });
  document.querySelectorAll("[data-exit]").forEach((b) => b.addEventListener("click", () => { if (MP.live) leave(); }));
  addEventListener("pagehide", () => { if (MP.live) leave(); });

  MP = {
    live: false, picking: false,
    showLobby() { MP.picking = false; if (S.role) { syncMe(); renderLobby(); } },
    takenBy() { const t = {}; for (const p of S.players) if (!p.watch && p.pid !== S.myPid) t[p.warrior] = p.nick; return t; },
    step(dt) {
      if (!S.inRace || !R) return;
      const now = performance.now();
      for (const r of R.racers) if (r.remote && r.net && !r.left) {
        const n = r.net, tz = n.z + n.sp * Math.min(0.4, (now - n.at) / 1000 + 0.05);
        r.z = Math.abs(tz - r.z) > 3000 ? tz : lerp(r.z, tz, Math.min(1, dt * 6));
        r.x = lerp(r.x, n.x, Math.min(1, dt * 8)); r.speed = n.sp;
      }
      S.sendT -= dt;
      if (S.sendT <= 0) {
        S.sendT = 0.1;
        if (S.role === "host") sendAll({ t: "snap", rs: R.racers.filter((r) => !r.left && (!r.remote || r.human)).map(pack) });
        else if (R.P) toHost({ t: "st", r: pack(R.P) });
      }
      // the big screen shows results once every racer is home
      if (!R.P && state === "watch") {
        const hs = R.racers.filter((r) => r.human && !r.left);
        if (hs.length && hs.every((r) => r.finish != null)) { if (!S.resT) S.resT = now + 3500; else if (now > S.resT) showResults(); }
      }
    },
    gone(o) { relay({ t: "gone", o: [[o.s, o.k]] }); },
    gift(r, type) { relay({ t: "gift", to: r.id, type, from: R.P.id, nick: myNick() }); },
    heal(rs) { relay({ t: "heal", ids: rs.map((r) => r.id), from: R.P.id, nick: myNick() }); },
    onResults() {
      $("again").textContent = S.role === "host" ? "Back to lobby" : "Back to lobby";
      document.querySelectorAll('#results [data-go="pickK"]').forEach((b) => b.classList.add("hidden"));
    },
    again() {
      S.inRace = false; music.pause();
      if (S.role === "host") sendAll({ t: "toLobby" });
      go("lobby");
    },
    renderSplit,
    _S: S,
  };
})();
