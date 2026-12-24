/**
 * The link viewer (David, 2026-12-02: "click the link and see the page as a popup and scroll, then close it").
 *
 * Most recipe sites refuse to be shown inside another page, and some only let a real browser past their
 * bot check, so the real page cannot be a popup inside the wall page. Instead the screen service (which
 * runs in the desktop user's session) opens it in a second Chromium window over the wall, with its own
 * profile, and closes it again. The wall page shows a Close bar along the bottom while it is open.
 *
 * - Only an https link on the allowlist (src/link-sites.ts, the same file the server reads) opens.
 * - One window at a time: a new link closes the old window first. The exception (David, 2026-12-20: opening a
 *   recipe stopped the music): a music app stays playing behind the wall while a link's page (not a video) is open
 *   over it, and is back behind the wall when the page closes. The page opens in a second profile
 *   (`linkProfileDir`), so it is a browser of its own: with the music's profile Chromium would hand the address to the
 *   music's browser and the page could not be closed on its own.
 * - The window closes itself after `idleMs` with no touch on the screen (the screen service sees every
 *   touch, in either window), and when the screen goes off (sleep).
 * - Leaving the allowed sites, new tabs and windows, downloads and full screen (but for Apps' own pages) are stopped by the viewer's
 *   own extension (src/viewer-guard.ts), loaded into this profile only, never into the kiosk.
 */
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";
import { pickUrl, type WebApp, type YouTubePick } from "./apps.js";
import { matchLink, PLAYER_PAGE, viewerUrl, type LinkSite } from "./link-sites.js";

/** What a spawned viewer must offer. Faked in tests. */
export interface ViewerProcess {
  pid?: number;
  once(event: "exit", listener: () => void): unknown;
}

/**
 * Music behind the wall (David, 2026-12-07: "music keeps on, wall comes back"). Whether the viewer is making sound,
 * and the window's minimise and restore, come from the desktop session (src/viewer-window.ts); faked in tests.
 */
export interface ViewerMusic {
  /** True while a process of the viewer (`pid`, the browser that was spawned) is playing sound. */
  playing(pid: number): Promise<boolean>;
  /** Minimises the viewer window (`url` is the address it was opened with). Resolves false if that failed. */
  hide(url: string): Promise<boolean>;
  /** Brings the minimised window back over the wall. Resolves false if that failed. */
  show(url: string): Promise<boolean>;
  /**
   * Turns the viewer's sound down (`on`) or back to where it was (David, 2026-12-07: a ring at the door must be
   * heard over the music). Optional: without it the music plays on at its own volume.
   */
  quiet?(pid: number, on: boolean): Promise<boolean>;
  /** Pauses (`play` false) or plays the viewer's music (the Playing sheet, David 2026-12-20). Optional. */
  pause?(pid: number, play: boolean): Promise<boolean>;
}

export interface ViewerOptions {
  sites: () => readonly LinkSite[];
  /** Apps > YouTube's picks (src/apps.ts), the same file the Pi server reads. Absent: none. */
  youtube?: () => readonly YouTubePick[];
  /** Apps' web apps (Plex; src/apps.ts), from the same file. Absent: none. */
  web?: () => readonly WebApp[];
  /** The viewer's own Chromium profile folder (never the kiosk's). */
  profileDir: string;
  /** The profile a link's page (a recipe, a Google Doc) opens in, apart from the apps'. Default `profileDir` + "-links". */
  linkProfileDir?: string;
  /** How long with no touch before the window closes itself (while it makes no sound). */
  idleMs: number;
  /** Music behind the wall. Absent: an app window closes after `idleMs` like any other. */
  music?: ViewerMusic;
  /** How long with no touch before an app that is playing drops behind the wall. Default 5 minutes. */
  hideMs?: number;
  /** How long a window behind the wall may be silent (paused, finished) before it closes. Default 10 minutes. */
  quietMs?: number;
  /**
   * Longest a page held behind the wall for a timer's alarm (a recipe, David 2026-12-08) waits there for the wall to
   * bring it back before it closes. Default 20 minutes (a done timer clears itself after 15).
   */
  holdMs?: number;
  /** Longest the music stays turned down for the chime, if the wall never asks it back up (a reload). Default 30 s. */
  duckMs?: number;
  /** The wall's video page (public/player.html) on the Pi server; default http://127.0.0.1:8787/player.html. */
  playerPage?: string;
  /** Unpacked extension folders loaded into the viewer (the guard, and the ad blocker when installed). */
  extensions?: () => readonly string[];
  spawn?: (url: string, profileDir: string, extensions: readonly string[], userAgent?: string, music?: boolean) => ViewerProcess;
  /** Ends the viewer's whole process group. */
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  now?: () => number;
  log?: (line: string) => void;
}

