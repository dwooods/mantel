/**
 * Measuring the wall: drives the kiosk the same way each run (2026-11-20), through Chromium's
 * remote-debugging port on the Pi (127.0.0.1:9222, open only while the "port" flag is set).
 *
 *   npm run measure -- drive 3        (from the Mac)
 *
 * It runs on the Mac, not the Pi: the Pi's Node (Debian 13 ships 20) has no built-in WebSocket. The Mac
 * reaches the port through an ssh tunnel that listens only on the Mac's own address; the port still
 * listens only on the Pi's. Where the driver runs does not change the numbers: the page times itself.
 *
 * It refuses to start unless the Pi reports both "on" (the page is recording) and "drive" (every write
 * from the wall is refused). It clicks only selectors on a fixed list, none of which can add, save,
 * change or delete, and checks each element's data before clicking.
 */
import { fileURLToPath } from "node:url";
import path from "node:path";

/** Everything the driver may click. Nothing here can reach a write. */
export const SAFE = [
  '#rail [data-view="calendar"]',
  '#rail [data-view="meals"]',
  '#rail [data-view="photos"]',
  '[data-week="1"]',
  '[data-week="-1"]',
  '[data-week="today"]',
  "button[data-day]",
  "[data-meals]",
  "[data-meal-open]",
  '[data-day-act="close"]',
  '[data-meal-act="close"]',
] as const;

const WRITE = /commit|preview|add|edit|delete|save|repeat/i;

/** True only for a listed selector whose element carries no data naming a write. */
export function guardSelector(sel: string, dataset: Record<string, string>): boolean {
  if (!(SAFE as readonly string[]).includes(sel)) return false;
  return !Object.values(dataset).some((v) => WRITE.test(String(v)));
}

export type Step = { do: "click"; sel: (typeof SAFE)[number]; nth?: number } | { do: "swipe"; dir: 1 | -1 } | { do: "wait"; ms: number };

/** One run: 8 weeks forward and back, Today, each day's sheet, the meal sheet, the Meals screen, Photos. */
export function planRun(): Step[] {
  const s: Step[] = [{ do: "click", sel: '#rail [data-view="calendar"]' }, { do: "wait", ms: 2000 }];
  for (let i = 0; i < 8; i++) s.push({ do: "swipe", dir: 1 }, { do: "wait", ms: 1200 });
  for (let i = 0; i < 8; i++) s.push({ do: "swipe", dir: -1 }, { do: "wait", ms: 1200 });
  s.push({ do: "click", sel: '[data-week="today"]' }, { do: "wait", ms: 1500 });
  for (let d = 0; d < 7; d++) {
    s.push({ do: "click", sel: "button[data-day]", nth: d }, { do: "wait", ms: 1200 }, { do: "click", sel: '[data-day-act="close"]' }, { do: "wait", ms: 800 });
  }
  s.push({ do: "click", sel: "[data-meals]" }, { do: "wait", ms: 1500 }, { do: "click", sel: '[data-meal-act="close"]' }, { do: "wait", ms: 800 });
  s.push({ do: "click", sel: '#rail [data-view="meals"]' }, { do: "wait", ms: 1500 });
  s.push({ do: "click", sel: "[data-meal-open]" }, { do: "wait", ms: 1500 }, { do: "click", sel: '[data-meal-act="close"]' }, { do: "wait", ms: 800 });
  s.push({ do: "click", sel: '#rail [data-view="photos"]' }, { do: "wait", ms: 15000 });
  s.push({ do: "click", sel: '#rail [data-view="calendar"]' }, { do: "wait", ms: 2000 });
  return s;
}

// ----- Talking to Chromium (DevTools Protocol over a WebSocket; Node 22 has one built in) -----

