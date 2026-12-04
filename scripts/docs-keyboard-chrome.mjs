// Checks in Chromium that a Docs /preview page never keeps focus in something that takes typing (the Pi's
// keyboard would come up over the Close bar). Pages are faked with route(); nothing is fetched from Google.
// Run: npm run build && node scripts/docs-keyboard-chrome.mjs   (needs Playwright with its Chromium)
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("docs-keyboard-chrome: needs playwright");
  process.exit(2);
}
import { GUARD_PAGE_LIMITS } from "../dist/viewer-guard.js";

const page_ = `<!doctype html><body><textarea id=t></textarea><div id=c contenteditable=true>x</div>
<iframe id=f srcdoc="<textarea id=i></textarea>"></iframe></body>`;
let failed = 0;
const check = (name, ok, extra = "") => { console.log(`${ok ? "ok  " : "FAIL"} ${name} ${ok ? "" : extra}`); if (!ok) failed++; };

const browser = await chromium.launch();
for (const [url, expectHeld] of [
  ["https://docs.google.com/document/d/abcdefghij1234/preview", false],
  ["https://docs.google.com/forms/d/e/abcdefghij1234/viewform", true],
]) {
  const ctx = await browser.newContext();
  await ctx.addInitScript(GUARD_PAGE_LIMITS);
  await ctx.route("**/*", (r) => r.fulfill({ contentType: "text/html", body: page_ }));
  const page = await ctx.newPage();
  await page.goto(url);
  for (const [what, sel] of [["text box", "#t"], ["editable area", "#c"]]) {
    await page.click(sel);
    await page.waitForTimeout(50);
    const held = await page.evaluate((s) => document.activeElement === document.querySelector(s), sel);
    check(`${url.includes("preview") ? "preview" : "form"}: ${what} ${expectHeld ? "keeps" : "lets go of"} focus`, held === expectHeld, `held=${held}`);
  }
  await page.frameLocator("#f").locator("#i").click();
  await page.waitForTimeout(50);
  const inner = await page.evaluate(() => { const d = document.getElementById("f").contentDocument; return d.activeElement && d.activeElement.id === "i" && document.activeElement.id === "f"; });
  check(`${url.includes("preview") ? "preview" : "form"}: text box in a frame ${expectHeld ? "keeps" : "lets go of"} focus`, inner === expectHeld, `held=${inner}`);
  await ctx.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