export interface ViewerStatus {
  open: boolean;
  /** The site shown, for the Close bar ("example.org"); never the path. */
  host: string | null;
  /** Minimised behind the wall, still playing (an Apps web app only). */
  hidden: boolean;
  /** The Apps web app's place in the list when the window is one, so the wall can mark its tile; else null. */
  app: number | null;
  /** A music app (src/apps.ts WebApp.music): the bar offers Back to wall. Video never goes behind the wall. */
  music: boolean;
  /**
   * Hidden only while a timer's alarm is up (David, 2026-12-08: a recipe stays open behind the alarm and comes back
   * after Stop). Not playing: the wall does not mark Apps as Playing for it.
   */
  held: boolean;
  /** Plays video or music (an app, a pick, a video link), so the bar has the volume; a recipe or a doc does not. */
  sound: boolean;
}

/** The Chromium arguments for the viewer window. Exported for tests: no flag that weakens the browser. */
/**
 * What a web app marked `chromebook` tells the site it is (Prime Video, David 2026-12-02). Amazon refuses copy-protected
 * video to Chromium on Linux ARM (error 7031, seen on the Pi); told it is a Chromebook (the same processor, and
 * supported), it plays (seen on the Pi 2026-12-02 7:53 PM). Amazon can stop accepting this at any time.
 */
export const CHROMEBOOK_UA = "Mozilla/5.0 (X11; CrOS aarch64 15359.58.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36";

export function viewerArgs(url: string, profileDir: string, extensions: readonly string[] = [], userAgent?: string, music = false): string[] {
  // Only these extensions, nothing else that may have found its way into the profile. A comma in a path would split it.
  const ext = extensions.filter((e) => e.startsWith("/") && !e.includes(","));
  const load = ext.length ? [`--load-extension=${ext.join(",")}`, `--disable-extensions-except=${ext.join(",")}`] : [];
  return [
    `--app=${url}`,
    `--user-data-dir=${profileDir}`,
    // No --class: on Wayland Chromium names an app window "chrome-<host>__-<profile>" whatever --class says. labwc's
    // rule (deploy/pi/labwc-rc.xml) matches that name: above the Close bar, no title bar, always on top.
    "--ozone-platform=wayland",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-session-crashed-bubble",
    "--noerrdialogs",
    "--overscroll-history-navigation=0",
    "--password-store=basic",
    // A tap for every play, so a recipe page's ads never start talking on their own. Not for a music app: Pandora
    // plays the next song without a tap, and under that rule Chromium refuses each new song's player, so the
    // music stopped after one song (David, 2026-12-22; scripts/music-next-song-chrome.mjs). There, one tap on the
    // page is enough, which is how desktop Chrome treats every site.
    `--autoplay-policy=${music ? "document-user-activation-required" : "user-gesture-required"}`,
    // No web notifications or push (David, 2026-12-03): a YouTube notification popped up over the Close bar and
    // the keyboard arrow. This removes the Notification and Push APIs in the viewer only, even for a site that
    // was allowed them earlier in this profile.
    "--disable-notifications",
    ...load,
    ...(userAgent ? [`--user-agent=${userAgent}`] : []),
  ];
}

/** How long the sheet's own Pause or Play is the answer to "is it playing?" (a paused Chromium's stream lingers). */
export const ASKED_TRUST_MS = 15_000;

const chromium = (url: string, profileDir: string, extensions: readonly string[], userAgent?: string, music?: boolean): ViewerProcess => {
  const child: ChildProcess = nodeSpawn("chromium", viewerArgs(url, profileDir, extensions, userAgent, music), { detached: true, stdio: "ignore" });
  child.on("error", () => undefined);
  child.unref();
  return child;
};

/** A music app kept playing behind the wall while a link's page is open over it. */
interface Parked {
  proc: ViewerProcess;
  url: string;
  host: string;
  app: number | null;
  lastSound: number;
}

