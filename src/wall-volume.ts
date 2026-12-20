/**
 * The wall's volume from a phone, the Pi's side (David, 2026-12-20; worker/wall-volume.ts has the Worker's). The wall
 * can't be reached from outside the house, so this server asks Mantel's Worker every 10 seconds whether a phone has
 * asked for a level, and applies a new ask as the wall setting `volume`, exactly as a tap on the wall would be. The
 * page notices the setting changed (GET /api/volume) and the screen service sets the sound.
 *
 * It also reports the wall's level back (POST /app/wall-volume, {level, seen}) after every change, from a phone or
 * from the wall's own − and +, so the phone shows what the wall really plays at. A report names the newest ask seen,
 * which clears it on the Worker.
 *
 * Never throws. A Worker that can't be reached only means a phone's ask waits for the next read.
 */
import { isVolumeLevel } from "./volume.js";

export interface WallVolumeOptions {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  /** The wall's setting, read and changed. */
  level: () => number;
  setLevel: (level: number) => Promise<boolean>;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  log?: (line: string) => void;
}

/** How often the wall asks for a phone's ask. Each read is one small Worker call (8,640 a day). */
export const VOLUME_POLL_MS = 10_000;

export class WallVolumeLink {
  /** The newest ask applied (or found already in force), so the same ask is never applied twice. */
  private seen = 0;
  /** The level the Worker holds as the wall's; null until read. */
  private workerLevel: number | null = null;
  private polling: Promise<void> | null = null;
  private reporting: Promise<void> = Promise.resolve();
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly log: (line: string) => void;

  constructor(private readonly opts: WallVolumeOptions) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 8000;
    this.log = opts.log ?? (() => undefined);
  }

  start(everyMs = VOLUME_POLL_MS): void {
    void this.poll();
    setInterval(() => void this.poll(), everyMs).unref();
  }

  private headers(extra: Record<string, string> = {}): Record<string, string> {
    return { Accept: "application/json", "CF-Access-Client-Id": this.opts.clientId, "CF-Access-Client-Secret": this.opts.clientSecret, ...extra };
  }

  /** One read; overlapping calls share it. */
  poll(): Promise<void> {
    this.polling ??= this.read().finally(() => {
      this.polling = null;
    });
    return this.polling;
  }

  private async read(): Promise<void> {
    let body: unknown;
    try {
      const res = await this.fetchFn(new URL("/app/wall-volume", this.opts.baseUrl).toString(), {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: this.headers(),
      });
      if (res.status !== 200) return;
      const raw = await res.text();
      if (raw.length > 1000) return;
      body = JSON.parse(raw);
    } catch {
      return;
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return;
    const b = body as { level?: unknown; ask?: unknown };
    this.workerLevel = isVolumeLevel(b.level) ? b.level : null;
    const ask = b.ask && typeof b.ask === "object" && !Array.isArray(b.ask) ? (b.ask as { level?: unknown; seq?: unknown }) : null;
    let took = false;
    if (ask && isVolumeLevel(ask.level) && typeof ask.seq === "number" && Number.isInteger(ask.seq) && ask.seq > this.seen) {
      this.seen = ask.seq;
      took = true;
      if (ask.level !== this.opts.level()) {
        const ok = await this.opts.setLevel(ask.level).catch(() => false);
        this.log(ok ? `volume: ${ask.level}% from a phone` : "volume: a phone's level could not be saved");
      }
    }
    // Tell the Worker when it holds the wrong level, or an ask was taken (that clears it).
    if (took || this.workerLevel !== this.opts.level()) await this.report();
  }

  /** The wall's level changed (a tap on the wall, or a phone's ask applied): tell the Worker. Reports go one at a time. */
  report(): Promise<void> {
    const next = this.reporting.then(async () => {
      const level = this.opts.level();
      if (!isVolumeLevel(level)) return;
      try {
        const res = await this.fetchFn(new URL("/app/wall-volume", this.opts.baseUrl).toString(), {
          method: "POST",
          redirect: "manual",
          signal: AbortSignal.timeout(this.timeoutMs),
          headers: this.headers({ "Content-Type": "application/json" }),
          body: JSON.stringify({ level, seen: this.seen }),
        });
        if (res.status === 204) this.workerLevel = level;
      } catch {
        // The next read finds the Worker's level wrong and reports again.
      }
    });
    this.reporting = next.catch(() => undefined);
    return next;
  }
}
