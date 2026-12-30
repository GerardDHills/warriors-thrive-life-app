/* What the ER team sees. All patient text goes in with textContent, never as HTML. */
(function () {
  "use strict";
  var page = document.getElementById("page"), ref = WTLive.parse(location.hash), data = null, refreshFailed = false;
  var MIN = 6e4, HOUR = 36e5, DAY = 864e5;

  function el(tag, cls) {
    var n = document.createElement(tag); if (cls) n.className = cls;
    for (var i = 2; i < arguments.length; i++) { var c = arguments[i]; if (c || c === 0) n.append(c); }
    return n;
  }
  function when(ts) {
    var o = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
    if (new Date(ts).getFullYear() !== new Date().getFullYear()) o.year = "numeric";
    return new Date(ts).toLocaleString(undefined, o);
  }
  function day(ts) { return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }); }
  function ago(ts) {
    var d = Date.now() - ts;
    if (d < 2 * MIN) return "just now";
    if (d < HOUR) return Math.floor(d / MIN) + " min ago";
    if (d < 2 * DAY) { var h = Math.floor(d / HOUR), m = Math.floor(d % HOUR / MIN); return h + " h" + (h < 12 && m ? " " + m + " min" : "") + " ago"; }
    return Math.floor(d / DAY) + " days ago";
  }
  function rows(list) {
    var dl = el("dl");
    list.forEach(function (r) { if (r) dl.append(el("dt", "", r[0]), el("dd", "", el("b", "", r[1]), r[2] && el("span", "sub", r[2]))); });
    return dl;
  }
  function by(p) {
    var t = "Entered in the app by " + (p.setBy || "care team") + (p.setOn ? " on " + day(p.setOn) : "") + (p.weightKg ? ". Weight used: " + p.weightKg + " kg" : "");
    return el("p", "by", t);
  }
  function cautions(sec, p) {
    if (p.example) sec.append(el("p", "box red", el("b", "", "EXAMPLE PLAN. Not a real prescription. Do not use these doses.")));
    else if (p.setOn && Date.now() - p.setOn > 365 * DAY) sec.append(el("p", "box amber", "This plan is more than a year old. Confirm doses and weight with hematology."));
  }

  function arrival(s) {
    var sec = el("section", "", el("h2", "", "ED arrival summary"), el("p", "by", "Logged by the patient or family")), L = s.latest, e = s.episode;
    sec.append(rows([
      L ? ["Latest pain", L.score + "/10", when(L.ts) + ", " + ago(L.ts)] : ["Latest pain", "None logged", "in the 48 hours before the last update"],
      L && L.areas.length ? ["Where", L.areas.map(function (a) { return a.label + " " + a.score + "/10"; }).join(", ")] : null,
      e ? ["Home plan", el("span", "zone " + e.zone, e.zone[0].toUpperCase() + e.zone.slice(1) + " Zone"), "Started " + when(e.startTs) + ", " + ago(e.startTs)] : ["Home plan", "Not started in the app"],
      s.hu ? ["Hydroxyurea", s.hu.last7 + " of last 7 days", s.hu.last30 + " of last 30 days" + (s.hu.today ? ", including the day of the last update" : "")] : ["Hydroxyurea", "Not taking, per the app"]
    ]));
    sec.append(el("h3", "", "Home doses this episode"));
    if (s.doses.length) {
      var ul = el("ul", "list");
      s.doses.slice().sort(function (a, b) { return b.ts - a.ts; }).forEach(function (d) { ul.append(el("li", "", el("b", "", d.name + (d.mg ? " " + d.mg + " mg" : "")), el("span", "sub", when(d.ts) + ", " + ago(d.ts)))); });
      sec.append(ul);
    } else sec.append(el("p", "none", "None logged. Ask what was taken before arrival."));
    return sec;
  }
  function home(p) {
    var sec = el("section", "", el("h2", "", "Home pain plan"));
    if (!p) { sec.append(el("p", "none", "No home plan has been entered in the app.")); return sec; }
    sec.append(by(p)); cautions(sec, p);
    var ul = el("ul", "list meds");
    p.meds.forEach(function (m) { ul.append(el("li", "", el("b", "", m.name), el("span", "dose", m.mg + " mg " + m.every), el("span", "sub", m.take && "Take " + m.take, m.form && " (" + m.form + ")"))); });
    sec.append(ul);
    if (!p.opioid) sec.append(el("p", "none", "No home opioid is listed in this plan."));
    return sec;
  }
  function hosp(p) {
    var sec = el("section", "", el("h2", "", "Hospital pain plan"));
    if (!p) { sec.append(el("p", "none", "No hospital plan has been entered in the app.")); return sec; }
    sec.append(by(p)); cautions(sec, p);
    sec.append(el("p", "box amber", p.active ? "For reference. These are not active orders." : "From the last hospital stay, for reference. These are not active orders."));
    if (p.pca) sec.append(el("h3", "", "PCA: " + p.pca.name), rows([
      ["Demand", p.pca.demand + " " + p.pca.unit], ["Lockout", p.pca.lockoutMin + " min"],
      ["Basal", p.pca.basal ? p.pca.basal + " " + p.pca.unit + "/h" : "None"], ["1-hour limit", p.pca.hourLimit + " " + p.pca.unit]]));
    function group(title, items) {
      if (!items.length) return;
      var ul = el("ul", "list"); items.forEach(function (i) { ul.append(el("li", "", el("b", "", i[0]), i[1] && el("span", "sub", i[1]))); });
      sec.append(el("h3", "", title), ul);
    }
    group("Scheduled medicines", p.scheduled.map(function (m) { return [m.name, m.doseMg + " mg " + m.route + ", every " + m.intervalH + " hours"]; }));
    group("Supportive medicines", p.supportive.map(function (m) { return [m.name, m.detail]; }));
    group("Transfusions", p.transfusions.map(function (t) { return [t.name, [t.status, t.note].filter(Boolean).join(", ")]; }));
    return sec;
  }

  function draw() {
    var d = data, w = d.who, age = Date.now() - d.syncedAt, old = age > DAY, y = window.scrollY;
    var out = [el("header", "", el("p", "kind", "Sickle cell disease care summary"), el("h1", "", w.name || "Name not entered"),
      el("p", "who", [w.age, w.genotype, w.onTransfusions && "on regular transfusions"].filter(Boolean).join(" · ")))];
    out.push(el("div", "sync" + (old || refreshFailed ? " old" : ""), el("b", "", "Updated from the patient's phone " + ago(d.syncedAt)), el("span", "", when(d.syncedAt)),
      refreshFailed && el("span", "", "Can't check for newer information right now."), !refreshFailed && old && el("span", "", "Ask what has changed since then.")));
    var L = d.summary.latest;
    if (L && L.flags.length) {
      var ul = el("ul"); L.flags.forEach(function (f) { ul.append(el("li", "", f)); });
      out.push(el("div", "box red", el("b", "", "Red flags reported " + when(L.ts)), ul));
    }
    if (d.hospital.phone) { var a = el("a", "call", "Call " + (d.hospital.team || "hematology") + " ", el("span", "nb", d.hospital.phone)); a.href = "tel:" + d.hospital.phone.replace(/[^\d+]/g, ""); out.push(a); }
    out.push(arrival(d.summary), home(d.home), hosp(d.hosp));
    var print = el("button", "", "Print"); print.type = "button"; print.onclick = function () { window.print(); };
    out.push(el("footer", "", el("p", "", el("b", "", "Confirm who the patient is and check every dose against the chart or with hematology.")),
      el("p", "", "Allergies are not recorded in this app."),
      el("p", "", "Patient-held information from the Warriors Thrive Life App. Prototype, not a medical record."), print));
    page.replaceChildren.apply(page, out);
    window.scrollTo(0, y);
  }
  function stop(title, text) {
    data = null;
    page.replaceChildren(el("div", "stop", el("h1", "", title), el("p", "", text), el("p", "", "Ask the patient or family for their pain plan, or call their hematology team.")));
  }
  async function load(first) {
    if (!ref) return stop("This link is incomplete", "Part of the address is missing. Tap the card again, or scan the code in the patient's app.");
    try {
      var r = await WTLive.read(ref, first);
      refreshFailed = false;
      if (r.state === "off") return stop("This link was turned off", "The patient or family stopped sharing this link.");
      if (r.state !== "on") return stop("Nothing found at this link", WTLive.demo ? "Demo links open only in the browser that made them." : "The patient's app may not have finished setting it up.");
      data = r.data; draw();
    } catch (e) {
      if (data) { refreshFailed = true; draw(); }
      else if (e && e.name === "OperationError") stop("This link can't be unlocked", "The address may have been cut short. Tap the card again.");
      else {
        stop("Can't reach the summary", "Check this phone's internet connection.");
        var b = el("button", "", "Try again"); b.type = "button"; b.onclick = function () { load(true); }; page.firstChild.append(b);
      }
    }
  }
  load(true);
  setInterval(function () { if (!document.hidden && data) load(false); }, 30000);
  document.addEventListener("visibilitychange", function () { if (!document.hidden && data) load(false); });
  window.addEventListener("hashchange", function () { data = null; ref = WTLive.parse(location.hash); load(true); });
})();
