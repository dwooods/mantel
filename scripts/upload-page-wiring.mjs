// Is the phone's upload page (public/upload.html, served by src/upload.ts) wired right (David, 2026-11-29)?
// Runs the real page in jsdom with a fake fetch. Checks: nothing chosen means a quiet "Upload photos" that
// does nothing; choosing photos shows them and "Upload N photos"; a photo over 30 MB is left out and said so;
// each photo goes alone with the upload header; the button counts "Uploading 2 of 3…"; each preview ends with
// a tick or a cross; the end says "Added N photos to the wall." in large type and turns the button into
// "Add more photos", which opens the phone's picker; a busy wall is waited for; a lost connection stops
// with a plain sentence and marks nothing as failed. Phase C (2026-12-01): an x on each preview removes it
// before upload (and is gone while sending and at the end); the photo on its way is marked; Stop cuts off the
// photo being sent and sends no more, says how many went in, that the cut-off one may still show and how many
// were not sent; Stop during a busy wait sends nothing more. A photo the wall already has (409 "already") gets a
// grey tick, is not counted as added and is named in plain text. Exit 0 only if every check holds.
//
// Not part of `npm test` (it needs jsdom):
//   npm i --no-save jsdom puppeteer-core && node scripts/upload-page-wiring.mjs
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

let JSDOM;
try {
  ({ JSDOM } = await import("jsdom"));
} catch {
  console.error("upload-page-wiring: needs jsdom (npm i --no-save jsdom puppeteer-core)");
  process.exit(2);
}
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
const html = await readFile(path.join(root, "upload.html"), "utf8");
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function load(replies) {
  const dom = new JSDOM(html, { url: "http://192.168.1.50:8789/", runScripts: "dangerously", pretendToBeVisual: true,
    beforeParse(w) {
      w.URL.createObjectURL = () => "blob:x";
      w.URL.revokeObjectURL = () => {};
      w.__sent = [];
      w.__aborted = 0;
      w.fetch = async (url, init) => {
        w.__sent.push({ url, headers: init.headers, body: init.body });
        // A real upload takes a moment, and a real fetch lets go when its signal is aborted.
        await new Promise((r, reject) => {
          const t = setTimeout(r, w.__delay ?? 30);
          init.signal?.addEventListener("abort", () => { clearTimeout(t); w.__aborted++; reject(new w.DOMException("Aborted", "AbortError")); });
        });
        const next = replies.shift() ?? 200;
        if (next === "offline") throw new TypeError("Failed to fetch");
        const status = typeof next === "number" ? next : next.status;
        const body = typeof next === "number" ? (status === 200 ? { added: 1 } : {}) : next.body;
        return { ok: status < 400, status, json: async () => body };
      };
    } });
  const w = dom.window;
  const $ = (s) => w.document.querySelector(s);
  let picked = 0;
  $("#pick").click = () => { picked++; };
  const choose = async (files) => {
    Object.defineProperty($("#pick"), "files", { value: files, configurable: true });
    $("#pick").dispatchEvent(new w.Event("change"));
    await wait(20);
  };
  const file = (name, size = 10) => new w.File([new Uint8Array(size)], name, { type: "image/jpeg" });
  return { w, $, choose, file, picked: () => picked, close: () => w.close() };
}

const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };

{
  const p = load([200, { status: 415, body: { error: "not_a_photo" } }, 200]);
  const go = p.$("#go");
  check(go.disabled && go.textContent === "Upload photos", "nothing chosen: a quiet Upload photos, off");
  check(/Not Secure/.test(p.$(".fine")?.textContent ?? ""), "the small print explains the browser's Not Secure");
  check(/Pick photos to show in the wall's slideshow\./.test(p.$("main .soft").textContent), "the subtitle says what to do");
  await p.choose([p.file("a.jpg"), p.file("b.txt"), p.file("c.jpg"), p.file("huge.jpg", 31 * 1024 * 1024)]);
  check(go.textContent === "Upload 3 photos" && !go.disabled, "choosing shows Upload 3 photos (the one over 30 MB left out)");
  check(/1 photo over 30 MB left out/.test(p.$("#status").textContent), "and says so");
  check(p.w.document.querySelectorAll("#grid div").length === 3, "three previews");
  go.dispatchEvent(new p.w.MouseEvent("click"));
  await wait(5);
  check(/^Uploading \d of 3…$/.test(go.textContent) && go.disabled, `while sending: "${go.textContent}"`);
  await wait(400);
  check(p.w.__sent.length === 3 && p.w.__sent.every((s) => s.url === "/upload" && s.headers["X-Mantel-Upload"] === "1"), "each photo went alone, with the upload header");
  const marks = [...p.w.document.querySelectorAll("#grid div")].map((d) => d.className);
  check(JSON.stringify(marks) === JSON.stringify(["ok", "bad", "ok"]), `each preview ends with a tick or a cross (${marks})`);
  check(!p.$("#done").hidden && p.$("#done").textContent === "Added 2 photos to the wall.", "the end says Added 2 photos to the wall.");
  check(/1 file was not a photo\./.test(p.$("#status").textContent), "and names the one that was not a photo");
  check(go.textContent === "Add more photos" && !go.disabled, "the button becomes Add more photos");
  go.dispatchEvent(new p.w.MouseEvent("click"));
  await wait(10);
  check(p.picked() === 1 && p.w.__sent.length === 3, "Add more photos opens the phone's picker and sends nothing");
  await p.choose([p.file("d.jpg")]);
  check(p.$("#done").hidden && go.textContent === "Upload 1 photo", "choosing again starts afresh");
  p.close();
}

{
  const p = load([503, 200]);
  await p.choose([p.file("a.jpg")]);
  p.$("#go").dispatchEvent(new p.w.MouseEvent("click"));
  await wait(3600);
  check(p.w.__sent.length === 2 && p.$("#done").textContent === "Added 1 photo to the wall.", "a busy wall is waited for, then the photo goes");
  p.close();
}

{
  const p = load([200, "offline"]);
  await p.choose([p.file("a.jpg"), p.file("b.jpg"), p.file("c.jpg")]);
  p.$("#go").dispatchEvent(new p.w.MouseEvent("click"));
  await wait(400);
  const marks = [...p.w.document.querySelectorAll("#grid div")].map((d) => d.className);
  check(p.w.__sent.length === 2, "a lost connection stops the rest");
  check(JSON.stringify(marks) === JSON.stringify(["ok", "", ""]), `and marks nothing as failed (${marks})`);
  check(/Lost the connection to the wall/.test(p.$("#status").textContent) && p.$("#done").textContent === "Added 1 photo to the wall.", "it says so plainly, with what did go in");
  p.close();
}

{
  // Remove before upload.
  const p = load([200, 200, 200]);
  const go = p.$("#go");
  const a = p.file("a.jpg"), b = p.file("b.jpg"), c = p.file("c.jpg");
  await p.choose([a, b, c]);
  const xs = () => [...p.w.document.querySelectorAll("#grid .drop")];
  check(xs().length === 3 && xs()[1].getAttribute("aria-label") === "Remove photo 2", "each preview has an x named for a screen reader");
  xs()[1].dispatchEvent(new p.w.MouseEvent("click"));
  await wait(5);
  check(p.w.document.querySelectorAll("#grid div").length === 2 && go.textContent === "Upload 2 photos", "the x removes that photo and the button counts again");
  check(p.$("#stop").hidden, "no Stop before sending");
  go.dispatchEvent(new p.w.MouseEvent("click"));
  await wait(5);
  check(xs().length === 0, "no x while sending");
  check(!p.$("#stop").hidden && !p.$("#stop").disabled, "Stop shows while sending");
  check(p.w.document.querySelector("#grid div").className === "sending", "the photo on its way is marked");
  await wait(200);
  check(p.w.__sent.length === 2 && p.w.__sent[0].body === a && p.w.__sent[1].body === c, "the removed photo is not sent");
  check(xs().length === 0 && p.$("#stop").hidden, "at the end: no x on the marked photos, no Stop");
  check(p.$("#done").textContent === "Added 2 photos to the wall.", "and the end counts the two");
  p.close();
}

{
  // Removing every photo leaves the quiet button.
  const p = load([]);
  await p.choose([p.file("a.jpg")]);
  p.$("#grid .drop").dispatchEvent(new p.w.MouseEvent("click"));
  await wait(5);
  check(p.$("#go").disabled && p.$("#go").textContent === "Upload photos" && !p.w.document.querySelector("#grid div"), "removing the last photo: no previews, a quiet Upload photos");
  p.close();
}

{
  // Stop mid-send.
  const p = load([200, 200, 200, 200]);
  p.w.__delay = 150;
  await p.choose([p.file("a.jpg"), p.file("b.jpg"), p.file("c.jpg"), p.file("d.jpg")]);
  const go = p.$("#go");
  go.dispatchEvent(new p.w.MouseEvent("click"));
  await wait(220); // the first is in, the second is on its way
  p.$("#stop").dispatchEvent(new p.w.MouseEvent("click"));
  await wait(5);
  await wait(300);
  const marks = [...p.w.document.querySelectorAll("#grid div")].map((d) => d.className);
  check(p.w.__aborted === 1 && p.w.__sent.length === 2, `Stop cuts off the photo being sent and sends no more (${p.w.__sent.length} sent, ${p.w.__aborted} cut off)`);
  check(JSON.stringify(marks) === JSON.stringify(["ok", "", "", ""]), `only what landed is marked (${marks})`);
  check(p.$("#done").textContent === "Stopped. Added 1 photo to the wall.", `the end says it stopped and what went in ("${p.$("#done").textContent}")`);
  const st = p.$("#status").textContent;
  check(/was not added\./.test(st) && /2 photos were not sent\./.test(st), `and that the cut-off one was not added, and how many were not sent ("${st}")`);
  check(go.textContent === "Add more photos" && !go.disabled && p.$("#stop").hidden, "then Add more photos, and Stop is gone");
  check(p.$("#status").className === "", "what Stop left behind is said plainly, not in red");
  p.close();
}

{
  // Stop while waiting for a busy wall: nothing more is sent.
  const p = load([503, 200]);
  await p.choose([p.file("a.jpg"), p.file("b.jpg")]);
  p.$("#go").dispatchEvent(new p.w.MouseEvent("click"));
  await wait(100);
  p.$("#stop").dispatchEvent(new p.w.MouseEvent("click"));
  await wait(200);
  check(p.$("#go").textContent === "Add more photos", "Stop ends a busy wait at once, not after it");
  await wait(3400);
  check(p.w.__sent.length === 1, `Stop during a busy wait sends nothing more (${p.w.__sent.length} sent)`);
  check(p.$("#done").textContent === "Stopped. No photos were added." && /2 photos were not sent\./.test(p.$("#status").textContent), `and says so ("${p.$("#done").textContent}" / "${p.$("#status").textContent}")`);
  p.close();
}

{
  // Already on the wall.
  const p = load([200, { status: 409, body: { error: "already" } }, { status: 409, body: { error: "already" } }]);
  await p.choose([p.file("a.jpg"), p.file("b.jpg"), p.file("c.jpg")]);
  p.$("#go").dispatchEvent(new p.w.MouseEvent("click"));
  await wait(300);
  const marks = [...p.w.document.querySelectorAll("#grid div")].map((d) => d.className);
  check(JSON.stringify(marks) === JSON.stringify(["ok", "dup", "dup"]), `a photo already on the wall gets its own mark, not a cross (${marks})`);
  check(p.$("#done").textContent === "Added 1 photo to the wall.", `and is not counted as added ("${p.$("#done").textContent}")`);
  check(p.$("#status").textContent === "2 photos were already on the wall." && p.$("#status").className === "", `it is said plainly, not in red ("${p.$("#status").textContent}")`);
  p.close();
}

{
  // Every photo sent was already there: the heading says so, not "No photos were added." (David, 2026-12-02).
  const p = load([{ status: 409, body: { error: "already" } }]);
  await p.choose([p.file("a.jpg")]);
  p.$("#go").dispatchEvent(new p.w.MouseEvent("click"));
  await wait(300);
  check(p.$("#done").textContent === "Already on the wall.", `an all-duplicate send is headed "Already on the wall." ("${p.$("#done").textContent}")`);
  check(p.$("#status").textContent === "" && p.$("#status").className === "", `and the heading is not repeated below it ("${p.$("#status").textContent}")`);
  p.close();
}

{
  // A duplicate beside a photo that was not a photo keeps the old heading: something else needs saying.
  const p = load([{ status: 409, body: { error: "already" } }, { status: 415, body: { error: "not_a_photo" } }]);
  await p.choose([p.file("a.jpg"), p.file("b.jpg")]);
  p.$("#go").dispatchEvent(new p.w.MouseEvent("click"));
  await wait(300);
  check(p.$("#done").textContent === "No photos were added." && /1 photo was already on the wall\./.test(p.$("#status").textContent), `a mixed send keeps "No photos were added." and the note ("${p.$("#done").textContent}" / "${p.$("#status").textContent}")`);
  p.close();
}

if (failures.length) { console.error(`upload-page-wiring: ${failures.length} failed`); process.exit(1); }
console.log("upload-page-wiring: all checks passed");
process.exit(0);
