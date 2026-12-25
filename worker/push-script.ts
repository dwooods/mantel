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
  var kinds = $("n-kinds"), state = $("n-state"), msg = $("n-msg");
  var boxes = Array.prototype.slice.call(kinds.querySelectorAll("input"));
  // saved: what the Worker last said this device is told about. The switches go back to it when a change fails.
  var key = root.dataset.key, sub = null, reg = null, saved = [], busy = false, again = false;

  function say(text, bad) { msg.textContent = text; msg.className = bad ? "error" : "note"; msg.hidden = !text; }
  function set(list) { saved = list; boxes.forEach(function (b) { b.checked = list.indexOf(b.name) >= 0; }); }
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
  function fail(words) { return Promise.reject({ words: words }); }
  function picked() { return boxes.filter(function (b) { return b.checked; }).map(function (b) { return b.name; }); }
  // The list of devices below is the Worker's: only that part is drawn again.
  function devices() {
    return fetch("/app/notifications", { credentials: "same-origin", redirect: "error", cache: "no-store" }).then(function (r) { return r.text(); }).then(function (text) {
      var next = new DOMParser().parseFromString(text, "text/html").getElementById("n-devices");
      if (next) $("n-devices").replaceWith(next);
    }).catch(function () {});
  }

  function subscribe() {
    // An address the Worker has forgotten is one nothing could reach: get a new one.
    if (sub && saved.length && same(sub.options && sub.options.applicationServerKey)) return Promise.resolve(sub);
    var clear = sub ? sub.unsubscribe() : Promise.resolve();
    return clear.then(function () { return reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) }); });
  }

  function turnOff() {
    if (!sub) return Promise.resolve([]);
    return post("off", { endpoint: sub.endpoint }).then(function (r) {
      if (r.status !== "ok") return fail();
      var old = sub;
      sub = null;
      return old.unsubscribe().catch(function () {});
    }).then(function () { return []; });
  }
  function turnOn(want) {
    // Asked first, straight from the tap: an iPhone ignores the question otherwise.
    return Notification.requestPermission().then(function (p) {
      if (p === "denied") { $("n-blocked").hidden = false; return fail("Notifications are blocked for Mantel on this device."); }
      if (p !== "granted") return fail("Tap Allow when asked, or nothing can be sent.");
      return subscribe();
    }).then(function (s) {
      sub = s;
      var j = s.toJSON();
      return post("save", { endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, kinds: want });
    }).then(function (r) {
      if (r.status === "too_many") return fail("Too many devices have notifications on. Remove one below first.");
      if (r.status === "not_sent") return fail("Notifications can't reach this device just now. Try again in a minute.");
      if (r.status !== "ok") return fail();
      if (r.first) say("On. The first one is on its way.");
      return want;
    });
  }
  // The tap is the save. One change is sent at a time; taps made meanwhile go together after it.
  function change() {
    if (busy) { again = true; return; }
    busy = true;
    say("");
    var want = picked();
    (want.length ? turnOn(want) : turnOff()).then(function (now) {
      saved = now;
      return devices();
    }, function (e) {
      again = false;
      set(saved);
      say(e && e.words ? e.words : "That was not saved. Try again in a minute.", true);
    }).then(function () {
      busy = false;
      if (again) { again = false; if (picked().join() !== saved.join()) change(); }
    });
  }
  boxes.forEach(function (b) { b.addEventListener("change", change); });

  var iphone = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  if (iphone && !window.navigator.standalone) return stop("n-install");
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return stop("n-old");
  if (Notification.permission === "denied") { $("n-blocked").hidden = false; state.textContent = "Blocked on this device."; return; }
  navigator.serviceWorker.register("/app/push-worker.js", { scope: "/app/" })
    .then(function () { return navigator.serviceWorker.ready; })
    .then(function (r) { reg = r; return r.pushManager.getSubscription(); })
    .then(function (s) { sub = s; return s ? post("state", { endpoint: s.endpoint }) : { kinds: null }; })
    .then(function (r) {
      set(r.kinds || []);
      state.hidden = true;
      kinds.hidden = false;
    })
    .catch(function () { state.textContent = "Could not check this device."; say("Open this page again and retry.", true); });
})();
`;
