/**
 * How a page follows something that is changing (/app/follow.js): the trivia game, a note on its way to the wall, the
 * wall's volume. Only pages drawn with `refresh` load it. It asks for the page's own address again after that many
 * seconds and puts the new <main> in place of the old one, so nothing flashes, the scroll and the focus stay, and a
 * phone that lost its connection stays on the page and catches up by itself. A phone with scripts off still gets the
 * plain timed reload (page-shell.ts, in <noscript>).
 * - Nothing is asked for while the app is in the background; coming back asks at once.
 * - The page is left alone while a form is being sent or words are being typed.
 * - No answer: a line says the page may be out of date, and it keeps asking.
 * - Any answer that isn't one of the site's own pages (the sign-in ended) opens as a page, so the person sees it.
 * The answer is this Worker's own page, escaped there; its scripts don't run when it is put in place.
 */
export const FOLLOW_JS = `"use strict";
(function () {
  var main = document.querySelector("main[data-refresh]");
  if (!main) return;
  var timer = 0, asking = false, due = false;
  var said = document.createElement("div");
  said.className = "sr";
  said.setAttribute("role", "status");
  document.body.appendChild(said);
  var stale = document.createElement("p");
  stale.className = "error";
  stale.setAttribute("role", "alert");
  function wait(s) { clearTimeout(timer); due = false; if (s > 0) timer = setTimeout(ask, s * 1000); }
  function resting() {
    var on = document.activeElement;
    return !!main.querySelector("form[aria-busy]") || !!(on && main.contains(on) && /^(INPUT|TEXTAREA|SELECT)$/.test(on.tagName));
  }
  function key(e) { return [e.tagName, e.id, e.getAttribute("href"), e.name, e.value, e.textContent].join("|"); }
  function put(next) {
    main.setAttribute("data-refresh", next.getAttribute("data-refresh") || "0");
    if (next.innerHTML !== shown) {
      var on = main.contains(document.activeElement) ? key(document.activeElement) : "";
      shown = next.innerHTML;
      main.replaceChildren.apply(main, Array.prototype.slice.call(next.childNodes));
      if (on) {
        var same = Array.prototype.filter.call(main.querySelectorAll("a,button,summary"), function (e) { return key(e) === on; })[0] || main.querySelector("h1");
        if (same.tagName === "H1") same.tabIndex = -1;
        same.focus({ preventScroll: true });
      }
      var news = main.querySelector("[role=alert],[role=status],.qtext");
      said.textContent = news ? news.textContent : "";
    }
  }
  function ask() {
    if (asking) return;
    if (document.hidden) { due = true; return; }
    if (resting()) return wait(2);
    asking = true;
    fetch(location.href, { headers: { Accept: "text/html" }, credentials: "same-origin", redirect: "manual", cache: "no-store" }).then(function (r) {
      return r.type === "opaqueredirect" ? "" : r.text();
    }).then(function (text) {
      asking = false;
      var next = text && new DOMParser().parseFromString(text, "text/html").querySelector(".page > main");
      if (!next) return location.reload();
      if (resting()) return wait(2);
      stale.remove();
      put(next);
      wait(Number(main.getAttribute("data-refresh")));
    }, function () {
      asking = false;
      if (!stale.isConnected) { stale.textContent = "No connection. This may be out of date."; main.insertBefore(stale, main.children[1] || null); }
      wait(5);
    });
  }
  var shown = main.innerHTML;
  document.addEventListener("visibilitychange", function () { if (!document.hidden && due) ask(); });
  window.addEventListener("online", function () { if (stale.isConnected) ask(); });
  wait(Number(main.getAttribute("data-refresh")));
})();
`;
