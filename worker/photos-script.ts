/**
 * The Photos page's own script (/app/photos.js): adds the photos a person picked, one at a time.
 *
 * - Each is drawn again at the wall's size (1920 on its longest side) with a small copy for the grid, so little is sent
 *   and the place and time a phone writes into a photo stay on the phone. An iPhone hands over a JPEG for a HEIC itself.
 * - Each carries its file's print (the same sum the wall keeps, src/photo-ledger.ts), so Mantel knows a file it already
 *   has. That makes Try Those Again safe after a lost answer; nothing is tried again by itself.
 * - When the answer asks for it (the family has a NAS), the file itself follows, as it is. It goes to the NAS and is shown
 *   nowhere. If it doesn't arrive the photo is still added, the words say so, and Try Those Again sends only what's missing.
 * - One photo that fails never stops the others. No connection, a sign-in that ended or a full stop does: the rest wait.
 * - A mark, words and a colour say how each one went. All words are set as text.
 */
export const PHOTOS_JS = `"use strict";
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var root = $("add-photos");
  if (!root) return;
  var files = $("p-files"), pick = $("p-pick"), go = $("p-go"), title = $("p-title"), bar = $("p-bar"), note = $("p-note");
  var stop = $("p-stop"), again = $("p-again"), done = $("p-done"), list = $("p-list");
  var MAX = 100, FULL = 1920, SMALL = 400, EDGE = 65536;
  var items = [], working = false, stopping = false, request = null;
  root.hidden = false;

  var WORDS = {
    already: "Already added", in_progress: "Still being added. Try again in two minutes.", not_a_photo: "This file isn't a photo Mantel can read.",
    too_large: "This photo is too big.", unreadable: "This photo couldn't be opened here."
  };
  var NOT_WHOLE = "Added, but not its full size", NO_ROOM = "Added. No room for its full size just now.";
  // Nothing after these can work either.
  var HALT = {
    full: "Photo storage is full. Tap the profile icon at the top right, then Manage, Photos.",
    off: "Adding photos is turned off. To turn it on, tap the profile icon at the top right, then Manage, Photos.",
    not_set_up: "Photo storage isn't set up yet.",
    lost: "No answer from Mantel. Check the connection, or close and open the app to sign in again. Trying again won't add a photo twice.",
    refused: "Mantel refused this. Close and open the app, then try again."
  };
  function plural(n) { return n + (n === 1 ? " photo" : " photos"); }

  function mark(it, state, words) {
    it.state = state;
    it.words.textContent = words;
    it.mark.className = "mark" + (state === "ok" ? " ok" : state === "bad" || state === "part" ? " bad" : "");
    it.mark.textContent = state === "ok" ? "\\u2713" : state === "bad" ? "\\u2715" : state === "part" ? "!" : "";
  }
  function row(file, n) {
    var li = document.createElement("li"), pic = document.createElement("canvas"), words = document.createElement("span"), name = document.createElement("b"), said = document.createElement("span"), m = document.createElement("span");
    pic.className = "go-pic"; pic.width = pic.height = 1; pic.setAttribute("aria-hidden", "true");
    words.className = "go-words"; name.textContent = "Photo " + n; m.setAttribute("aria-hidden", "true");
    words.appendChild(name); words.appendChild(said);
    li.appendChild(pic); li.appendChild(words); li.appendChild(m); list.appendChild(li);
    var it = { file: file, pic: pic, words: said, mark: m, state: "" };
    mark(it, "wait", "Waiting");
    return it;
  }

  function hex(buffer) { return Array.prototype.map.call(new Uint8Array(buffer), function (x) { return ("0" + x.toString(16)).slice(-2); }).join(""); }
  function print(file) {
    var parts = [file.size + ":", file.slice(0, Math.min(EDGE, file.size))];
    if (file.size > EDGE) parts.push(file.slice(file.size - Math.min(EDGE, file.size - EDGE)));
    return new Blob(parts).arrayBuffer().then(function (b) { return crypto.subtle.digest("SHA-256", b); }).then(hex);
  }
  function open(file) {
    return new Promise(function (ok, no) {
      var img = new Image(), url = URL.createObjectURL(file);
      img.onload = function () { ok({ img: img, close: function () { URL.revokeObjectURL(url); img.src = ""; } }); };
      img.onerror = function () { URL.revokeObjectURL(url); no({ outcome: "unreadable" }); };
      img.src = url;
    });
  }
  function draw(img, edge, quality, into) {
    var w = img.naturalWidth, h = img.naturalHeight, k = Math.min(1, edge / Math.max(w, h));
    var c = into || document.createElement("canvas");
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
    var x = c.getContext("2d");
    if (!x || !w || !h) return Promise.reject({ outcome: "unreadable" });
    x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
    x.drawImage(img, 0, 0, c.width, c.height);
    return new Promise(function (ok, no) {
      c.toBlob(function (b) {
        if (!into) c.width = c.height = 1; // an iPhone gives a page little canvas memory: hand it back
        if (b && b.type === "image/jpeg") ok(b); else no({ outcome: "unreadable" });
      }, "image/jpeg", quality);
    });
  }
  function send(where, body, onPart) {
    return new Promise(function (ok, no) {
      var r = request = new XMLHttpRequest();
      r.open("POST", where);
      r.timeout = 300000;
      r.upload.onprogress = function (e) { if (e.lengthComputable) onPart(e.loaded / e.total); };
      r.onload = function () {
        request = null;
        var o = null;
        try { o = JSON.parse(r.responseText); } catch (e) { o = null; }
        ok(o && o.outcome ? { outcome: String(o.outcome), original: o.original } : { outcome: "lost" });
      };
      r.onerror = r.ontimeout = function () { request = null; no({ outcome: "lost" }); };
      r.onabort = function () { request = null; no({ outcome: "stopped" }); };
      r.send(body);
    });
  }

  function one(it) {
    var held, sum, form = new FormData();
    var part = function (from, to, words) {
      return function (p) { if (it.state === "now") { it.words.textContent = p < 1 ? words + ", " + Math.round(p * 100) + "%" : "Checking"; progress(from + p * (to - from)); } };
    };
    mark(it, "now", "Getting ready");
    return print(it.file).then(function (p) {
      sum = p;
      form.append("print", p); form.append("size", String(it.file.size));
      return open(it.file);
    }).then(function (h) {
      held = h;
      return draw(h.img, SMALL, 0.8, it.pic);
    }).then(function (small) {
      form.append("thumb", small, "thumb.jpg");
      return draw(held.img, FULL, 0.85);
    }).then(function (full) {
      held.close(); held = null;
      form.append("photo", full, "photo.jpg");
      if (stopping) return "stopped";
      mark(it, "now", "Sending");
      return send("/app/photos/add", form, part(0, 0.3, "Sending"));
    }).then(function (r) {
      if (typeof r === "string") return r;
      if (r.outcome !== "added" && r.outcome !== "already") return r.outcome;
      if (r.original === "full") return "no_room";
      // A screenshot (PNG) is as good in its wall-size copy, and the NAS side takes photos only.
      if (r.original !== true || !/^image\\/(jpeg|heic|heif)$/.test(it.file.type)) return r.outcome;
      if (stopping) return "part";
      it.words.textContent = "Sending full size";
      return send("/app/photos/original/" + sum, it.file, part(0.3, 1, "Sending full size")).then(function (w) {
        // A file kind the NAS side doesn't take, or no longer wanted: the photo itself is in, and there is nothing to try again.
        if (w.outcome === "kept" || w.outcome === "already" || w.outcome === "not_a_photo" || w.outcome === "off") return r.outcome;
        return w.outcome === "full" ? "no_room" : "part";
      }, function () { return "part"; });
    }).catch(function (e) {
      if (held) held.close();
      return e && e.outcome ? e.outcome : "unreadable";
    });
  }

  function count(state) { return items.filter(function (i) { return i.state === state; }).length; }
  function progress(part) { bar.max = items.length; bar.value = count("ok") + count("bad") + count("part") + (part || 0) * 0.9; }

  function run() {
    var todo = items.filter(function (i) { return i.state === "wait"; });
    var halted = "";
    working = true; stopping = false;
    root.querySelector(".pick-photos").hidden = true;
    stop.hidden = false; stop.disabled = false; again.hidden = true; done.hidden = true; bar.hidden = false;
    note.className = "note"; note.textContent = "Keep Mantel open until they're all in.";
    var step = function (i) {
      if (i >= todo.length || stopping || halted) return Promise.resolve();
      title.textContent = "Adding " + (items.length - todo.length + i + 1) + " of " + items.length;
      progress(0);
      return one(todo[i]).then(function (o) {
        if (o === "added") mark(todo[i], "ok", "Added");
        else if (o === "already") mark(todo[i], "ok", WORDS.already);
        else if (o === "part") mark(todo[i], "part", NOT_WHOLE);
        else if (o === "no_room") mark(todo[i], "ok", NO_ROOM);
        // Stopped while it was being sent: it may have arrived, so it doesn't claim either way.
        else if (o === "stopped") mark(todo[i], "bad", "Stopped");
        else if (HALT[o]) { halted = HALT[o]; mark(todo[i], "bad", "Not added"); }
        else mark(todo[i], "bad", WORDS[o] || "Mantel couldn't save this one just now.");
        return step(i + 1);
      });
    };
    step(0).then(function () {
      items.forEach(function (i) { if (i.state === "wait") mark(i, "bad", "Not added"); });
      working = false;
      var part = count("part"), ok = count("ok") + part, bad = count("bad");
      title.textContent = ok ? "Added " + plural(ok) + (bad ? ", " + bad + " not added" : "") : "No photos added";
      progress(0); bar.hidden = true;
      note.className = halted ? "error" : "note";
      note.textContent = halted || (ok ? "The wall picks them up in a minute or two." + (part ? " " + plural(part) + (part === 1 ? " is" : " are") + " missing the full size for the NAS. Try again on a good connection." : "") : "");
      if (ok && $("p-none")) $("p-none").hidden = true;
      stop.hidden = true; again.hidden = !bad && !part; done.hidden = false;
      root.querySelector(".pick-photos").hidden = false;
      pick.textContent = "Add More Photos";
    });
  }

  files.addEventListener("change", function () {
    var picked = Array.prototype.slice.call(files.files || []);
    files.value = "";
    if (!picked.length || working) return;
    var over = picked.length > MAX;
    list.textContent = "";
    items = picked.slice(0, MAX).map(function (f, i) { return row(f, i + 1); });
    go.hidden = false;
    run();
    if (over) note.textContent = "Only the first " + MAX + " are being added. Keep Mantel open until they're all in.";
  });
  stop.addEventListener("click", function () { stopping = true; stop.disabled = true; if (request) request.abort(); });
  again.addEventListener("click", function () {
    items.forEach(function (i) { if (i.state === "bad" || i.state === "part") mark(i, "wait", "Waiting"); });
    run();
  });
  window.addEventListener("beforeunload", function (e) { if (working) e.preventDefault(); });
})();
`;
