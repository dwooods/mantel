/**
 * How a phone's page opens a picked photo and draws it smaller (photos-script.ts, meal-photos-script.ts). Drawing it
 * again is what leaves the place and time a phone writes into a photo on the phone. Functions for a script's own scope.
 */
export const DRAW_JS = `  function open(file) {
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
  }`;
