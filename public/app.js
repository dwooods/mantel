"use strict";

(function () {
  var layers = [document.getElementById("layer-a"), document.getElementById("layer-b")];
  var stage = document.getElementById("stage");
  var message = document.getElementById("message");
  var settings = { photoSeconds: 12, videoMaxSeconds: 60, rescanSeconds: 600, quiet: null };
  // What the Settings screen controls. The panel hands these over; until it does, these apply.
  var look = { seconds: null, order: "shuffle", fit: "fit", blur: true, textSize: "medium" };
  var all = [];      // every item, oldest first, as the server lists them
  var pos = 0;       // next index when playing in order
  var running = false;
  var claimed = false;
  var queue = [];
  var current = 0;
  var timer = null;
  var failures = 0;
  // Whether the list was re-read since the last photo that loaded (see display's failure path).
  var reread = false;
  // What has been shown, newest last, so a swipe can go back (David, 2026-11-29). `shownAt` is where the
  // screen is in it: the last entry while playing, earlier after swiping back.
  var history = [];
  var shownAt = -1;
  var HISTORY_MAX = 50;
  // Started from a photo touched on the Photos screen: the slideshow follows the order Photos shows (the
  // server's list), from that photo, round from the last to the first and back (David, 2026-11-29). `browseId`
  // is the photo on screen then; null for the wall's own slideshow, which keeps its order setting.
  var browseId = null;
  // Each picture put on screen gets a number. A load that a newer swipe has replaced is dropped, and the
  // fade-out cleanup clears a layer only if it still holds the picture it faded out (2026-11-29: quick
  // swipes left the screen black until the next photo).
  var gen = 0;
  // Held while a question is open over the photo (Delete this photo?): nothing advances, so the question never
  // sits over a different photo than the one it names (David, 2026-11-30).
  var paused = false;

  function say(text) {
    message.textContent = text;
    message.hidden = !text;
  }

  function shuffle(list) {
    var a = list.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = a[i]; a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  // A reply nobody reads keeps a shared-memory handle open in Chromium (fetchWhole in panel-render.mjs): read it anyway.
  function unread(r) { r.text().catch(function () {}); }
  function load() {
    return fetch("/api/media", { cache: "no-store" })
      .then(function (r) { if (!r.ok) { unread(r); throw new Error("HTTP " + r.status); } return r.json(); })
      .then(function (data) {
        settings = data.settings;
        all = data.items;
        var known = {};
        queue.forEach(function (i) { known[i.id] = true; });
        var fresh = data.items.filter(function (i) { return !known[i.id]; });
        // Keep what has not played yet, add new items, drop removed ones.
        var live = {};
        data.items.forEach(function (i) { live[i.id] = i; });
        queue = queue.filter(function (i) { return live[i.id]; }).concat(shuffle(fresh));
        return data.items.length;
      });
  }

  // Drops photos that are no longer in the list from the swipe history, after a re-read. Playing on then goes
  // forward from the newest photo still there.
  function prune() {
    var live = {};
    all.forEach(function (i) { live[i.id] = true; });
    history = history.filter(function (i) { return live[i.id]; });
    shownAt = history.length - 1;
  }

  function next() {
    if (look.order === "chronological") {
      if (all.length === 0) return null;
      if (pos >= all.length) { pos = 0; return null; } // end of the list: re-read it, then start over
      return all[pos++];
    }
    if (queue.length === 0) return null;
    return queue.shift();
  }

  function build(item) {
    var wrap = document.createDocumentFragment();
    var media;
    if (item.type === "image") {
      if (look.blur && look.fit !== "fill") {
        var bg = document.createElement("div");
        bg.className = "bg";
        bg.style.backgroundImage = "url(" + item.url + ")";
        wrap.appendChild(bg);
      }
      media = document.createElement("img");
      media.src = item.url;
    } else {
      media = document.createElement("video");
      media.muted = true;
      media.playsInline = true;
      media.preload = "auto";
      media.src = item.url;
    }
    wrap.appendChild(media);
    return { fragment: wrap, media: media };
  }

  function ready(item, media) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var t = setTimeout(function () { if (!done) { done = true; reject(new Error("timeout")); } }, 20000);
      function ok() { if (!done) { done = true; clearTimeout(t); resolve(); } }
      function bad() { if (!done) { done = true; clearTimeout(t); reject(new Error("load failed")); } }
      media.addEventListener("error", bad, { once: true });
      media.addEventListener(item.type === "image" ? "load" : "canplay", ok, { once: true });
    });
  }

  function schedule(ms) {
    clearTimeout(timer);
    if (paused) return;
    timer = setTimeout(function () { advance(); }, ms);
  }

  // The next new item, as the slideshow plays. `holdMs`, when given, keeps it up that long instead of
  // the usual time (a photo touched on the Photos screen, or one swiped to).
  // The photo `by` places from `id` in the Photos order, going round the ends. Null if there are none.
  // The Photos grid shows newest first (David, 2026-11-30), so that is the Photos order: `all` reversed.
  function around(id, by) {
    if (all.length === 0) return null;
    var order = all.slice().reverse();
    var at = -1;
    for (var i = 0; i < order.length; i++) if (order[i].id === id) at = i;
    if (at < 0) return order[0];
    return order[(((at + by) % order.length) + order.length) % order.length];
  }

  function advance(holdMs) {
    if (!running) return;
    if (browseId !== null) {
      var nextUp = around(browseId, 1);
      if (!nextUp) { schedule(15000); return; }
      browseId = nextUp.id;
      display(nextUp, holdMs);
      return;
    }
    // After swiping back, playing on goes forward through what was already shown first.
    if (shownAt >= 0 && shownAt < history.length - 1) { shownAt++; display(history[shownAt], holdMs); return; }
    var item = next();
    if (!item) {
      load().then(function (count) {
        // Not an error (2026-12-14): a new wall, or a calendar-only one. The same words as the Photos screen
        // (ux-standards section 10). No "how to add": + Add shows only where uploads or USB are on, and Photos may be off.
        if (count === 0) { say("No photos yet."); schedule(30000); }
        else advance(holdMs);
      }).catch(function () { say("Cannot reach the screensaver server."); schedule(15000); });
      return;
    }
    history.push(item);
    if (history.length > HISTORY_MAX) history.shift();
    shownAt = history.length - 1;
    display(item, holdMs);
  }

  // A swipe: +1 the next photo, -1 the one before (none before the first: it stays). Either is held.
  function step(by, holdMs) {
    if (!running) return;
    if (browseId !== null) {
      var to = around(browseId, by < 0 ? -1 : 1);
      if (!to) return;
      browseId = to.id;
      display(to, holdMs);
      return;
    }
    if (by < 0) {
      if (shownAt <= 0) { schedule(holdMs || (look.seconds || settings.photoSeconds) * 1000); return; }
      shownAt--;
      display(history[shownAt], holdMs);
      return;
    }
    advance(holdMs);
  }

  // Glass corner card (David, 2026-12-18: "still seems pretty dark"): like Mac glass, it follows what is behind it.
  // Over a bright part of the photo the card is light glass with dark text; over a dark part, dark glass with white
  // text. The screen is redrawn small (the blurred margins too) and the area under the card measured once per photo.
  var tone = document.createElement("canvas");
  function lum(v) { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }
  function cardTone(media) {
    var light = false;
    try {
      var W = 192, H = Math.max(1, Math.round(192 * innerHeight / innerWidth));
      tone.width = W; tone.height = H;
      var cx = tone.getContext("2d", { willReadFrequently: true });
      cx.clearRect(0, 0, W, H);
      var iw = media.naturalWidth, ih = media.naturalHeight;
      if (!iw || !ih) throw new Error("no size");
      var cover = Math.max(W / iw, H / ih), fit = look.fit === "fill" ? cover : Math.min(W / iw, H / ih);
      if (look.blur && look.fit !== "fill") {
        cx.filter = "brightness(0.55)";
        cx.drawImage(media, (W - iw * cover * 1.1) / 2, (H - ih * cover * 1.1) / 2, iw * cover * 1.1, ih * cover * 1.1);
        cx.filter = "none";
      }
      cx.drawImage(media, (W - iw * fit) / 2, (H - ih * fit) / 2, iw * fit, ih * fit);
      var card = document.getElementById("history");
      var r = card && !card.hidden && card.offsetWidth ? card.getBoundingClientRect()
        : { left: innerWidth * 0.74, top: innerHeight * 0.04, width: innerWidth * 0.24, height: innerHeight * 0.2 };
      var sx = W / innerWidth;
      var x = Math.max(0, Math.floor(r.left * sx)), y = Math.max(0, Math.floor(r.top * sx));
      var w = Math.max(1, Math.min(W - x, Math.ceil(r.width * sx))), h = Math.max(1, Math.min(H - y, Math.ceil(r.height * sx)));
      var d = cx.getImageData(x, y, w, h).data, sum = 0, n = 0;
      for (var i = 0; i < d.length; i += 4) { sum += 0.2126 * lum(d[i]) + 0.7152 * lum(d[i + 1]) + 0.0722 * lum(d[i + 2]); n++; }
      // At or above this the dimmed dark glass can no longer keep white text near 4.5:1 (measured in Chrome).
      light = n > 0 && sum / n >= 0.25;
    } catch (e) { light = false; } // a video, or a picture the canvas cannot read: dark glass, as before
    document.body.classList.toggle("glass-light", light);
  }

  function display(item, holdMs) {
    clearTimeout(timer);
    var mine = ++gen;
    var target = layers[1 - current];
    target.textContent = "";
    target.dataset.gen = String(mine);
    var built = build(item);
    target.appendChild(built.fragment);
    ready(item, built.media).then(function () {
      if (mine !== gen) return; // a newer swipe owns the screen now
      if (!running) { target.textContent = ""; return; }
      failures = 0;
      reread = false;
      say("");
      if (item.type === "image") cardTone(built.media); else document.body.classList.remove("glass-light");
      target.classList.add("visible");
      // Tell the panel which photo is on screen now (its Delete bar names this one, never one still loading).
      try { document.dispatchEvent(new CustomEvent("mantel-photo", { detail: { id: item.id } })); } catch (e) { /* an old browser: no bar */ }
      layers[current].classList.remove("visible");
      var old = layers[current];
      var oldGen = old.dataset.gen;
      setTimeout(function () {
        // A swipe within 2 s may have put a new picture in this layer: leave it.
        if (old.dataset.gen !== oldGen || old.classList.contains("visible")) return;
        var v = old.querySelector("video");
        if (v) v.pause();
        old.textContent = "";
      }, 2000);
      current = 1 - current;
      if (item.type === "video") {
        var v = built.media;
        v.play().catch(function () { schedule(1000); });
        v.addEventListener("ended", function () { advance(); }, { once: true });
        schedule(settings.videoMaxSeconds * 1000);
      } else {
        schedule(holdMs || (look.seconds || settings.photoSeconds) * 1000);
      }
    }).catch(function () {
      if (mine !== gen) return; // replaced by a newer swipe before it failed
      // The first miss re-reads the list (2026-12-18): the photo job had renamed 679 photos, and a list up to
      // 10 minutes old kept asking for files that were gone until "Media files are not loading." showed. Photos
      // that are gone leave the queue and the swipe history; only misses on a fresh list count towards the message.
      if (!reread) {
        reread = true;
        failures = 0;
        load().then(prune).catch(function () { /* the list could not be read: count the misses as before */ }).then(function () {
          if (mine === gen) schedule(0);
        });
        return;
      }
      // A broken file is skipped. If everything fails, back off and say so.
      failures++;
      if (failures >= 5) { say("Media files are not loading."); failures = 0; reread = false; schedule(30000); }
      else schedule(500);
    });
  }

  // Clock, date and weather in the corner. Weather comes from this server only; the page makes no other call.
  var info = document.getElementById("info");
  var clockEl = document.getElementById("clock");
  var dateEl = document.getElementById("date");
  var weatherEl = document.getElementById("weather");
  var SVG = "http://www.w3.org/2000/svg";
  // Weather icons in their own colours (David, 2026-11-27): a yellow sun, grey cloud, blue rain. Each
  // part has a darker edge where its fill alone would be too faint on a light screen. The same drawings
  // and colours are in panel-render.mjs (a test keeps the two copies equal).
  var ICONS = {
    clear: [["M12 7a5 5 0 1 0 0 10a5 5 0 0 0 0-10Z", "sun"], ["M11 1h2v3h-2zM11 20h2v3h-2zM1 11h3v2H1zM20 11h3v2h-3zM4.2 5.6l1.4-1.4 2.1 2.1-1.4 1.4zM16.3 17.7l1.4-1.4 2.1 2.1-1.4 1.4zM4.2 18.4l2.1-2.1 1.4 1.4-2.1 2.1zM16.3 6.3l2.1-2.1 1.4 1.4-2.1 2.1z", "sun"]],
    night: [["M10.98 4A8.5 8.5 0 1 0 18.27 16.91A7.65 7.65 0 0 1 10.98 4Z", "moon"]],
    partly: [["M4.7 8.5a4.3 4.3 0 1 0 8.6 0a4.3 4.3 0 1 0 -8.6 0Z", "sun"], ["M8.3 1.2h1.4v2.3h-1.4zM1.5 7.8h2.3v1.4H1.5zM3.6 4.5l1-1 1.7 1.7-1 1zM13.4 3.5l1 1-1.7 1.7-1-1zM3.6 12.5l1.7-1.7 1 1-1.7 1.7z", "sun"], ["M10.12 21A3.21 3.21 0 0 1 10 14.59A4.77 4.77 0 0 1 19.3 14.05A3.48 3.48 0 0 1 19.02 21Z", "cloud"]],
    nightPartly: [["M8.49 2.9A5.6 5.6 0 1 0 13.29 11.41A5.04 5.04 0 0 1 8.49 2.9Z", "moon"], ["M10.12 21A3.21 3.21 0 0 1 10 14.59A4.77 4.77 0 0 1 19.3 14.05A3.48 3.48 0 0 1 19.02 21Z", "cloud"]],
    cloudy: [["M6.75 19.5A4.08 4.08 0 0 1 6.59 11.34A6.07 6.07 0 0 1 18.43 10.65A4.43 4.43 0 0 1 18.07 19.5Z", "cloud"]],
    fog: [["M7.25 13.5A3.69 3.69 0 0 1 7.1 6.11A5.49 5.49 0 0 1 17.82 5.49A4.01 4.01 0 0 1 17.49 13.5Z", "cloud"], ["M3 16h18v1.8H3zM5 20h14v1.8H5z", "mist"]],
    drizzle: [["M7.25 14.5A3.69 3.69 0 0 1 7.1 7.11A5.49 5.49 0 0 1 17.82 6.49A4.01 4.01 0 0 1 17.49 14.5Z", "cloud"], ["M6.5 17.5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0ZM11 17.5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0ZM15.5 17.5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0ZM8.7 21.2a1 1 0 1 0 2 0a1 1 0 1 0 -2 0ZM13.2 21.2a1 1 0 1 0 2 0a1 1 0 1 0 -2 0Z", "drop"]],
    rain: [["M7.25 14.5A3.69 3.69 0 0 1 7.1 7.11A5.49 5.49 0 0 1 17.82 6.49A4.01 4.01 0 0 1 17.49 14.5Z", "cloud"], ["M8 16.5h1.3l-1.2 4.8h-1.3ZM12.5 16.5h1.3l-1.2 4.8h-1.3ZM17 16.5h1.3l-1.2 4.8h-1.3Z", "drop"]],
    heavy: [["M7.25 14.5A3.69 3.69 0 0 1 7.1 7.11A5.49 5.49 0 0 1 17.82 6.49A4.01 4.01 0 0 1 17.49 14.5Z", "cloud"], ["M6 16.3h1.2l-1.2 5.6h-1.2ZM9.5 16.3h1.2l-1.2 5.6h-1.2ZM13 16.3h1.2l-1.2 5.6h-1.2ZM16.5 16.3h1.2l-1.2 5.6h-1.2ZM20 16.3h1.2l-1.2 5.6h-1.2Z", "drop"]],
    sleet: [["M7.25 14.5A3.69 3.69 0 0 1 7.1 7.11A5.49 5.49 0 0 1 17.82 6.49A4.01 4.01 0 0 1 17.49 14.5Z", "cloud"], ["M8 16.5h1.3l-1.2 4.8h-1.3ZM16.5 16.5h1.3l-1.2 4.8h-1.3Z", "drop"], ["M11.82 21.1L12.57 21.1L12.57 16.9L11.82 16.9ZM10.19 19.73L10.57 20.37L14.21 18.27L13.83 17.63ZM10.57 17.63L10.19 18.27L13.83 20.37L14.21 19.73Z", "flake"]],
    snow: [["M7.25 14.5A3.69 3.69 0 0 1 7.1 7.11A5.49 5.49 0 0 1 17.82 6.49A4.01 4.01 0 0 1 17.49 14.5Z", "cloud"], ["M7.42 20.4L8.18 20.4L8.18 16.4L7.42 16.4ZM5.88 19.08L6.26 19.72L9.72 17.72L9.34 17.08ZM6.26 17.08L5.88 17.72L9.34 19.72L9.72 19.08ZM15.82 20.4L16.57 20.4L16.57 16.4L15.82 16.4ZM14.28 19.08L14.66 19.72L18.12 17.72L17.74 17.08ZM14.66 17.08L14.28 17.72L17.74 19.72L18.12 19.08ZM11.62 23.4L12.38 23.4L12.38 19.4L11.62 19.4ZM10.08 22.08L10.46 22.72L13.92 20.72L13.54 20.08ZM10.46 20.08L10.08 20.72L13.54 22.72L13.92 22.08Z", "flake"]],
    thunder: [["M7.25 14.5A3.69 3.69 0 0 1 7.1 7.11A5.49 5.49 0 0 1 17.82 6.49A4.01 4.01 0 0 1 17.49 14.5Z", "cloud"], ["M12.5 13.5l-3.6 5.3h2.6l-1.2 4.2 4.9-6.2h-2.7l1.7-3.3z", "bolt"]],
    hail: [["M7.25 14.5A3.69 3.69 0 0 1 7.1 7.11A5.49 5.49 0 0 1 17.82 6.49A4.01 4.01 0 0 1 17.49 14.5Z", "cloud"], ["M6 18a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0ZM10.5 20.5a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0ZM15 18a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0 -3 0Z", "ice"]]
  };
  var TONES = {
    sun: ["#f5b301", "#a86400"],
    moon: ["#f6d55c", "#8a6a00"],
    cloud: ["#c9d0d8", "#6f7883"],
    drop: ["#2f7fd0", null],
    flake: ["#9cc8ee", "#2a6fb8"],
    ice: ["#dcebf8", "#2a6fb8"],
    bolt: ["#f5b301", "#a86400"],
    mist: ["#7d8690", null]
  };
  function iconFor(kind) {
    var parts = ICONS[kind];
    if (!parts) return null;
    var svg = document.createElementNS(SVG, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("data-kind", kind);
    parts.forEach(function (part) {
      var tone = TONES[part[1]];
      var p = document.createElementNS(SVG, "path");
      p.setAttribute("d", part[0]);
      p.setAttribute("fill", tone[0]);
      if (tone[1]) { p.setAttribute("stroke", tone[1]); p.setAttribute("stroke-width", "0.9"); p.setAttribute("stroke-linejoin", "round"); }
      svg.appendChild(p);
    });
    return svg;
  }
  var lastClock = "";
  var lastDate = "";
  // Zone of the weather location. Kept across failed reads so the clock does not flip back.
  var lastTz = null;
  function tick() {
    var now = new Date();
    var c, d;
    try {
      var tz = lastTz || undefined;
      c = now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz });
      d = now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: tz });
    } catch (e) {
      lastTz = null;
      c = now.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
      d = now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
    }
    if (c !== lastClock) { lastClock = c; clockEl.textContent = c; }
    if (d !== lastDate) { lastDate = d; dateEl.textContent = d; }
  }
  var lastWeather = null;
  // False only when the server says the wall has no town at all (no reading can ever come); null when not known.
  var lastPlaced = null;
  function showWeather(w, placed) {
    lastWeather = w || null;
    if (placed === true || placed === false) lastPlaced = placed;
    document.dispatchEvent(new Event("mantel-weather"));
    if (w && typeof w.tz === "string") { lastTz = w.tz; tick(); }
    if (!w || typeof w.tempF !== "number") { weatherEl.hidden = true; return; }
    var icon = document.getElementById("wicon");
    icon.textContent = "";
    var svg = iconFor(w.kind);
    if (svg) icon.appendChild(svg);
    document.getElementById("wtemp").textContent = w.tempF + "\u00b0";
    document.getElementById("wrange").textContent = "H: " + w.highF + "\u00b0 L: " + w.lowF + "\u00b0";
    weatherEl.hidden = false;
  }
  function loadWeather() {
    fetch("/api/weather", { cache: "no-store" })
      .then(function (r) { if (!r.ok) { unread(r); throw new Error("HTTP " + r.status); } return r.json(); })
      .then(function (data) { showWeather(data.weather, data.placed); })
      .catch(function () { showWeather(null); });
  }
  tick();
  setInterval(tick, 1000);
  // Every five minutes, but every thirty seconds while there is no reading (just after a boot
  // the server's first read may not have finished).
  (function weatherLoop() {
    loadWeather();
    setTimeout(weatherLoop, lastWeather ? 300000 : 30000);
  })();

  // The corner's size unit follows the text-size setting.
  var UNITS = { small: 0.7, medium: 0.85, large: 1 };
  function applyLook() {
    document.body.style.setProperty("--u", (UNITS[look.textSize] || UNITS.medium) + "vmin");
    document.body.classList.toggle("fit-fill", look.fit === "fill");
  }
  function applyQuiet() {
    var q = settings.quiet;
    var level = 1;
    if (q) {
      var now = new Date();
      var m = now.getHours() * 60 + now.getMinutes();
      var inside = q.from <= q.to ? (m >= q.from && m < q.to) : (m >= q.from || m < q.to);
      if (inside) level = q.brightness;
    }
    var f = level < 1 ? "brightness(" + level + ")" : "none";
    stage.style.filter = f;
    info.style.filter = f;
    var up = document.getElementById("upnext");
    if (up) up.style.filter = f;
    var panel = document.getElementById("panel");
    if (panel) panel.style.filter = f;
  }

  var cursorTimer;
  function hideCursorSoon() {
    document.body.classList.remove("idle");
    clearTimeout(cursorTimer);
    cursorTimer = setTimeout(function () { document.body.classList.add("idle"); }, 3000);
  }
  document.addEventListener("mousemove", hideCursorSoon);
  hideCursorSoon();

  setInterval(applyQuiet, 30000);
  setInterval(function () { load().then(applyQuiet).catch(function () {}); }, 600000);

  function start(fromId, holdMs) {
    running = true;
    paused = false;
    clearTimeout(timer);
    // A fresh start plays on from here; what was shown before is not swiped back to.
    history = [];
    shownAt = -1;
    browseId = null;
    // Started from a touched photo: let the last picture go first, so the slideshow opens on dark and the
    // chosen photo fades in, rather than the one left from last time showing until it loads (2026-11-29).
    if (typeof fromId === "string") {
      layers.forEach(function (l) {
        var v = l.querySelector("video");
        if (v) v.pause();
        l.textContent = "";
        l.classList.remove("visible");
      });
    }
    if (typeof fromId === "string") {
      var at = -1;
      for (var i = 0; i < all.length; i++) if (all[i].id === fromId) at = i;
      if (at >= 0) {
        browseId = fromId;
        display(all[at], holdMs);
        return;
      }
    }
    advance();
  }
  function stop() {
    running = false;
    paused = false;
    clearTimeout(timer);
    layers.forEach(function (l) { var v = l.querySelector("video"); if (v) v.pause(); });
  }
  // While the screen is dark nothing shows, so the photos (and their blurred copies) are let go
  // rather than kept in memory all night. Waking to the slideshow loads the next one as usual.
  function release() {
    stop();
    layers.forEach(function (l) {
      var v = l.querySelector("video");
      if (v) { v.pause(); v.removeAttribute("src"); v.load(); }
      l.textContent = "";
      l.classList.remove("visible");
    });
  }

  // The panel drives the slideshow through this. If the panel never loads, the slideshow
  // starts by itself, so a broken panel still leaves a working photo frame.
  // Hold the photo on screen (a question is open over it) and let it go again with a time to hold it for.
  function pause() { paused = true; clearTimeout(timer); }
  function resume(ms) { paused = false; schedule(ms || (look.seconds || settings.photoSeconds) * 1000); }
  // A photo was deleted: it leaves the list and the slideshow; the one after it in the Photos order is shown,
  // held for `holdMs`. Returns how many photos are left (0: nothing to show).
  function discard(id, holdMs) {
    var nextUp = browseId === id ? around(id, 1) : null;
    all = all.filter(function (i) { return i.id !== id; });
    queue = queue.filter(function (i) { return i.id !== id; });
    history = history.filter(function (i) { return i.id !== id; });
    shownAt = Math.min(shownAt, history.length - 1);
    paused = false;
    if (all.length === 0) { clearTimeout(timer); browseId = null; return 0; }
    if (browseId === id) {
      var to = nextUp && nextUp.id !== id ? nextUp : around(id, 1);
      if (!to) { clearTimeout(timer); browseId = null; return 0; }
      browseId = to.id;
      display(to, holdMs);
    } else {
      schedule(holdMs || (look.seconds || settings.photoSeconds) * 1000);
    }
    return all.length;
  }

  window.MantelShow = {
    icon: iconFor,
    pause: pause,
    resume: resume,
    discard: discard,
    // The photo on screen when the slideshow was started from Photos (null in the wall's own slideshow).
    current: function () { return browseId; },
    claim: function () { claimed = true; },
    start: start,
    step: step,
    stop: stop,
    release: release,
    configure: function (next) {
      if (!next) return;
      ["seconds", "order", "fit", "blur", "textSize"].forEach(function (k) { if (next[k] !== undefined) look[k] = next[k]; });
      applyLook();
    },
    // The Photos order, newest first, the order the grid draws (a slideshow from Photos goes round in it).
    items: function () { return all.slice().reverse(); },
    // Read the photo list again now (after photos are added from a phone), instead of within 10 minutes.
    refresh: function () { return load(); },
    weather: function () { return lastWeather; },
    placed: function () { return lastPlaced; }
  };

  applyLook();
  load().then(function () {
    applyQuiet();
    setTimeout(function () { if (!claimed) start(); }, 3000);
  }).catch(function () { say("Cannot reach the screensaver server."); setTimeout(function () { location.reload(); }, 15000); });
})();
