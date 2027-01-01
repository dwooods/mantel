/**
 * The script every page of the phone site loads (/app/shell.js), except the settings pages where keys and sign-ins are
 * typed, which run none. It adds six things, and every page works without it:
 * - With no connection a form is not sent at all: the words stay where they were typed and a line says so. Sending it
 *   would leave an app with no browser buttons on a blank error page. Nothing is kept to be sent later.
 * - A form is sent once. The tapped button says it is working and the form's buttons rest until the next page, so a
 *   second tap cannot send the same change again (the Worker's one-use tickets stay the real guard).
 * - The service worker (push-script.ts) is registered, so a phone with no connection gets Mantel's own page saying so.
 * - Cancel asks before it drops something typed, and a sheet from the bottom closes with a swipe down.
 * - A tapped link shows at once that it was tapped: its tab is marked, and a line at the top says the page is loading
 *   when that takes a moment. The next page is only drawn once Skylight has answered, and until then the app looked
 *   frozen (David, 2026-12-29). Tapping the same link again does not start the wait over.
 * - A field that may be left blank and a countdown's milestone have a Remove, shown while the row has something in it, that
 *   empties the row (page-shell.ts optionalField). Save keeps it.
 * Nothing here reads or writes family data.
 */
export const SHELL_JS = `"use strict";
(function () {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/app/push-worker.js", { scope: "/app/" }).catch(function () {});
  function rest(form, on) {
    if (on) form.setAttribute("aria-busy", "true"); else form.removeAttribute("aria-busy");
    Array.prototype.forEach.call(form.querySelectorAll("button"), function (b) { b.disabled = on; });
  }
  document.addEventListener("submit", function (e) {
    var form = e.target;
    if (e.defaultPrevented || !form.method || form.method.toLowerCase() !== "post") return;
    var said = form.querySelector(".offline");
    if (navigator.onLine === false) {
      e.preventDefault();
      if (!said) {
        said = document.createElement("p");
        said.className = "error offline";
        said.setAttribute("role", "alert");
        (e.submitter && form.contains(e.submitter) ? e.submitter : form.lastElementChild).insertAdjacentElement("beforebegin", said);
      }
      said.textContent = "";
      said.textContent = "No connection. Nothing was sent. Try again once you are back online.";
      return;
    }
    if (said) said.remove();
    // After the browser has read the form: a button that is already resting would leave its own value out.
    setTimeout(function () {
      rest(form, true);
      if (e.submitter) e.submitter.classList.add("busy");
    }, 0);
  });
  // Words that would be lost: typed on this page, or carried here by an earlier step of the same job.
  var typed = /\\/(edit|preview|find|commit)$/.test(location.pathname);
  document.addEventListener("input", function (e) { if (e.target.closest("main form")) typed = true; });
  document.addEventListener("click", function (e) {
    var out = e.target.closest(".cancel");
    if (!out || !typed || !document.querySelector("main input:not([type=hidden]),main textarea")) return;
    e.preventDefault();
    var ask = document.createElement("dialog");
    ask.className = "sheet";
    ask.setAttribute("aria-labelledby", "ask-h");
    function part(tag, words, cls, tap) {
      var el = document.createElement(tag);
      el.textContent = words;
      if (cls) { el.type = "button"; el.className = cls; el.onclick = tap; } else el.id = "ask-h";
      ask.append(el);
    }
    part("h2", "Discard what you typed?");
    part("button", "Discard", "btn main danger", function () { ask.close(); typed = false; out.click(); });
    part("button", "Keep Editing", "btn", function () { ask.close(); });
    ask.onclick = function (c) { if (c.target === ask && c.clientY < ask.getBoundingClientRect().top) ask.close(); };
    ask.onclose = function () { ask.remove(); };
    document.body.append(ask);
    ask.showModal();
  });
  // Remove on a row that may be left blank (page-shell.ts optionalField): an iPhone's date and time fields cannot be cleared.
  function removable(row) {
    row.querySelector(".opt-del").hidden = !Array.prototype.some.call(row.querySelectorAll("input"), function (i) { return i.value; });
  }
  function removables() { Array.prototype.forEach.call(document.querySelectorAll(".opt-row"), removable); }
  removables();
  document.addEventListener("input", function (e) { var row = e.target.closest(".opt-row"); if (row) removable(row); });
  document.addEventListener("click", function (e) {
    var del = e.target.closest(".opt-del");
    if (!del) return;
    var row = del.closest(".opt-row");
    Array.prototype.forEach.call(row.querySelectorAll("input"), function (i) { i.value = ""; });
    typed = true;
    row.focus(); // the button is about to go, and a field would bring up the keyboard
    removable(row);
  });
  // After Cancel's listener above, so a link that only asked a question is not taken for one that opens.
  var going = "", since = 0, soon = 0, bar = null, tabs = null;
  function mark(list) { list.forEach(function (t) { if (t[1]) t[0].setAttribute("aria-current", "page"); else t[0].removeAttribute("aria-current"); }); }
  function arrived() {
    clearTimeout(soon);
    if (bar) bar.remove();
    if (tabs) mark(tabs);
    going = ""; bar = tabs = null;
  }
  document.addEventListener("click", function (e) {
    var a = e.target.closest("a[href]");
    if (!a || e.defaultPrevented || e.button || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || a.target || a.hasAttribute("download") || a.origin !== location.origin) return;
    if (a.hash && a.pathname === location.pathname && a.search === location.search) return;
    if (a.href === going && Date.now() - since < 8000) return e.preventDefault();
    arrived();
    going = a.href;
    since = Date.now();
    if (a.matches(".tab,.nav-link")) {
      tabs = Array.prototype.map.call(a.closest("nav").querySelectorAll("[aria-current]"), function (t) { return [t, true]; });
      mark(tabs.map(function (t) { return [t[0], false]; }));
      if (!tabs.some(function (t) { return t[0] === a; })) tabs.push([a, false]);
      a.setAttribute("aria-current", "page");
    }
    soon = setTimeout(function () {
      bar = document.createElement("div");
      bar.className = "loading";
      bar.setAttribute("role", "status");
      bar.textContent = "Loading";
      document.body.append(bar);
    }, 300);
  });
  // A swipe down puts a sheet away. Its own button, a tap outside and Escape do the same.
  var sheet = null, from = 0, by = 0;
  document.addEventListener("touchstart", function (e) {
    sheet = e.touches.length === 1 ? e.target.closest(".sheet") : null;
    if (sheet && sheet.scrollTop > 0) sheet = null;
    from = e.touches[0].clientY;
    by = 0;
  }, { passive: true });
  document.addEventListener("touchmove", function (e) {
    if (!sheet) return;
    by = Math.max(0, e.touches[0].clientY - from);
    if (by && e.cancelable) e.preventDefault();
    sheet.style.transform = by ? "translateY(" + by + "px)" : "";
  }, { passive: false });
  function lift() {
    if (!sheet) return;
    sheet.style.transform = "";
    if (by > 80) { if (sheet.close) sheet.close(); else sheet.hidePopover(); }
    sheet = null;
  }
  document.addEventListener("touchend", lift);
  document.addEventListener("touchcancel", function () { by = 0; lift(); });
  // Back to a page the phone kept: its buttons work again.
  window.addEventListener("pageshow", function (e) {
    removables(); // the browser may have put typed words back
    if (!e.persisted) return;
    arrived();
    Array.prototype.forEach.call(document.querySelectorAll("form[aria-busy]"), function (f) { rest(f, false); });
    Array.prototype.forEach.call(document.querySelectorAll(".busy"), function (b) { b.classList.remove("busy"); });
  });
})();
`;
