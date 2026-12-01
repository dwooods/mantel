/**
 * The family's own places (David, 2026-11-28): every event location the wall has read, kept on the Pi so the
 * add form's Where can suggest them as soon as a letter is typed, with no network.
 *
 * Rules kept here:
 * - Only the location text is kept, with how many different days it was seen on and when it was last seen.
 *   No titles, times or people.
 * - Locations are family-typed text: one line, at most 200 characters, never markup (the page escapes them).
 * - At most MAX_PLACES; the least recently seen go first. A file next to the settings file keeps them across
 *   restarts (mode 600, written whole through a temporary file); with no settings file they live in memory.
 * - The same week is read every five minutes: a day counts once per place, so a place's count is the number
 *   of different days it was used on (at most MAX_DAYS remembered per place).
 */
import { randomBytes } from "node:crypto";
import { chmod, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { WeekData } from "./week.js";

export const MAX_PLACES = 300;
export const MAX_DAYS = 60;
export const MAX_TEXT = 200;
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const DAY = /^\d{4}-\d{2}-\d{2}/;

export interface OwnPlace {
  text: string;
  /** How many different days it was seen on (capped at MAX_DAYS). */
  uses: number;
  /** The latest day it was seen on, YYYY-MM-DD. */
  last: string;
}

interface Entry {
  text: string;
  days: string[];
  seenAt: number;
}

/** A location worth keeping, trimmed with spaces collapsed, or null. */
export function cleanPlace(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const t = raw.replace(/\s+/g, " ").trim();
  return t.length >= 2 && t.length <= MAX_TEXT && !CONTROL.test(t) ? t : null;
}

export class LocalPlaces {
  private entries = new Map<string, Entry>();
  private saving: Promise<void> = Promise.resolve();
  private dirty = false;

  /** `file` null keeps them in memory only. */
  constructor(
    private readonly file: string | null,
    private readonly now: () => number = Date.now,
  ) {}

  /** Never throws: anything unreadable means an empty list. */
  async load(): Promise<void> {
    this.entries.clear();
    if (!this.file) return;
    try {
      const raw = JSON.parse(await readFile(this.file, "utf8")) as unknown;
      if (!Array.isArray(raw)) return;
      for (const e of raw.slice(0, MAX_PLACES)) {
        const o = (e ?? {}) as Record<string, unknown>;
        const text = cleanPlace(o.text);
        const days = Array.isArray(o.days) ? o.days.filter((d): d is string => typeof d === "string" && DAY.test(d)).slice(-MAX_DAYS) : [];
        const seenAt = typeof o.seenAt === "number" && Number.isFinite(o.seenAt) ? o.seenAt : 0;
        if (text && days.length) this.entries.set(text.toLowerCase(), { text, days, seenAt });
      }
    } catch {
      // Missing or unreadable: start empty.
    }
  }

  /** Takes in a reading's event locations. Writes the file only when something changed. */
  observe(data: WeekData | null | undefined): void {
    const items = data && data.events && Array.isArray(data.events.items) ? data.events.items : [];
    const at = this.now();
    let changed = false;
    for (const ev of items) {
      const text = cleanPlace(ev && ev.location);
      const day = typeof ev?.start === "string" && DAY.test(ev.start) ? ev.start.slice(0, 10) : null;
      if (!text || !day) continue;
      const key = text.toLowerCase();
      const e = this.entries.get(key);
      if (!e) {
        this.entries.set(key, { text, days: [day], seenAt: at });
        changed = true;
        continue;
      }
      e.seenAt = at;
      if (!e.days.includes(day)) {
        e.days = [...e.days, day].sort().slice(-MAX_DAYS);
        changed = true;
      }
    }
    if (this.entries.size > MAX_PLACES) {
      const oldest = [...this.entries.entries()].sort((a, b) => a[1].seenAt - b[1].seenAt).slice(0, this.entries.size - MAX_PLACES);
      for (const [k] of oldest) this.entries.delete(k);
      changed = true;
    }
    if (changed) this.save();
  }

  /** Most used first, then most recent; at most `limit`. */
  list(limit = MAX_PLACES): OwnPlace[] {
    return [...this.entries.values()]
      .map((e) => ({ text: e.text, uses: e.days.length, last: e.days[e.days.length - 1] ?? "" }))
      .sort((a, b) => b.uses - a.uses || (a.last < b.last ? 1 : a.last > b.last ? -1 : 0) || a.text.localeCompare(b.text))
      .slice(0, Math.max(0, limit));
  }

  /** Resolves when the last write finished (for tests and shutdown). */
  settled(): Promise<void> {
    return this.saving;
  }

  private save(): void {
    if (!this.file) return;
    this.dirty = true;
    this.saving = this.saving.then(async () => {
      if (!this.dirty || !this.file) return;
      this.dirty = false;
      const body = JSON.stringify([...this.entries.values()]) + "\n";
      const temp = path.join(path.dirname(this.file), `.places-${randomBytes(6).toString("hex")}.tmp`);
      try {
        await writeFile(temp, body, { mode: 0o600 });
        await chmod(temp, 0o600);
        await rename(temp, this.file);
      } catch {
        await unlink(temp).catch(() => {});
      }
    });
  }
}

/** The file beside the settings file, or null when settings live in memory. */
export function placesFileFor(settingsFile: string | null): string | null {
  return settingsFile ? path.join(path.dirname(settingsFile), "places.json") : null;
}