class Cdp {
  private id = 0;
  private waiting = new Map<number, (msg: { result?: any; error?: { message: string } }) => void>();
  private constructor(private readonly ws: WebSocket) {
    ws.addEventListener("message", (e) => {
      const msg = JSON.parse(String(e.data));
      const done = msg.id !== undefined ? this.waiting.get(msg.id) : undefined;
      if (done) { this.waiting.delete(msg.id); done(msg); }
    });
  }
  static async open(url: string): Promise<Cdp> {
    const ws = new WebSocket(url);
    await new Promise<void>((ok, fail) => { ws.addEventListener("open", () => ok()); ws.addEventListener("error", () => fail(new Error("could not reach Chromium's debugging port"))); });
    return new Cdp(ws);
  }
  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((ok, fail) => this.waiting.set(id, (m) => (m.error ? fail(new Error(m.error.message)) : ok(m.result))));
  }
  async evaluate<T>(expression: string): Promise<T> {
    const r = await this.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    return r.result.value as T;
  }
  close() { this.ws.close(); }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function mouse(cdp: Cdp, type: string, x: number, y: number) {
  await cdp.send("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1, pointerType: "mouse" });
}

async function click(cdp: Cdp, sel: (typeof SAFE)[number], nth = 0): Promise<boolean> {
  const at = await cdp.evaluate<{ x: number; y: number; data: Record<string, string> } | null>(
    `(() => { const el = document.querySelectorAll(${JSON.stringify(sel)})[${nth}]; if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + Math.min(r.height / 2, 40), data: { ...el.dataset } }; })()`,
  );
  if (!at) return false;
  if (!guardSelector(sel, at.data)) throw new Error(`refused to click ${sel}`);
  await mouse(cdp, "mouseMoved", at.x, at.y);
  await mouse(cdp, "mousePressed", at.x, at.y);
  await mouse(cdp, "mouseReleased", at.x, at.y);
  return true;
}

/** A drag across the calendar: right to left moves a week forward. */
async function swipe(cdp: Cdp, dir: 1 | -1) {
  const box = await cdp.evaluate<{ x: number; y: number; w: number }>(`(() => { const r = document.getElementById("pview").getBoundingClientRect(); return { x: r.left, y: r.top + r.height / 2, w: r.width }; })()`);
  const from = box.x + box.w * (dir === 1 ? 0.7 : 0.3);
  const to = box.x + box.w * (dir === 1 ? 0.3 : 0.7);
  await mouse(cdp, "mousePressed", from, box.y);
  for (let i = 1; i <= 12; i++) { await mouse(cdp, "mouseMoved", from + ((to - from) * i) / 12, box.y); await sleep(16); }
  await mouse(cdp, "mouseReleased", to, box.y);
}

/** --runs (1 to 20, default 1) and --port (the local port that reaches Chrome, default 9222). */
export function parseArgs(argv: string[]): { runs: number; port: number } {
  const value = (name: string, fallback: string) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 ? argv[i + 1] ?? "" : fallback;
  };
  const runs = /^\d+$/.test(value("runs", "1")) ? Number(value("runs", "1")) : NaN;
  const port = /^\d+$/.test(value("port", "9222")) ? Number(value("port", "9222")) : NaN;
  if (!(runs >= 1 && runs <= 20)) throw new Error("--runs must be 1 to 20");
  if (!(port >= 1024 && port <= 65535)) throw new Error("--port must be 1024 to 65535");
  return { runs, port };
}

async function main() {
  const { runs, port } = parseArgs(process.argv.slice(2));
  if (typeof WebSocket === "undefined") throw new Error("this Node has no built-in WebSocket (Node 22 or later); run it from the Mac: npm run measure -- drive");
  const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as { type: string; url: string; webSocketDebuggerUrl: string }[];
  const page = targets.find((t) => t.type === "page" && t.url.startsWith("http://127.0.0.1:8787"));
  if (!page) throw new Error("the wall's page is not open in Chromium");
  const cdp = await Cdp.open(page.webSocketDebuggerUrl);
  try {
    const flags = await cdp.evaluate<{ on: boolean; drive: boolean }>(`fetch("/api/measure", { cache: "no-store" }).then((r) => r.json())`);
    if (!flags.on || !flags.drive) throw new Error(`not starting: the Pi reports on=${flags.on}, drive=${flags.drive}; both must be true`);
    for (let r = 1; r <= runs; r++) {
      console.log(`measure-drive: run ${r} of ${runs}`);
      for (const step of planRun()) {
        if (step.do === "wait") await sleep(step.ms);
        else if (step.do === "swipe") await swipe(cdp, step.dir);
        else if (!(await click(cdp, step.sel, step.nth))) console.log(`  skipped ${step.sel}${step.nth ? ` #${step.nth}` : ""}: not on screen`);
      }
    }
    // The page sends its numbers every ten seconds: give it time to send the last batch.
    await sleep(12_000);
    console.log("measure-drive: done");
  } finally {
    cdp.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
