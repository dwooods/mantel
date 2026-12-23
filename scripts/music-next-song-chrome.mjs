// Checks in Chromium that a music app's next song starts by itself (Pandora stopped after one song, 2026-12-22), with
// the viewer's own flags. The page is a stand-in, not Pandora: each song is a new Audio element started by the last
// one's end, 6.5 s in, once Chromium has forgotten the tap (about 5 s). The strict flags every other page
// gets are run too and must stop at song 1, so this check can fail.
// Run: npm run build && node scripts/music-next-song-chrome.mjs   (needs Playwright with its Chromium)
import { createRequire } from "node:module";
import http from "node:http";
import { viewerArgs } from "../dist/viewer.js";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("music-next-song-chrome: needs playwright");
  process.exit(2);
}

const RATE = 8000, SAMPLES = RATE * 6.5;
const wav = Buffer.alloc(44 + SAMPLES * 2);
wav.write("RIFF", 0); wav.writeUInt32LE(36 + SAMPLES * 2, 4); wav.write("WAVEfmt ", 8); wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(RATE, 24); wav.writeUInt32LE(RATE * 2, 28);
wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write("data", 36); wav.writeUInt32LE(SAMPLES * 2, 40);
for (let i = 0; i < SAMPLES; i++) wav.writeInt16LE(Math.round(Math.sin(i / 3) * 6000), 44 + i * 2);

const html = `<!doctype html><button id="b" style="width:200px;height:200px">Play</button><script>
window.songs = [];
let n = 0;
const next = () => {
  const song = ++n, a = new Audio("/song.wav?" + song);
  a.onended = next;
  a.play().then(() => songs.push(song + " plays"), (e) => songs.push(song + " " + e.name));
};
document.getElementById("b").onclick = next;
</script>`;
const server = http.createServer((req, res) => {
  const song = req.url.startsWith("/song.wav");
  res.setHeader("content-type", song ? "audio/wav" : "text/html");
  res.end(song ? wav : html);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));

const run = async (music) => {
  const flag = viewerArgs("https://example.com/", "/unused", [], undefined, music).filter((a) => a.startsWith("--autoplay-policy="));
  const browser = await chromium.launch({ args: flag });
  try {
    const page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.click("#b");
    await page.waitForTimeout(8500);
    return await page.evaluate(() => window.songs.join(", "));
  } finally {
    await browser.close();
  }
};
const [music, other] = await Promise.all([run(true), run(false)]);
server.close();

let failed = 0;
const check = (name, got, want) => { const ok = got === want; console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${got}`}`); if (!ok) failed++; };
check("a music app's second song starts with no new tap", music, "1 plays, 2 plays");
check("any other page still needs a tap for its second sound", other, "1 plays, 2 NotAllowedError");
process.exit(failed ? 1 : 0);
