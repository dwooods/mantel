/**
 * wrangler.example.jsonc is what a person copies to wrangler.local.jsonc, and Wrangler does not
 * merge config files. If it drifted from wrangler.jsonc, a deploy would silently miss a Durable
 * Object binding or migration. It must also stay free of anything real.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { requireAccess } from "../worker/access";
import type { Env } from "../worker/env";

function load(path: string): Record<string, unknown> {
  // These files only use whole-line comments.
  const text = readFileSync(path, "utf8").replace(/^\s*\/\/.*$/gm, "");
  return JSON.parse(text) as Record<string, unknown>;
}

const base = load("wrangler.jsonc");
const example = load("wrangler.example.jsonc");
const { vars, ...exampleRest } = example as { vars: Record<string, string> } & Record<string, unknown>;

describe("wrangler.example.jsonc", () => {
  it("matches wrangler.jsonc in everything except vars", () => {
    expect(exampleRest).toEqual(base);
  });

  it("is the only place vars appear, and wrangler.jsonc has none", () => {
    expect(base.vars).toBeUndefined();
  });

  it("lists exactly the settings the Worker reads, with placeholders only", () => {
    expect(Object.keys(vars).sort()).toEqual(
      ["ACCESS_AUD", "ACCESS_TEAM_DOMAIN", "DISPLAY_CLIENT_ID", "GOOGLE_CALENDAR_ID", "LOG_WRITE_RESULTS", "PHOTOS_UPLOAD_URL", "SKYLIGHT_FRAME_ID", "SKYLIGHT_TIMEZONE", "SKYLIGHT_WRITE_CALENDAR", "TEXTS_FORWARDER", "TEXTS_MAILBOX", "TEXTS_SENDERS", "WRITE_BACKEND"].sort(),
    );
    expect(vars.SKYLIGHT_FRAME_ID).toBe("your_frame_id");
    expect(vars.ACCESS_TEAM_DOMAIN).toBe("your_team.cloudflareaccess.com");
    expect(vars.ACCESS_AUD).toBe("your_access_audience_tag");
    expect(vars.GOOGLE_CALENDAR_ID).toBe("your_calendar_id");
    // Not shaped like a Client ID, so the template lets no service token write.
    expect(vars.DISPLAY_CLIENT_ID).toBe("your_display_client_id");
    // The template keeps writes on Google, and its Skylight calendar is not a number, so flipping the backend alone writes nothing.
    expect(vars.WRITE_BACKEND).toBe("google");
    expect(vars.SKYLIGHT_WRITE_CALENDAR).toBe("your_skylight_calendar_id");
    // The write trace is off in the template.
    expect(vars.LOG_WRITE_RESULTS).toBe("off");
    // Texts to the wall: example.com, a placeholder Gmail and a 555 number only.
    expect(vars.TEXTS_MAILBOX).toBe("wall@example.com");
    expect(vars.TEXTS_FORWARDER).toBe("your.name@gmail.com");
    expect(vars.TEXTS_SENDERS).toBe("+15550100=Name");
    // The Photos tile's address: the README's placeholder Pi address, never the household's.
    expect(vars.PHOTOS_UPLOAD_URL).toBe("http://192.168.1.50:8789/");
  });

  it("never carries the service account key as a var", () => {
    expect(JSON.stringify(example)).not.toMatch(/SERVICE_ACCOUNT_KEY|PRIVATE KEY|private_key/);
  });

  it("leaves Access unconfigured until the placeholders are replaced, so nothing is served", async () => {
    // A placeholder that looked like a real team host would count as configured and make the
    // Worker fetch signing keys from whoever owns that host. It must fail closed instead.
    const result = await requireAccess(new Request("https://example.com/app/week"), vars as unknown as Env);
    expect(result).toEqual({ ok: false, status: 503, code: "access_not_configured" });
  });
});
