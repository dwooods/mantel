/**
 * Where's type-ahead on the phone (David, 2026-12-06: "the wall suggests addresses as you type a location, and the
 * phone page doesn't yet"). The only script on the phone site, served as /app/where.js from this Worker; the pages
 * that load it (an input marked `data-places`) open their CSP for this file and their own origin, nothing else.
 *
 * Rules kept here:
 * - It asks the Worker's own POST /app/places, the route the wall uses, and nothing else: no other host, no key.
 * - Suggestions are family-facing text from Google: put on the page as text (textContent), never as markup.
 * - Waits until typing pauses (as the wall does) and needs 3 letters, so a word typed is one search, not five.
 *   The route's daily cap still applies.
 * - The page works without it: Find Address (the no-script path) is put away only once this has loaded.
 */
export const WHERE_JS = `"use strict";
(function () {
  var input = document.querySelector("input[data-places]");
  if (!input || !window.fetch) return;
  var WAIT_MS = 600, MIN = 3, MAX = 100;
  var find = document.querySelector(".btn.find");
  if (find) find.remove();
  var list = document.createElement("div");
  list.className = "suggest";
  list.id = "where-suggest";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Addresses");
  input.setAttribute("aria-controls", list.id);
  input.insertAdjacentElement("afterend", list);
  var timer = null, seq = 0, shownFor = null;
  function clear() { list.replaceChildren(); input.setAttribute("aria-expanded", "false"); }
  function note(text) {
    var p = document.createElement("p");
    p.className = "note";
    p.textContent = text;
    list.replaceChildren(p);
  }
  function show(items) {
    var buttons = [];
    for (var i = 0; i < items.length && buttons.length < 5; i++) {
      var text = items[i];
      if (typeof text !== "string" || !text.trim()) continue;
      var b = document.createElement("button");
      b.type = "button";
      b.className = "btn pick";
      b.setAttribute("role", "option");
      b.textContent = text;
      b.addEventListener("click", (function (t) { return function () { input.value = t; shownFor = t.trim(); clear(); input.focus(); }; })(text));
      buttons.push(b);
    }
    list.replaceChildren.apply(list, buttons);
    input.setAttribute("aria-expanded", buttons.length ? "true" : "false");
  }
  function ask(query) {
    var mine = ++seq;
    fetch("/app/places", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ input: query }) })
      .then(function (r) { return r.json(); })
      .then(function (body) {
        if (mine !== seq) return;
        shownFor = query;
        if (body && body.status === "ok" && Array.isArray(body.suggestions)) show(body.suggestions);
        else if (body && body.status === "over_limit") note("Address search has been used a lot today. Type the address instead.");
        else clear();
      })
      .catch(function () { if (mine === seq) clear(); });
  }
  input.addEventListener("input", function () {
    if (timer) clearTimeout(timer);
    timer = null;
    var query = input.value.trim();
    if (query.length < MIN || query.length > MAX) { seq++; shownFor = null; clear(); return; }
    if (query === shownFor) return;
    timer = setTimeout(function () { timer = null; ask(query); }, WAIT_MS);
  });
  input.addEventListener("keydown", function (e) { if (e.key === "Escape") clear(); });
  document.addEventListener("click", function (e) { if (e.target !== input && !list.contains(e.target)) clear(); });
})();
`;
