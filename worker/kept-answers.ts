/**
 * Skylight's last answers, kept for up to a minute so that going back to a page of the phone app does not wait for
 * Skylight again (David, 2026-12-31). What it costs: a change made in the Skylight app shows up to a minute late there.
 *
 * Rules:
 * - In memory only, inside the session object, and only good answers. Nothing here is written to storage.
 * - For drawing Home, Calendar and Meals, never for a change, a delete, a preview, a check or the kitchen screen: those
 *   read live. An event's id in a kept answer is as old as one on a page left open, and is checked the same way.
 * - An answer is held from the moment it is asked for, so clear() also drops one still on its way: a page asked for
 *   before a change can never become the next page's answer.
 */
export class KeptAnswers {
  #held = new Map<string, { answer: Promise<{ ok: boolean }>; timer: ReturnType<typeof setTimeout> }>();
  #notBefore = 0;

  /** The kept answer for this key, or a live one, kept for `ms` from now. */
  read<T extends { ok: boolean }>(key: string, ms: number, live: () => Promise<T>): Promise<T> {
    const held = this.#held.get(key);
    if (held) return held.answer as Promise<T>;
    const answer = live();
    if (Date.now() < this.#notBefore) return answer;
    // The timer does two jobs: it ends the minute, and it keeps the object in memory until then. Without a timer
    // Cloudflare puts an idle object to sleep after 10 seconds and its memory is lost.
    const entry = { answer, timer: setTimeout(() => this.#drop(key, entry), ms) };
    this.#held.set(key, entry);
    answer.then(
      (r) => r.ok || this.#drop(key, entry),
      () => this.#drop(key, entry),
    );
    return answer;
  }

  #drop(key: string, entry: { timer: ReturnType<typeof setTimeout> }): void {
    clearTimeout(entry.timer);
    if (this.#held.get(key) === entry) this.#held.delete(key);
  }

  /** Forgets everything, and keeps nothing new for `pauseMs`. */
  clear(pauseMs = 0): void {
    for (const { timer } of this.#held.values()) clearTimeout(timer);
    this.#held.clear();
    if (pauseMs > 0) this.#notBefore = Date.now() + pauseMs;
  }
}
