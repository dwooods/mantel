/**
 * Sites added with Add site on a meal (David, 2026-12-24: "an indicator ... with an add button", on the kitchen screen
 * only). A link in a meal opens only if its site is on the Pi's allowlist (src/link-sites.ts). That file is root's;
 * the ones added on the kitchen screen are kept here, beside the settings, and count the same.
 *
 * The file holds host names and kinds only, never a link's path. A save that fails adds nothing.
 */
import { randomBytes } from "node:crypto";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { matchLink, parseLinkSites, siteToAdd, type LinkSite } from "./link-sites.js";

/** The most sites the kitchen screen can add. */
export const MAX_ADDED_SITES = 200;

export type AddSiteResult = { ok: true; host: string } | { ok: false; reason: "invalid" | "full" | "not_saved" };

export class AddedSites {
  private added: LinkSite[] = [];
  private queue: Promise<unknown> = Promise.resolve();

  /** `listed` is the Pi's own allowlist, which these are added to. */
  constructor(private readonly file: string, private readonly listed: readonly LinkSite[]) {}

  /** Never throws. No file yet: nothing added. */
  async load(log: (line: string) => void = () => undefined): Promise<void> {
    this.added = [];
    let text: string;
    try {
      text = await readFile(this.file, "utf8");
    } catch {
      return;
    }
    const { sites, problems } = parseLinkSites(text);
    for (const p of problems) log(p);
    this.added = sites.slice(0, MAX_ADDED_SITES);
    log(`links: ${this.added.length} more added from meals`);
  }

  /** Every site a link may open: the Pi's list, then the added ones. */
  all(): readonly LinkSite[] {
    return [...this.listed, ...this.added];
  }

  /** Adds a site by its host name. One at a time, so two taps never lose one another's site. */
  add(host: unknown): Promise<AddSiteResult> {
    const run = this.queue.then(() => this.addOne(host));
    this.queue = run;
    return run;
  }

  private async addOne(raw: unknown): Promise<AddSiteResult> {
    const site = siteToAdd(raw);
    if (!site) return { ok: false, reason: "invalid" };
    if (matchLink(`https://${site.host}/`, this.all())) return { ok: true, host: site.host };
    if (this.added.length >= MAX_ADDED_SITES) return { ok: false, reason: "full" };
    const next = [...this.added, site];
    const temp = path.join(path.dirname(this.file), `.link-sites-${randomBytes(6).toString("hex")}.tmp`);
    try {
      await writeFile(temp, JSON.stringify(next, null, 2) + "\n", { mode: 0o600 });
      await rename(temp, this.file);
    } catch {
      await unlink(temp).catch(() => undefined);
      return { ok: false, reason: "not_saved" };
    }
    this.added = next;
    return { ok: true, host: site.host };
  }
}

/** Beside the settings; none when settings aren't kept. */
export function addedSitesFileFor(settingsFile: string | null): string | null {
  return settingsFile ? path.join(path.dirname(settingsFile), "link-sites-added.json") : null;
}
