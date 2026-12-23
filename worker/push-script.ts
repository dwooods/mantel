/**
 * The two scripts phone notifications need, each a file of its own from this Worker, nothing inline:
 * - NOTIFY_JS (/app/notifications.js), loaded by the Notifications page only. A phone gives permission and its push
 *   address only to a script, and only from a tap. It talks to this Worker's own /app/notifications routes.
 * - PUSH_WORKER_JS (/app/push-worker.js), the service worker the phone keeps. It shows what arrives and opens the page
 *   on a tap. When a page can't be fetched at all it answers with Mantel's own "No connection" page (plain-page.ts),
 *   which is part of this file. Only opening a page (a GET) is touched: every answer from the network goes through as
 *   it came, nothing is kept, and a change that was being sent is never sent again.
 * Family words are set as text, never as markup.
 */
import { OFFLINE_PAGE } from "./plain-page";

export const PUSH_WORKER_JS = `"use strict";
var OFFLINE = ${JSON.stringify(OFFLINE_PAGE).replace(/</g, "\\u003c")};
self.addEventListener("install", function () { self.skipWaiting(); });
self.addEventListener("activate", function (e) { e.waitUntil(self.clients.claim()); });
self.addEventListener("fetch", function (e) {
  if (e.request.mode !== "navigate" || e.request.method !== "GET") return;
  e.respondWith(fetch(e.request).catch(function () {
    return new Response(OFFLINE, { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }));
});
self.addEventListener("push", function (e) {
  var n = {};
  try { n = e.data.json().notification || {}; } catch (err) { n = {}; }
  // Something is always shown: an iPhone takes the permission back from a site that gets a push and shows nothing.
  e.waitUntil(self.registration.showNotification(String(n.title || "Mantel"), { body: String(n.body || ""), data: { url: String(n.navigate || "") } }));
});
self.addEventListener("notificationclick", function (e) {
  e.notification.close();
  var url = new URL("/app/", self.location.origin);
  try { var u = new URL(e.notification.data.url); if (u.origin === self.location.origin) url = u; } catch (err) {}
  e.waitUntil(self.clients.matchAll({ type: "window" }).then(function (list) {
    if (!list.length) return self.clients.openWindow(url.href);
    return list[0].focus().then(function (c) { return c.navigate(url.href); }).catch(function () { return self.clients.openWindow(url.href); });
  }));
});
`;

export const NOTIFY_JS = `"use strict";
(function () {
  var root = document.getElementById("notify");
  if (!root) return;
  var $ = function (id) { return document.getElementById(id); };
  var form = $("n-form"), save = $("n-save"), test = $("n-test"), off = $("n-off"), state = $("n-state"), msg = $("n-msg");
  var boxes = Array.prototype.slice.call(form.querySelectorAll("input[name=kind]"));
  var key = root.dataset.key, sub = null, reg = null, busy = false;

  function say(text, bad) { msg.textContent = text; msg.className = bad ? "error" : "note"; msg.hidden = !text; }
  function show(on) {
    state.textContent = on ? "On for this device." : "Off for this device.";
    save.textContent = on ? "Save" : "Turn On";
    form.hidden = false; test.hidden = !on; off.hidden = !on;
  }
  function stop(id) { state.textContent = "Not available here yet."; $(id).hidden = false; }
  function bytes(text) {
    var raw = atob(text.replace(/-/g, "+").replace(/_/g, "/")), out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function same(buffer) {
    if (!buffer) return true;
    var a = new Uint8Array(buffer), b = bytes(key);
    return a.length === b.length && a.every(function (x, i) { return x === b[i]; });
  }
  function post(path, body) {
    return fetch("/app/notifications/" + path, { method: "POST", credentials: "same-origin", redirect: "error", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      .then(function (r) { return r.json(); });
  }
  function run(work) {
    if (busy) return;
    busy = true; say("");
    [save, test, off].forEach(function (b) { b.disabled = true; });
    work().catch(function (e) { say(e && e.words ? e.words : "That did not work. Open this page again and retry.", true); })
      .then(function () { busy = false; [save, test, off].forEach(function (b) { b.disabled = false; }); });
  }
  function fail(words) { return Promise.reject({ words: words }); }
  // The list below the card is the Worker's: draw the page again so both agree.
  function done(what) { location.replace("/app/notifications?m=" + what); }
  function picked() { return boxes.filter(function (b) { return b.checked; }).map(function (b) { return b.value; }); }

  function subscribe() {
    if (sub && same(sub.options && sub.options.applicationServerKey)) return Promise.resolve(sub);
    var clear = sub ? sub.unsubscribe() : Promise.resolve();
    return clear.then(function () { return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) }); });
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var kinds = picked();
    if (!kinds.length) return say("Pick at least one, or use Turn Off.", true);
    run(function () {
      // Asked first, straight from the tap: an iPhone ignores the question otherwise.
      return Notification.requestPermission().then(function (p) {
        if (p === "denied") { $("n-blocked").hidden = false; return fail("Notifications are blocked for Mantel on this device."); }
        if (p !== "granted") return fail("Tap Allow when asked, or nothing can be sent.");
        return subscribe();
      }).then(function (s) {
        sub = s;
        var j = s.toJSON();
        return post("save", { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, kinds: kinds });
      }).then(function (r) {
        if (r.status === "too_many") return fail("Too many devices have notifications on. Turn one off below first.");
        if (r.status !== "ok") return fail();
        done(r.first ? "on" : "saved");
      });
    });
  });
  test.addEventListener("click", function () {
    run(function () {
      return post("test", { endpoint: sub.endpoint }).then(function (r) {
        if (r.status === "sent") return say("Test sent. It should arrive in a few seconds.");
        if (r.status === "gone" || r.status === "off") { show(false); return fail("This device had stopped listening. Tap Turn On again."); }
        return fail("The test could not be sent. Try again in a minute.");
      });
    });
  });
  off.addEventListener("click", function () {
    run(function () {
      return post("off", { endpoint: sub.endpoint }).then(function (r) {
        if (r.status !== "ok") return fail();
        return sub.unsubscribe();
      }).then(function () { done("off"); });
    });
  });

  var iphone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  if (iphone && !window.navigator.standalone) return stop("n-install");
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return stop("n-old");
  if (Notification.permission === "denied") { $("n-blocked").hidden = false; state.textContent = "Blocked on this device."; return; }
  navigator.serviceWorker.register("/app/push-worker.js", { scope: "/app/" })
    .then(function () { return navigator.serviceWorker.ready; })
    .then(function (r) { reg = r; return r.pushManager.getSubscription(); })
    .then(function (s) { sub = s; return s ? post("state", { endpoint: s.endpoint }) : { kinds: null }; })
    .then(function (r) {
      if (r.kinds) boxes.forEach(function (b) { b.checked = r.kinds.indexOf(b.value) >= 0; });
      show(!!r.kinds);
    })
    .catch(function () { state.textContent = "Could not check this device."; say("Open this page again and retry.", true); });
})();
`;
