/**
 * Ring rings from ring.com's own browser alerts (David, 2026-12-07: "Build it"; design in the project's
 * ring-doorbell/design-2026-12-07-route-a.md).
 *
 * Why: Ring no longer delivers push alerts to ring-client-api's sign-up (tested 2026-12-06/07, with push-receiver
 * fixed), but it does deliver them to a real ring.com browser sign-up. So a Chromium profile on the Pi stays signed in
 * to ring.com with alerts on, and Chromium hands each alert to the desktop's notification service over D-Bus. This
 * file reads those calls (as `dbus-monitor` prints them) and picks out the rings. src/ring-alerts-cli.ts runs it.
 *
 * Rules kept here:
 * - Only a Notify call from Chromium whose title is exactly "Ding Alert" and whose text starts with ring.com's own
 *   address counts. Motion alerts, other sites and other apps are ignored.
 * - The text is untrusted: only the doorbell's name is taken from it, cut short; src/ring.ts cleans it again and the
 *   wall escapes it.
 */

/** One Notify call's first five arguments. */
export interface Notify {
  app: string;
  summary: string;
  body: string;
}

/** A top-level line from dbus-monitor: the start of a new message. Everything else continues the one before. */
const HEADER = /^(method call|method return|signal|error) time=/;
/** Longest Notify message held while reading; a longer one is dropped (a ring alert is well under 2 KB). */
const MAX_BLOCK = 16_384;

/**
 * Notify's arguments as dbus-monitor prints them: app name, replaces id, icon, summary, body, then the actions array.
 * A string may run over several lines and may hold quotes; each one ends where the next argument's line begins.
 */
const ARGS = /^\s*string "([\s\S]*?)"\n\s*uint32 \d+\n\s*string "[\s\S]*?"\n\s*string "([\s\S]*?)"\n\s*string "([\s\S]*?)"\n\s*array \[/;

/** Reads dbus-monitor's output line by line and calls `onNotify` once per whole Notify call. */
export class NotifyReader {
  private block: string[] | null = null;
  private size = 0;

  constructor(private readonly onNotify: (n: Notify) => void) {}

  line(raw: string): void {
    const line = raw.replace(/\r$/, "");
    if (HEADER.test(line)) {
      this.flush();
      if (line.startsWith("method call ") && /\binterface=org\.freedesktop\.Notifications;/.test(line) && /\bmember=Notify$/.test(line)) {
        this.block = [];
        this.size = 0;
      }
      return;
    }
    if (!this.block) return;
    this.size += line.length + 1;
    if (this.size > MAX_BLOCK) {
      this.block = null;
      return;
    }
    this.block.push(line);
  }

  /** The end of the output (dbus-monitor stopped): a call still being read is finished. */
  end(): void {
    this.flush();
  }

  private flush(): void {
    const b = this.block;
    this.block = null;
    if (!b) return;
    const m = ARGS.exec(b.join("\n") + "\n");
    if (m) this.onNotify({ app: m[1]!, summary: m[2]!, body: m[3]! });
  }
}

/** ring.com's own alerts start their text with its address (Chromium puts the site first). */
const RING_SITE = /^account\.ring\.com\n/;

/**
 * The doorbell's name when this Notify is a ring from ring.com, else null. The name comes from "... at your <name>";
 * when the wording differs, "Doorbell". At most 60 characters here; src/ring.ts cuts it to 40 and cleans it.
 */
export function ringFrom(n: Notify): string | null {
  if (n.app !== "Chromium" || n.summary !== "Ding Alert" || !RING_SITE.test(n.body)) return null;
  const m = /\bat your ([^\n]+?)\s*$/.exec(n.body);
  return m ? Array.from(m[1]!).slice(0, 60).join("") : "Doorbell";
}

/** How the listener calls dbus-monitor: only Notify calls on the desktop's own session bus. */
export const MONITOR_ARGS = ["--session", "interface=org.freedesktop.Notifications,member=Notify"];

/** The Chromium window that holds ring.com: its own profile, as an app window (labwc's rule minimises it). */
export const RING_SITE_URL = "https://account.ring.com/";
export function browserArgs(profile: string): string[] {
  return ["--user-data-dir=" + profile, "--app=" + RING_SITE_URL, "--no-first-run", "--noerrdialogs", "--disable-session-crashed-bubble"];
}