export class Viewer {
  private proc: ViewerProcess | null = null;
  /** The music app behind the wall while a link's page is shown (David, 2026-12-20); null otherwise. */
  private parked: Parked | null = null;
  private host: string | null = null;
  private url: string | null = null;
  private app: number | null = null;
  /** The open app is a music app: only then may it play on behind the wall. */
  private musicApp = false;
  /** A link's page (a recipe, a Google Doc), not a video: it may wait behind a timer's alarm. */
  private page = false;
  private hidden = false;
  /** Behind the wall for a timer's alarm (not playing): since when, or 0. */
  private heldSince = 0;
  /** When the viewer was last heard making sound (or was hidden, or brought back). */
  private lastSound = 0;
  private asked: { proc: ViewerProcess; on: boolean; at: number } | null = null;
  private probing = false;
  /** The music is turned down for a ring; the timer turns it back up if the wall never says the ring ended. */
  private quietTimer: ReturnType<typeof setTimeout> | null = null;
  private lastTouch: number;
  private readonly opts: ViewerOptions;
  private readonly spawnFn: (url: string, profileDir: string, extensions: readonly string[], userAgent?: string, music?: boolean) => ViewerProcess;
  private readonly killFn: (pid: number, signal: NodeJS.Signals) => void;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(opts: ViewerOptions) {
    this.opts = opts;
    this.spawnFn = opts.spawn ?? chromium;
    this.killFn = opts.kill ?? ((pid, sig) => process.kill(-pid, sig));
    this.now = opts.now ?? Date.now;
    this.log = opts.log ?? (() => undefined);
    this.lastTouch = this.now();
  }

  status(): ViewerStatus {
    const open = this.proc !== null;
    return { open, host: open ? this.host : null, hidden: open && this.hidden, app: open ? this.app : null, music: open && this.musicApp, held: open && this.hidden && this.heldSince > 0, sound: open && !this.page };
  }

  /** Opens a link in the viewer window. Refuses anything not on the allowlist. */
  open(link: unknown): { ok: true } | { ok: false; reason: "not_allowed" | "failed" } {
    const m = typeof link === "string" ? matchLink(link, this.opts.sites()) : null;
    const target = m ? viewerUrl(m.url, this.opts.playerPage) : null;
    if (!m || !target) return { ok: false, reason: "not_allowed" };
    // A YouTube link opens in the wall's player page: a video, which never waits behind the wall, and whose sound
    // must not play over the music, so the music closes as before. A page (a recipe) keeps the music on.
    const page = !target.startsWith(this.opts.playerPage ?? PLAYER_PAGE);
    const r = this.launch(target, m.url.hostname.replace(/^www\./, ""), undefined, null, false, page);
    if (r.ok) this.page = page;
    return r;
  }

  /**
   * Opens Apps > YouTube's pick at place `n` (David, 2026-12-02). The page sends only the place; the id comes
   * from the file this service read, so the wall page can never ask for anything that is not listed.
   */
  openPick(n: unknown): { ok: true } | { ok: false; reason: "not_allowed" | "failed" } {
    const picks = this.opts.youtube?.() ?? [];
    const pick = typeof n === "number" && Number.isInteger(n) && n >= 0 && n < picks.length ? picks[n] : null;
    if (!pick) return { ok: false, reason: "not_allowed" };
    return this.launch(pickUrl(pick, this.opts.playerPage ?? PLAYER_PAGE), "YouTube");
  }

  /** Opens Apps' web app at place `n` (Plex, David 2026-12-02). As with picks, the page sends only the place. */
  openWeb(n: unknown): { ok: true } | { ok: false; reason: "not_allowed" | "failed" } {
    const web = this.opts.web?.() ?? [];
    const app = typeof n === "number" && Number.isInteger(n) && n >= 0 && n < web.length ? web[n] : null;
    if (!app) return { ok: false, reason: "not_allowed" };
    return this.launch(app.url, app.title, app.chromebook ? CHROMEBOOK_UA : undefined, n as number, app.music === true);
  }

