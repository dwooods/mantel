/**
 * The script every page of the phone site loads (/app/shell.js), except the settings pages where keys and sign-ins are
 * typed, which run none. It adds two things, and every page works without it:
 * - A form is sent once. The tapped button says it is working and the form's buttons rest until the next page, so a
 *   second tap cannot send the same change again (the Worker's one-use tickets stay the real guard).
 * - The service worker (push-script.ts) is registered, so a phone with no connection gets Mantel's own page saying so.
 * Nothing here reads or writes family data.
 */
export const SHELL_JS = `"use strict";
(function () {
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/app/push-worker.js", { scope: "/app/" }).catch(function () {});
  function rest(form, on) {
    form.toggleAttribute("aria-busy", on);
    Array.prototype.forEach.call(form.querySelectorAll("button"), function (b) { b.disabled = on; });
  }
  document.addEventListener("submit", function (e) {
    var form = e.target;
    if (e.defaultPrevented || !form.method || form.method.toLowerCase() !== "post") return;
    // After the browser has read the form: a button that is already resting would leave its own value out.
    setTimeout(function () {
      rest(form, true);
      if (e.submitter) e.submitter.classList.add("busy");
    }, 0);
  });
  // Back to a page the phone kept: its buttons work again.
  window.addEventListener("pageshow", function (e) {
    if (!e.persisted) return;
    Array.prototype.forEach.call(document.querySelectorAll("form[aria-busy]"), function (f) { rest(f, false); });
    Array.prototype.forEach.call(document.querySelectorAll(".busy"), function (b) { b.classList.remove("busy"); });
  });
})();
`;
