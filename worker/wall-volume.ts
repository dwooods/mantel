/**
 * The wall's volume from a phone (David, 2026-12-20: "a Volume row with − / + that acts at once"). The wall cannot be
 * reached from outside the house, so a phone leaves an ask here and the wall picks it up:
 *
 * - The House page's − and + (house-page.ts) store an ask: the level, a number that goes up by one per ask, and when.
 * - The wall (src/wall-volume.ts on the Pi) reads GET /app/wall-volume every 10 seconds with the display's service
 *   token. A new ask is applied as a wall setting, exactly as a tap on the wall would be.
 * - The wall reports its level (POST /app/wall-volume, {level, seen}) after every change, from the phone or on the
 *   wall itself. A report that has seen the newest ask clears it, so the phone shows the wall's real level again.
 *
 * Only a whole percent from 10 to 100 in steps of 10 is ever stored, the same rule as the wall's own setting. Stored
 * in the session Durable Object; a number and two times, nothing about who asked.
 */

export const VOLUME_MIN = 10;
export const VOLUME_MAX = 100;
export const VOLUME_STEP = 10;
export const isVolumeLevel = (v: unknown): v is number =>
  typeof v === "number" && Number.isInteger(v) && v >= VOLUME_MIN && v <= VOLUME_MAX && v % VOLUME_STEP === 0;

/** An ask older than this is not applied by a wall that comes back from a long outage: it is no longer what anyone wants. */
export const ASK_TTL_MS = 10 * 60_000;

export interface WallVolume {
  /** The level the wall last reported, or null if it never has (older Pi software). */
  level: number | null;
  /** When it reported it. */
  reportedAt: number | null;
  /** The newest ask from a phone that the wall has not yet reported seeing. */
  ask: { level: number; seq: number; at: number } | null;
  /** The newest ask's number, kept when the ask is cleared so numbers never repeat. */
  seq: number;
}

export const EMPTY_VOLUME: WallVolume = { level: null, reportedAt: null, ask: null, seq: 0 };

/** A phone's − or +: one step from what the phone shows (the pending ask, else the wall's level, else full). */
export function stepFrom(v: WallVolume, by: number): number {
  const base = v.ask ? v.ask.level : isVolumeLevel(v.level) ? v.level : VOLUME_MAX;
  return Math.min(VOLUME_MAX, Math.max(VOLUME_MIN, base + (by > 0 ? VOLUME_STEP : -VOLUME_STEP)));
}

export function withAsk(v: WallVolume, level: number, now: number): WallVolume {
  const seq = v.seq + 1;
  return { ...v, ask: { level, seq, at: now }, seq };
}

/** The wall's report: its level, and the newest ask it has seen. An ask it has seen is cleared. */
export function withReport(v: WallVolume, level: number, seen: number, now: number): WallVolume {
  const ask = v.ask && v.ask.seq > seen ? v.ask : null;
  return { ...v, level, reportedAt: now, ask };
}

/** What the wall reads: an ask only while it is fresh. */
/**
 * The House page reloads itself once the wall should have taken an ask (David, 2026-12-20: "it doesnt reload itself").
 * Only for an ask under a minute old, so a wall that is off doesn't keep a phone reloading for ten minutes.
 */
export const REFRESH_SECONDS = 15;
export const REFRESH_WINDOW_MS = 60_000;
export function refreshFor(v: WallVolume, now: number): number | undefined {
  return v.ask && now - v.ask.at >= 0 && now - v.ask.at < REFRESH_WINDOW_MS ? REFRESH_SECONDS : undefined;
}

export function forWall(v: WallVolume, now: number): { level: number | null; ask: { level: number; seq: number } | null } {
  const ask = v.ask && now - v.ask.at < ASK_TTL_MS ? { level: v.ask.level, seq: v.ask.seq } : null;
  return { level: v.level, ask };
}

/**
 * The wall's volume (David, 2026-12-20): − 60% + that acts at once, as the thermostat does. The wall reads the ask
 * within 10 seconds (wall-volume.ts); until it reports back, the card says the level was asked for. The level shown is
 * the pending ask, else the wall's own report, so a second tap steps on from the first.
 */
export function volumeCard(v: WallVolume): string {
  const shown = v.ask ? v.ask.level : v.level;
  const can = (by: number) => (shown === null ? true : by > 0 ? shown < VOLUME_MAX : shown > VOLUME_MIN);
  const step = (by: number, sign: string) =>
    `<form method="post" action="/app/house/volume" class="tap"><button type="submit" name="step" value="${by > 0 ? "up" : "down"}" class="step" aria-label="${by > 0 ? "Louder" : "Quieter"}"${can(by) ? "" : " disabled"}>${sign}</button></form>`;
  const note = v.ask
    ? `<p class="note">Asked for ${v.ask.level}%. The wall changes within 15 seconds.</p>`
    : v.level === null
      ? `<p class="note">The wall hasn't said its volume yet.</p>`
      : `<p class="note">All of the wall's sound: music, videos, timers and the doorbell.</p>`;
  return (
    `<section class="card dev"><div class="dev-head"><h3>Wall volume</h3></div>` +
    `<div class="hero"><div class="dial">${step(-1, "−")}<span class="target">${shown === null ? "–" : `${shown}%`}</span>${step(1, "+")}</div></div>${note}</section>`
  );
}