  private launch(target: string, host: string, userAgent?: string, app: number | null = null, music = false, page = false): { ok: true } | { ok: false; reason: "failed" } {
    const profile = page ? (this.opts.linkProfileDir ?? `${this.opts.profileDir}-links`) : this.opts.profileDir;
    if (page && this.proc && this.musicApp && this.opts.music) this.park();
    else if (page) this.end(this.proc, "another link");
    else this.close("another link");
    this.proc = null;
    let proc: ViewerProcess;
    try {
      proc = this.spawnFn(target, profile, this.opts.extensions?.() ?? [], userAgent, app !== null && music);
    } catch {
      this.unpark();
      return { ok: false, reason: "failed" };
    }
    this.proc = proc;
    this.host = host;
    this.url = target;
    this.app = app;
    this.musicApp = app !== null && music;
    this.page = false;
    this.heldSince = 0;
    this.hidden = false;
    this.lastSound = 0;
    this.lastTouch = this.now();
    proc.once("exit", () => {
      // Closed from its own title bar, crashed, or killed by close(): either way it is gone.
      if (this.proc === proc) {
        this.proc = null;
        this.log("viewer: closed");
        this.unpark();
      } else if (this.parked?.proc === proc) {
        this.parked = null;
        this.log("viewer: the music behind the page closed");
      }
    });
    // The host only: the log has no need of the path.
    this.log(`viewer: opened ${this.host}`);
    return { ok: true };
  }

  /** Closes every viewer window: the one shown and any music behind it (the screen going off). */
  close(why: string): void {
    const parked = this.parked;
    this.parked = null;
    if (parked) this.end(parked.proc, `${why}, the music behind the page`);
    this.closeShown(why);
  }

  /**
   * Closes the window shown (Close tapped, nobody touched it): a music app kept behind a link's page goes on playing
   * behind the wall, as it was before the page opened.
   */
  closeShown(why: string): void {
    const had = this.proc !== null;
    this.dropShown(why);
    if (had) this.unpark();
  }

  /**
   * The music app shown or behind the wall steps aside for a link's page: behind the wall (if it was not already)
   * and still playing. If it will not go behind the wall it closes, so it never covers the page.
   */
  private park(): void {
    const proc = this.proc!;
    const url = this.url!;
    const wasHidden = this.hidden;
    this.parked = { proc, url, host: this.host ?? "", app: this.app, lastSound: this.lastSound || this.now() };
    this.proc = null;
    this.reset();
    this.log("viewer: music stays on behind the page");
    if (wasHidden || !this.opts.music) return;
    void this.opts.music.hide(url).catch(() => false).then((ok) => {
      if (!ok && this.parked?.proc === proc) {
        this.parked = null;
        this.end(proc, "it would not go behind the page");
      }
    });
  }

  /** The music kept behind a page is the viewer again, behind the wall, once the page has gone. */
  private unpark(): void {
    const p = this.parked;
    if (!p || this.proc) return;
    this.parked = null;
    this.proc = p.proc;
    this.url = p.url;
    this.host = p.host;
    this.app = p.app;
    this.musicApp = true;
    this.page = false;
    this.heldSince = 0;
    this.hidden = true;
    this.lastSound = p.lastSound;
    this.log("viewer: back to the music behind the wall");
  }

  private reset(): void {
    this.hidden = false;
    this.app = null;
    this.musicApp = false;
    this.page = false;
    this.heldSince = 0;
    this.url = null;
    if (this.quietTimer) { clearTimeout(this.quietTimer); this.quietTimer = null; }
  }

  /** Closes the window shown, leaving any music behind it where it is. */
  private dropShown(why: string): void {
    const proc = this.proc;
    if (!proc) return;
    this.proc = null;
    this.reset();
    this.end(proc, why);
  }

  /** Ends a viewer browser: politely, then for good after 3 s. */
  private end(proc: ViewerProcess | null, why: string): void {
    if (!proc) return;
    if (this.proc === proc) { this.proc = null; this.reset(); }
    this.endProc(proc, why);
  }

