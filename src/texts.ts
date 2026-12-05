/**
 * Texts to the wall, the Pi's side (David, 2026-11-22 design, 2026-12-03 build): this server asks Mantel's own
 * Worker for recent texts every 30 seconds (no Skylight call), keeps a cleaned copy for the page, and remembers
 * which ones were dismissed on this wall.
 *
 * Rules, as for home control (home.ts):
 * - Fixed https host and headers; redirects are never followed; the token is never returned, logged or put in a URL.
 * - What comes back is rebuilt field by field. The words and the name are untrusted display text: control and
 *   direction-changing characters are dropped and lengths capped here; the page escapes them and keeps links as text.
 * - A failed read keeps the last good list: a text already shown does not vanish because the Wi-Fi blinked.
 * - Settings' Texts Off stops the reads and shows nothing.
 * - Dismissed ids are kept in a file beside the settings (mode 600), only for texts the Worker still returns.
 */
import { randomBytes } from "node:crypto";
import { chmod, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

export interface WallNote {
  id: string;
  /** When the text reached the Worker, ms since the epoch. */
  at: number;
  from: string;
  text: string;
}

export type TextsState = "ok" | "not_configured" | "not_allowed" | "unavailable" | "off";

export interface TextsOptions {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  /** Where dismissed ids are kept; null keeps them in memory only. */
  dismissedFile: string | null;
  /** False while Settings has Texts off. */
  enabled: () => boolean;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HIDDEN = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;
export const MAX_TEXT = 300;
export const MAX_NAME = 24;
const HOUR = 3600_000;

function clean(v: unknown, max: number, lines: boolean): string | null {
  if (typeof v !== "string") return null;
  let s = v.replace(HIDDEN, "");
  s = lines ? s.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n") : s.replace(/\s+/g, " ");
  s = s.trim();
  const chars = Array.from(s);
  if (chars.length === 0) return null;
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : s;
}

/** One note from the Worker, or null if any field is wrong. */
export function readNote(v: unknown, now: number): WallNote | null {
  if (!v || typeof v !== "object") return null;
  const n = v as Record<string, unknown>;
  if (typeof n.id !== "string" || !ID.test(n.id)) return null;
  if (typeof n.at !== "number" || !Number.isFinite(n.at) || n.at < now - 49 * HOUR || n.at > now + 5 * 60_000) return null;
  const from = clean(n.from, MAX_NAME, false);
  const text = clean(n.text, MAX_TEXT, true);
  if (!from || !text) return null;
  return { id: n.id, at: n.at, from, text };
}

export class WallTexts {
  private list: WallNote[] = [];
  private dismissed = new Set<string>();
  private state: TextsState = "unavailable";
  private readonly fetchFn: typeof fetch;
  private readonly timeoutMs: number;
  private readonly now: () => number;
  private loaded: Promise<void> | null = null;
  private saving: Promise<unknown> = Promise.resolve();
  private polling: Promise<void> | null = null;

  constructor(private readonly opts: TextsOptions) {
    this.fetchFn = opts.fetchFn ?? fetch;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.now = opts.now ?? Date.now;
  }

  /** Read now, then every `everyMs`. */
  start(everyMs = 30_000): void {
    void this.poll();
    setInterval(() => void this.poll(), everyMs).unref();
  }

  private load(): Promise<void> {
    this.loaded ??= (async () => {
      if (!this.opts.dismissedFile) return;
      try {
        const ids: unknown = JSON.parse(await readFile(this.opts.dismissedFile, "utf8"));
        if (Array.isArray(ids)) for (const id of ids.slice(0, 100)) if (typeof id === "string" && ID.test(id)) this.dismissed.add(id);
      } catch {
        // Missing or unreadable: nothing dismissed.
      }
    })();
    return this.loaded;
  }

  /** One read. Never throws; overlapping calls share one request. */
  poll(): Promise<void> {
    this.polling ??= this.read().finally(() => {
      this.polling = null;
    });
    return this.polling;
  }

  private async read(): Promise<void> {
    await this.load();
    if (!this.opts.enabled()) {
      this.state = "off";
      return;
    }
    let status = 0;
    let body: Record<string, unknown> = {};
    try {
      const url = new URL("/app/texts", this.opts.baseUrl);
      const res = await this.fetchFn(url.toString(), {
        method: "GET",
        redirect: "manual",
        signal: AbortSignal.timeout(this.timeoutMs),
        headers: { Accept: "application/json", "CF-Access-Client-Id": this.opts.clientId, "CF-Access-Client-Secret": this.opts.clientSecret },
      });
      status = res.status;
      const raw = await res.text();
      if (raw.length > 100_000) throw new Error("too large");
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) body = parsed as Record<string, unknown>;
    } catch {
      if (status === 0) {
        this.state = "unavailable";
        return;
      }
    }
    if ((status >= 300 && status < 400) || status === 401 || status === 403) {
      this.state = "not_allowed";
      return;
    }
    if (body.status === "not_configured") {
      this.state = "not_configured";
      this.list = [];
      return;
    }
    if (status !== 200 || body.status !== "ok" || !Array.isArray(body.notes)) {
      this.state = "unavailable";
      return;
    }
    const now = this.now();
    this.list = (body.notes as unknown[])
      .slice(0, 20)
      .map((n) => readNote(n, now))
      .filter((n): n is WallNote => n !== null)
      .sort((a, b) => b.at - a.at);
    this.state = "ok";
    // Forget dismissals for texts the Worker no longer returns.
    const live = new Set(this.list.map((n) => n.id));
    const before = this.dismissed.size;
    for (const id of this.dismissed) if (!live.has(id)) this.dismissed.delete(id);
    if (this.dismissed.size !== before) await this.save();
  }

  /** What the page shows: newest first, not dismissed here. Nothing while Texts is off. */
  current(): { state: TextsState; notes: WallNote[] } {
    if (!this.opts.enabled()) return { state: "off", notes: [] };
    return { state: this.state, notes: this.list.filter((n) => !this.dismissed.has(n.id)) };
  }

  /** Hide one text on this wall. False for an id this wall does not have. */
  async dismiss(id: unknown): Promise<boolean> {
    await this.load();
    if (typeof id !== "string" || !this.list.some((n) => n.id === id)) return false;
    this.dismissed.add(id);
    await this.save();
    return true;
  }

  private save(): Promise<unknown> {
    const file = this.opts.dismissedFile;
    if (!file) return Promise.resolve();
    const run = this.saving.then(async () => {
      const temp = path.join(path.dirname(file), `.texts-${randomBytes(6).toString("hex")}.tmp`);
      try {
        await writeFile(temp, JSON.stringify([...this.dismissed]) + "\n", { mode: 0o600 });
        await chmod(temp, 0o600);
        await rename(temp, file);
      } catch {
        await unlink(temp).catch(() => {});
      }
    });
    this.saving = run.catch(() => undefined);
    return run;
  }
}

/** The dismissed-texts file beside the settings file, or null when settings are in memory only. */
export function dismissedFileFor(settingsFile: string | null): string | null {
  return settingsFile ? path.join(path.dirname(settingsFile), "texts-dismissed.json") : null;
}
