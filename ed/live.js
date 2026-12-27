/* Live ER link: shared by the app (writes) and ed/index.html (reads).
   The care summary is encrypted on the patient's phone with AES-256-GCM. The key sits after the # in the
   link, which browsers never send to a web server, so the database holds only unreadable text. */
(function () {
  "use strict";
  var LS = "wt-live-v1", LS_OLD = "wt-live-off-queue", LS_DEMO = "wt-live-demo";
  var cfg = window.WT_LIVE_CONFIG || {};
  var demo = !cfg.api;
  var enc = new TextEncoder(), dec = new TextDecoder();

  function b64(bytes) {
    var s = ""; for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function unb64(t) {
    var s = atob(t.replace(/-/g, "+").replace(/_/g, "/")), o = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) o[i] = s.charCodeAt(i);
    return o;
  }
  function rand(n) { return b64(crypto.getRandomValues(new Uint8Array(n))); }
  function aes(key, use) { return crypto.subtle.importKey("raw", unb64(key), "AES-GCM", false, [use]); }

  async function seal(id, key, obj) {
    var iv = crypto.getRandomValues(new Uint8Array(12));
    var ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv, additionalData: enc.encode(id) }, await aes(key, "encrypt"), enc.encode(JSON.stringify(obj))));
    var out = new Uint8Array(12 + ct.length); out.set(iv); out.set(ct, 12);
    return b64(out);
  }
  async function unseal(id, key, body) {
    var raw = unb64(body);
    var pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: raw.slice(0, 12), additionalData: enc.encode(id) }, await aes(key, "decrypt"), raw.slice(12));
    return JSON.parse(dec.decode(pt));
  }

  /* ---- where the encrypted copy is kept ---- */
  function demoAll() { try { return JSON.parse(localStorage.getItem(LS_DEMO)) || {}; } catch (e) { return {}; } }
  var demoStore = {
    ed_link_save: function (a) {
      var all = demoAll(), r = all[a.p_id];
      if (r && (r.off || r.token !== a.p_token)) throw new Error("refused");
      all[a.p_id] = { token: a.p_token, body: a.p_body, at: new Date().toISOString(), opens: r ? r.opens : 0, last: r ? r.last : null };
      localStorage.setItem(LS_DEMO, JSON.stringify(all)); return { saved_at: all[a.p_id].at };
    },
    ed_link_read: function (a) {
      var all = demoAll(), r = all[a.p_id];
      if (!r) return { state: "missing" };
      if (r.off) return { state: "off" };
      if (a.p_first) { r.opens++; r.last = new Date().toISOString(); localStorage.setItem(LS_DEMO, JSON.stringify(all)); }
      return { state: "on", body: r.body, saved_at: r.at };
    },
    ed_link_status: function (a) { var r = demoAll()[a.p_id]; return r && r.token === a.p_token ? { opens: r.opens, last_open: r.last } : null; },
    ed_link_off: function (a) { var all = demoAll(); if (all[a.p_id]) { all[a.p_id] = { off: true }; localStorage.setItem(LS_DEMO, JSON.stringify(all)); } return true; }
  };
  async function rpc(name, args) {
    if (demo) return demoStore[name](args);
    var ctl = new AbortController(), t = setTimeout(function () { ctl.abort(); }, 15000);
    try {
      var r = await fetch(cfg.api.replace(/\/$/, "") + "/rest/v1/rpc/" + name, {
        method: "POST", cache: "no-store", referrerPolicy: "no-referrer", signal: ctl.signal,
        headers: { "Content-Type": "application/json", apikey: cfg.key, Authorization: "Bearer " + cfg.key },
        body: JSON.stringify(args)
      });
      if (!r.ok) throw new Error("server " + r.status);
      return await r.json();
    } finally { clearTimeout(t); }
  }

  /* ---- the patient's phone ---- */
  function me() { try { return JSON.parse(localStorage.getItem(LS)); } catch (e) { return null; } }
  function put(o) {
    if (o) localStorage.setItem(LS, JSON.stringify(o)); else localStorage.removeItem(LS);
    window.dispatchEvent(new Event("wt-live"));
  }
  function link() { var m = me(); return m ? new URL("ed/#" + m.id + "." + m.key, location.href.split(/[?#]/)[0]).href : null; }

  // One save at a time, so an older copy can never land on top of a newer one.
  var chain = Promise.resolve();
  function publish(content) {
    chain = chain.catch(function () {}).then(async function () {
      var m = me(); if (!m) return false;
      try {
        var body = await seal(m.id, m.key, Object.assign({}, content, { v: 1, syncedAt: Date.now() }));
        await rpc("ed_link_save", { p_id: m.id, p_token: m.token, p_body: body });
        var now = me();
        if (now && now.id === m.id) put(Object.assign(now, { syncedAt: Date.now(), error: false }));
        return true;
      } catch (e) {
        var cur = me();
        if (cur && cur.id === m.id) put(Object.assign(cur, { error: true }));
        return false;
      }
    });
    return chain;
  }
  async function create(content) {
    put({ id: rand(16), key: rand(32), token: rand(32), createdAt: Date.now(), syncedAt: null, error: false });
    return publish(content);
  }
  // Turning a link off is remembered and retried until the server confirms it.
  function queue() { try { return JSON.parse(localStorage.getItem(LS_OLD)) || []; } catch (e) { return []; } }
  async function flushOff() {
    var left = [];
    for (var q of queue()) { try { await rpc("ed_link_off", { p_id: q.id, p_token: q.token }); } catch (e) { left.push(q); } }
    if (left.length) localStorage.setItem(LS_OLD, JSON.stringify(left)); else localStorage.removeItem(LS_OLD);
    window.dispatchEvent(new Event("wt-live"));
    return left.length === 0;
  }
  async function turnOff() {
    var m = me(); if (!m) return true;
    localStorage.setItem(LS_OLD, JSON.stringify(queue().concat({ id: m.id, token: m.token })));
    put(null);
    await chain.catch(function () {});
    return flushOff();
  }
  function status() { var m = me(); return m ? rpc("ed_link_status", { p_id: m.id, p_token: m.token }) : Promise.resolve(null); }

  /* ---- the ER team's phone ---- */
  function parse(hash) { var m = /^#([\w-]{22})\.([\w-]{43})$/.exec(hash || ""); return m ? { id: m[1], key: m[2] } : null; }
  async function read(ref, first) {
    var r = await rpc("ed_link_read", { p_id: ref.id, p_first: !!first });
    if (r.state !== "on") return { state: r.state };
    return { state: "on", data: await unseal(ref.id, ref.key, r.body) };
  }

  window.WTLive = { demo: demo, me: me, link: link, create: create, publish: publish, turnOff: turnOff, flushOff: flushOff, pendingOff: function () { return queue().length > 0; }, status: status, parse: parse, read: read };
})();