  private endProc(proc: ViewerProcess, why: string): void {
    this.log(`viewer: closing (${why})`);
    if (proc.pid === undefined) return;
    const pid = proc.pid;
    try {
      this.killFn(pid, "SIGTERM");
    } catch {
      return;
    }
    // A browser that ignores the polite ask is ended.
    const t = setTimeout(() => {
      try {
        this.killFn(pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }, 3000);
    t.unref?.();
  }

  /** Any touch on the screen, in either window. Behind the wall, only silence closes the window (tick). */
  touched(): void {
    this.lastTouch = this.now();
  }

  /**
   * Brings an app playing behind the wall back over it (its tile on Apps, David 2026-12-07). False when there is
   * nothing behind the wall, or the window would not come back (then it is closed, so the wall is never left
   * with a window it cannot reach).
   */
  async unhide(): Promise<boolean> {
    const proc = this.proc;
    if (!proc || !this.hidden || !this.url || !this.opts.music) return false;
    const ok = await this.opts.music.show(this.url).catch(() => false);
    if (this.proc !== proc) return false;
    if (!ok) {
      this.closeShown("it would not come back");
      return false;
    }
    this.hidden = false;
    this.heldSince = 0;
    this.lastTouch = this.now();
    this.log("viewer: back over the wall");
    return true;
  }

  /**
   * Back to wall (David, 2026-12-07): a music app drops behind the wall at once, playing or paused; behind the wall
   * it closes after `quietMs` of silence as usual. False for anything else, which stays as it is.
   */
  async backToWall(): Promise<boolean> {
    const proc = this.proc;
    if (!proc || this.hidden || !this.musicApp || !this.opts.music) return false;
    await this.hideNow(proc, "Back to wall tapped");
    return this.proc === proc && this.hidden;
  }

  /**
   * The door chime (David, 2026-12-07; 2026-12-08 only for the chime itself): a music app's sound dips while the
   * chime sounds and comes back up to full. Anything else is left alone. Turned down, it comes back up by itself after `duckMs` at the latest, so a
   * wall that reloads mid-ring never leaves the music quiet for good.
   */
  async duck(on: boolean): Promise<boolean> {
    const proc = this.musicProc();
    const quiet = this.opts.music?.quiet;
    if (this.quietTimer) { clearTimeout(this.quietTimer); this.quietTimer = null; }
    if (!proc || proc.pid === undefined || !quiet) return false;
    const pid = proc.pid;
    const ok = await quiet.call(this.opts.music, pid, on).catch(() => false);
    if (on && ok && this.musicProc() === proc) {
      const t = setTimeout(() => {
        this.quietTimer = null;
        if (this.musicProc() === proc) void quiet.call(this.opts.music, pid, false).catch(() => false);
      }, this.opts.duckMs ?? 30_000);
      t.unref?.();
      this.quietTimer = t;
    }
    if (ok) this.log(on ? "viewer: music turned down for the door" : "viewer: music back up");
    return ok;
  }

  /** The browser's pid while a music app is open, for the volume control in scope "music"; else null. */
  musicPid(): number | null {
    return this.musicProc()?.pid ?? null;
  }

  /** The music app's browser: the window shown or behind the wall, or kept behind a link's page; else null. */
  private musicProc(): ViewerProcess | null {
    if (this.proc && this.musicApp) return this.proc;
    return this.parked?.proc ?? null;
  }

  /** Whether the music app is making sound now (the Playing sheet's Pause or Play). False for anything else. */
  async soundNow(): Promise<boolean> {
    const proc = this.musicProc();
    if (!proc) return false;
    // Chromium keeps its audio stream open for a while after a pause, so for a short time after the sheet's own
    // Pause or Play the answer is what was asked for, not the stream list (seen at the wall, 2026-12-20).
    const asked = this.asked;
    if (asked && asked.proc === proc && this.now() - asked.at < ASKED_TRUST_MS) return asked.on;
    return this.isPlaying(proc);
  }

  /**
   * Pause or Play from the Playing sheet (David, 2026-12-20). A music app only. Resolves the state asked for once
   * the player has taken the command (MPRIS answers only when the call went through); null when nothing was sent
   * (no music app, no way to send it). Not the stream list: a paused Chromium keeps its stream open for seconds,
   * so a read-back said "still playing" and the sheet kept showing Pause.
   */
  async play(on: boolean): Promise<boolean | null> {
    const proc = this.musicProc();
    const pause = this.opts.music?.pause;
    if (!proc || proc.pid === undefined || !pause) return null;
    const sent = await pause.call(this.opts.music, proc.pid, on).catch(() => false);
    if (!sent || this.musicProc() !== proc) return null;
    this.log(on ? "viewer: music played" : "viewer: music paused");
    // Touched: paused behind the wall, it still closes after the quiet time, counted from now.
    if (this.proc === proc) this.lastSound = this.now();
    else if (this.parked?.proc === proc) this.parked.lastSound = this.now();
    this.asked = { proc, on, at: this.now() };
    return on;
  }

  /**
   * The wall is going elsewhere (the slideshow, a ring at the door, a timer): an app that is playing drops behind
   * the wall and goes on playing; anything else closes, as before. For a timer's alarm (`forTimer`, David
   * 2026-12-08) a link's page (a recipe) is held behind the wall instead, for the wall to bring back after Stop;
   * held, it closes after `holdMs` if the wall never does. A video still closes.
   */
  async away(why: string, forTimer = false): Promise<void> {
    const proc = this.proc;
    if (!proc) return;
    if (this.hidden) return;
    if (await this.isPlaying(proc)) {
      if (this.proc === proc && !this.hidden) await this.hideNow(proc, why);
      return;
    }
    if (this.proc !== proc) return;
    if (forTimer && this.page && this.opts.music) {
      await this.hideNow(proc, `${why}, held for the timer`);
      if (this.proc === proc && this.hidden) this.heldSince = this.now();
      return;
    }
    this.closeShown(why);
  }

  /**
   * Called every few seconds. Shown: an app still playing with nobody touching for `hideMs` drops behind the wall;
   * a window nobody has touched for `idleMs` closes once it is silent. Behind the wall: it closes after `quietMs`
   * of silence (paused, or the music ended).
   */
  async tick(): Promise<void> {
    const parked = this.parked;
    if (parked) {
      // The music behind a page closes after the same silence as any music behind the wall.
      await this.isPlaying(parked.proc);
      if (this.parked === parked && this.now() - parked.lastSound >= (this.opts.quietMs ?? 10 * 60_000)) {
        this.parked = null;
        this.end(parked.proc, "silent behind the page");
      }
    }
    const proc = this.proc;
    if (!proc) return;
    const now = this.now();
    const idle = now - this.lastTouch;
    if (this.hidden && this.heldSince > 0) {
      // Held for a timer: no sound is expected, so only the hold's limit closes it.
      if (now - this.heldSince >= (this.opts.holdMs ?? 20 * 60_000)) this.closeShown("held too long behind the wall");
      return;
    }
    if (this.hidden) {
      await this.isPlaying(proc);
      if (this.proc === proc && this.hidden && this.now() - this.lastSound >= (this.opts.quietMs ?? 10 * 60_000)) this.closeShown("silent behind the wall");
      return;
    }
    const hideMs = this.opts.hideMs ?? 5 * 60_000;
    // Only a music app is ever heard (isPlaying), so a link, a pick or a video app closes as before.
    if (idle >= Math.min(hideMs, this.opts.idleMs)) {
      if (await this.isPlaying(proc)) {
        if (this.proc === proc && !this.hidden) await this.hideNow(proc, "nobody touched it, still playing");
        return;
      }
    }
    if (this.proc === proc && !this.hidden && this.now() - this.lastTouch >= this.opts.idleMs) this.closeShown("nobody touched it");
  }

  /** Asks the desktop whether the viewer is making sound; remembers when it last was. Never throws. */
  private async isPlaying(proc: ViewerProcess): Promise<boolean> {
    const music = this.opts.music;
    // Only a music app is ever heard: a film on Plex or Prime closes at the idle time, never plays on unseen.
    if (!music || proc !== this.musicProc() || proc.pid === undefined || this.probing) return false;
    this.probing = true;
    try {
      const on = await music.playing(proc.pid).catch(() => false);
      if (on && this.proc === proc) this.lastSound = this.now();
      else if (on && this.parked?.proc === proc) this.parked.lastSound = this.now();
      return on;
    } finally {
      this.probing = false;
    }
  }

  private async hideNow(proc: ViewerProcess, why: string): Promise<void> {
    const ok = this.url ? await this.opts.music!.hide(this.url).catch(() => false) : false;
    if (this.proc !== proc) return;
    if (!ok) {
      // A window that would not drop behind the wall keeps the old rule: it closes, never covers the wall for good.
      this.closeShown(`${why}; it would not go behind the wall`);
      return;
    }
    this.hidden = true;
    this.lastSound = this.now();
    this.log(`viewer: behind the wall (${why})`);
  }
}
