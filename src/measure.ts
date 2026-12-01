/**
 * Measuring the wall: the Pi server's side (2026-11-20).
 *
 * Flag files in one folder, created and removed only with sudo (the folder belongs to the service user):
 *   on    - the page records frame times, tap delays and freezes and sends them here;
 *   drive - a script is driving the wall: every write from the wall is refused, so it can never
 *           change Skylight.
 * The page can read the flags, never set them. A batch keeps numbers and fixed names only; anything
 * else in it, text from the page included, is dropped before it is written.
 */
import { appendFile, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

export type FrameKind = "swipe" | "tap" | "key";
export interface Batch {
  view?: "calendar" | "meals" | "photos" | "settings";
  frames: { k: FrameKind; d: number[] }[];
  events: { n: string; d: number }[];
  loaf: { d: number; b: number }[];
}

const KINDS = new Set<FrameKind>(["swipe", "tap", "key"]);
const VIEWS = new Set(["calendar", "meals", "photos", "settings"]);
/** Event Timing names worth keeping: the ones a tap, a swipe or a key makes. */
const EVENT_NAMES = new Set(["pointerdown", "pointerup", "click", "keydown", "keyup", "touchstart", "touchend", "mousedown", "mouseup"]);
const MAX_GROUPS = 50;
const MAX_DELTAS = 600;
const MAX_ITEMS = 500;

/** A time in milliseconds the page could really have measured, to a tenth; anything else is dropped. */
function ms(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 60_000 ? Math.round(v * 10) / 10 : null;
}
const obj = (v: unknown): Record<string, unknown> | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** A version-1 batch with only the fields we keep, or null. */
export function cleanBatch(input: unknown): Batch | null {
  const b = obj(input);
  if (!b || b.v !== 1) return null;
  const frames: Batch["frames"] = [];
  for (const g of list(b.frames)) {
    const o = obj(g);
    if (!o || !KINDS.has(o.k as FrameKind)) continue;
    const d = list(o.d).map(ms).filter((x): x is number => x !== null).slice(0, MAX_DELTAS);
    if (d.length) frames.push({ k: o.k as FrameKind, d });
    if (frames.length >= MAX_GROUPS) break;
  }
  const events: Batch["events"] = [];
  for (const e of list(b.events)) {
    const o = obj(e);
    const d = o ? ms(o.d) : null;
    if (o && typeof o.n === "string" && EVENT_NAMES.has(o.n) && d !== null) events.push({ n: o.n, d });
    if (events.length >= MAX_ITEMS) break;
  }
  const loaf: Batch["loaf"] = [];
  for (const e of list(b.loaf)) {
    const o = obj(e);
    const d = o ? ms(o.d) : null;
    const bl = o ? ms(o.b) ?? 0 : 0;
    if (d !== null) loaf.push({ d, b: bl });
    if (loaf.length >= MAX_ITEMS) break;
  }
  return { ...(VIEWS.has(b.view as string) ? { view: b.view as Batch["view"] } : {}), frames, events, loaf };
}

export interface MeasureStatus { on: boolean; drive: boolean }

export class MeasureStore {
  private cached: { at: number; status: MeasureStatus } | null = null;
  private readonly cacheMs: number;
  private readonly maxBytes: number;
  private readonly now: () => number;

  constructor(private readonly dir: string, opts: { cacheMs?: number; maxBytes?: number; now?: () => number } = {}) {
    this.cacheMs = opts.cacheMs ?? 2000;
    this.maxBytes = opts.maxBytes ?? 50 * 1024 * 1024;
    this.now = opts.now ?? Date.now;
  }

  /** Whether each flag file exists, checked at most every couple of seconds. */
  status(): MeasureStatus {
    const t = this.now();
    if (this.cached && t - this.cached.at < this.cacheMs) return this.cached.status;
    const status = { on: existsSync(path.join(this.dir, "on")), drive: existsSync(path.join(this.dir, "drive")) };
    this.cached = { at: t, status };
    return status;
  }

  /** Appends one batch as a line of JSON. "off" when not measuring; "full" at the size cap. */
  async append(batch: Batch): Promise<"ok" | "off" | "full"> {
    if (!this.status().on) return "off";
    const line = JSON.stringify({ t: new Date(this.now()).toISOString(), ...batch }) + "\n";
    let used = 0;
    for (const f of await readdir(this.dir)) {
      if (f.endsWith(".jsonl")) used += (await stat(path.join(this.dir, f))).size;
    }
    if (used + Buffer.byteLength(line) > this.maxBytes) return "full";
    const day = new Date(this.now()).toISOString().slice(0, 10);
    await appendFile(path.join(this.dir, `page-${day}.jsonl`), line);
    return "ok";
  }
}
