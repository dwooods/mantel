/**
 * The wall's own health, reported to the Worker for Manage's Wall and Photos tiles (David, 2026-12-09: during the Pi's
 * Wi-Fi slowdowns the tiles stayed green, because they were all checked from Cloudflare and the Worker counted the wall
 * as seen when a request arrived, before its answer made it back).
 *
 * - `WallHealth.fetch` wraps every call the server makes to the Worker. A call counts as answered only once its whole
 *   body has arrived, and its time runs to that point: in the slowdowns the first byte came in 0.3 s and the rest took
 *   8 to 17 s. A call that threw, a 5xx, or a body cut off counts as failed. A 4xx is an answer (the link worked).
 * - `startHealthReports` sends what the last five minutes looked like once a minute (POST /app/wall-health), with the
 *   photo job's last result. The report is itself a call through `fetch`, so the wall is measured at night too, when
 *   it makes no other reads. Times are sent as ages, so the Pi's clock never has to match the Worker's.
 * - Nothing personal or secret is in a report: counts, milliseconds, a failure kind and the photo job's counts.
 */
import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export const WINDOW_MS = 5 * 60_000;
export const REPORT_EVERY_MS = 60_000;
/** The photo job's result, in the photo cache. Hidden (a dot name), so the slideshow never lists it. */
export const PHOTO_JOB_FILE = ".mantel-photo-job.json";

export type FailKind = "timeout" | "connect" | "http" | "cut_off";

interface Sample {
  at: number;
  ms: number;
  /** null while the body is still arriving. */
  ok: boolean | null;
  kind?: FailKind;
}

export interface ReadsReport {
  /** Calls that finished in the window. */
  calls: number;
  failed: number;
  /** The slowest finished call in the window, ms; null with no calls. */
  slowestMs: number | null;
  /** How long ago the last answered call finished, and the last failure; null when none since the server started. */
  okAgoMs: number | null;
  failAgoMs: number | null;
  lastFail: FailKind | null;
}

export interface WallHealthOptions {
  fetchFn?: typeof fetch;
  now?: () => number;
  windowMs?: number;
}

function failKind(err: unknown): FailKind {
  const name = err instanceof Error ? err.name : "";
  if (name === "TimeoutError" || name === "AbortError") return "timeout";
  return "connect";
}

export class WallHealth {
  readonly #fetch: typeof fetch;
  readonly #now: () => number;
  readonly #windowMs: number;
  #samples: Sample[] = [];
  #okAt: number | null = null;
  #failAt: number | null = null;
  #lastFail: FailKind | null = null;

  constructor(opts: WallHealthOptions = {}) {
    this.#fetch = opts.fetchFn ?? fetch;
    this.#now = opts.now ?? Date.now;
    this.#windowMs = opts.windowMs ?? WINDOW_MS;
  }

  #finish(s: Sample, ok: boolean, kind?: FailKind): void {
    if (s.ok !== null) return;
    const now = this.#now();
    s.ms = now - s.at;
    s.ok = ok;
    if (ok) this.#okAt = now;
    else {
      s.kind = kind;
      this.#failAt = now;
      this.#lastFail = kind ?? "connect";
    }
  }

  /** A fetch that records each call; same arguments and answers as the one it wraps. */
  readonly fetch: typeof fetch = async (input, init) => {
    const s: Sample = { at: this.#now(), ms: 0, ok: null };
    this.#samples.push(s);
    this.#prune();
    let res: Response;
    try {
      res = await this.#fetch(input, init);
    } catch (err) {
      this.#finish(s, false, failKind(err));
      throw err;
    }
    const answered = res.status < 500;
    if (!res.body) {
      this.#finish(s, answered, answered ? undefined : "http");
      return res;
    }
    // The body passes through unchanged; its end, or its error (a timeout part-way, a reset), closes the sample. It is
    // read through even if the caller stops early, so the time is the whole body's (bodies here are small).
    const done = (ok: boolean, kind?: FailKind) => this.#finish(s, ok, kind);
    const source = res.body;
    const watched = new ReadableStream<Uint8Array>({
      async start(controller) {
        const reader = source.getReader();
        try {
          for (;;) {
            const { done: end, value } = await reader.read();
            if (end) break;
            controller.enqueue(value);
          }
          done(answered, answered ? undefined : "http");
          controller.close();
        } catch (err) {
          done(false, failKind(err) === "timeout" ? "timeout" : "cut_off");
          controller.error(err);
        }
      },
    });
    return new Response(watched, { status: res.status, statusText: res.statusText, headers: res.headers });
  };

  #prune(): void {
    const from = this.#now() - this.#windowMs;
    // A call whose body never finished is kept until it ages out of the window.
    this.#samples = this.#samples.filter((s) => s.at >= from);
  }

  report(): ReadsReport {
    this.#prune();
    const now = this.#now();
    const finished = this.#samples.filter((s) => s.ok !== null);
    // A call still waiting longer than any finished one is the slowest so far: a hung read must not look fast.
    const waiting = this.#samples.filter((s) => s.ok === null).map((s) => now - s.at);
    const times = [...finished.map((s) => s.ms), ...waiting];
    return {
      calls: finished.length,
      failed: finished.filter((s) => s.ok === false).length,
      slowestMs: times.length ? Math.max(...times) : null,
      okAgoMs: this.#okAt === null ? null : now - this.#okAt,
      failAgoMs: this.#failAt === null ? null : now - this.#failAt,
      lastFail: this.#lastFail,
    };
  }
}

