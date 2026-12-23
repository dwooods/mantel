/**
 * The script every page of the phone site loads (/app/shell.js), except the settings pages where keys and sign-ins are
 * typed, which run none. It adds three things, and every page works without it:
 * - With no connection a form is not sent at all: the words stay where they were typed and a line says so. Sending it
 *   would leave an app with no browser buttons on a blank error page. Nothing is kept to be sent later.
 * - A form is sent once. The tapped button says it is working and the form's buttons rest until the next page, so a
 *   second tap cannot send the same change again (the Worker's one-use tickets stay the real guard).
 * - The service worker (push-script.ts) is registered, so a phone with no connection gets Mantel's own page saying so.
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
  // Back to a page the phone kept: its buttons work again.
  window.addEventListener("pageshow", function (e) {
    if (!e.persisted) return;
    Array.prototype.forEach.call(document.querySelectorAll("form[aria-busy]"), function (f) { rest(f, false); });
    Array.prototype.forEach.call(document.querySelectorAll(".busy"), function (b) { b.classList.remove("busy"); });
  });
})();
`;
