/**
 * An open meal's own script (/app/meal-photo.js): adds the photo a person picked or took.
 *
 * - The phone draws it at 1200 on its longest side and sends only that; nothing larger leaves the phone.
 * - The pick is the go-ahead: it is sent at once, then the meal opens again with the photo on it.
 * - One that fails is kept until the page is left, so Try Again works for a photo just taken, which an iPhone doesn't
 *   save anywhere else. Sending it again never adds it twice (meal-photos.ts).
 */
import { DRAW_JS } from "./photo-draw";

export const MEAL_PHOTO_JS = `"use strict";
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var form = $("mp-form");
  if (!form) return;
  var file = $("mp-file"), pick = form.querySelector(".pick-photo"), say = $("mp-say"), again = $("mp-again");
  var ready = null;
  form.hidden = false;

  var WORDS = {
    enough: "This meal has 6 photos already. Remove one to add another.", unreadable: "This photo couldn't be opened here.",
    not_a_photo: "This file isn't a photo that can be read.", too_large: "This photo is too big.",
    full: "Photo storage is full. Tap the profile icon at the top right, then Manage, Photos.",
    off: "Adding photos is turned off. To turn it on, tap the profile icon at the top right, then Manage, Photos.",
    not_set_up: "Photo storage isn't set up yet.",
    stale: "This meal was just changed. Go back to Meals and open it again.",
    refused: "This was refused. Close and open the app, then try again.",
    lost: "No answer. Check the connection, or close and open the app to sign in again. Trying again won't add it twice."
  };
${DRAW_JS}
  function send(blob) {
    return new Promise(function (ok) {
      var body = new FormData(), r = new XMLHttpRequest();
      ["id", "date", "version"].forEach(function (n) { body.append(n, form.elements[n].value); });
      body.append("photo", blob, "photo.jpg");
      r.open("POST", form.getAttribute("data-to"));
      r.timeout = 120000;
      r.upload.onprogress = function (e) { if (e.lengthComputable) say.textContent = e.loaded < e.total ? "Adding, " + Math.round(e.loaded / e.total * 100) + "%" : "Adding"; };
      r.onload = function () {
        var o = null;
        try { o = JSON.parse(r.responseText); } catch (e) { o = null; }
        ok(o && o.outcome ? String(o.outcome) : "lost");
      };
      r.onerror = r.ontimeout = r.onabort = function () { ok("lost"); };
      r.send(body);
    });
  }
  function ended(o) {
    if (o === "added" || o === "already") { ready = null; form.submit(); return; }
    pick.hidden = false;
    say.className = "error";
    say.textContent = WORDS[o] || "The photo couldn't be saved just now.";
    again.hidden = !ready || Boolean(WORDS[o] && o !== "lost");
  }
  function go(blob) {
    pick.hidden = true; again.hidden = true;
    say.className = "note"; say.textContent = "Adding";
    blob.then(function (b) { ready = b; return send(b); }).then(ended, function (e) { ended(e && e.outcome ? e.outcome : "unreadable"); });
  }

  file.addEventListener("change", function () {
    var f = file.files && file.files[0];
    if (!f) return;
    ready = null;
    go(open(f).then(function (h) {
      return draw(h.img, 1200, 0.8).then(function (b) { h.close(); return b; }, function (e) { h.close(); throw e; });
    }));
    file.value = "";
  });
  again.addEventListener("click", function () { if (ready) go(Promise.resolve(ready)); });
})();
`;