/** What the photo job saw on its last run (photo-sync-cli.ts writes it; the server reads it). */
export interface PhotoJobStatus {
  /** When the run ended, ms since 1970 by the Pi's clock. */
  at: number;
  /** "none": no NAS set (PHOTO_SOURCE_DIR unset), normal. "empty": the share listed no photos while the cache had some. */
  nas: "none" | "ok" | "unreachable" | "empty";
  /** When a run last read the NAS, across runs; null if never. */
  nasOkAt: number | null;
  /** Photos that failed to convert or back up on that run. */
  failed: number;
}

export async function writePhotoJobStatus(cacheDir: string, status: PhotoJobStatus): Promise<void> {
  const file = path.join(cacheDir, PHOTO_JOB_FILE);
  const tmp = `${file}.tmp`;
  await writeFile(tmp, JSON.stringify(status));
  await rename(tmp, file);
}

const NAS = new Set(["none", "ok", "unreachable", "empty"]);
const when = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

/** The last run's status, or null when there is none or it can't be read. Never throws. */
export async function readPhotoJobStatus(cacheDir: string): Promise<PhotoJobStatus | null> {
  try {
    const raw: unknown = JSON.parse(await readFile(path.join(cacheDir, PHOTO_JOB_FILE), "utf8"));
    if (!raw || typeof raw !== "object") return null;
    const r = raw as Record<string, unknown>;
    if (!when(r.at) || typeof r.nas !== "string" || !NAS.has(r.nas)) return null;
    return {
      at: r.at,
      nas: r.nas as PhotoJobStatus["nas"],
      nasOkAt: when(r.nasOkAt) ? r.nasOkAt : null,
      failed: typeof r.failed === "number" && Number.isInteger(r.failed) && r.failed >= 0 ? r.failed : 0,
    };
  } catch {
    return null;
  }
}

export interface HealthReportBody {
  v: 1;
  reads: ReadsReport;
  /** null when the photo job hasn't written a result yet. */
  photos: { agoMs: number; nas: PhotoJobStatus["nas"]; nasOkAgoMs: number | null; failed: number } | null;
}

export async function healthReport(health: WallHealth, cacheDir: string, now: number): Promise<HealthReportBody> {
  const job = await readPhotoJobStatus(cacheDir);
  return {
    v: 1,
    reads: health.report(),
    photos: job && {
      agoMs: Math.max(0, now - job.at),
      nas: job.nas,
      nasOkAgoMs: job.nasOkAt === null ? null : Math.max(0, now - job.nasOkAt),
      failed: job.failed,
    },
  };
}

export interface ReportOptions {
  health: WallHealth;
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  cacheDir: string;
  everyMs?: number;
  timeoutMs?: number;
  now?: () => number;
}

/** Sends one report. Never throws: a report that doesn't arrive is what the Worker reads as a quiet wall. */
export async function sendHealthReport(o: ReportOptions): Promise<boolean> {
  try {
    const body = await healthReport(o.health, o.cacheDir, (o.now ?? Date.now)());
    const res = await o.health.fetch(new URL("/app/wall-health", o.baseUrl).toString(), {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(o.timeoutMs ?? 20_000),
      headers: {
        "Content-Type": "application/json",
        "CF-Access-Client-Id": o.clientId,
        "CF-Access-Client-Secret": o.clientSecret,
      },
      body: JSON.stringify(body),
    });
    await res.arrayBuffer();
    return res.ok;
  } catch {
    return false;
  }
}

export function startHealthReports(o: ReportOptions): void {
  const every = o.everyMs ?? REPORT_EVERY_MS;
  // The first a minute after start, so the window holds the start-up reads.
  setInterval(() => void sendHealthReport(o), every).unref();
}
