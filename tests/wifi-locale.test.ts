import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseActiveSsid, runNmcli as runActiveNmcli } from "../src/wifi-name.js";
import { parseNetworks, runNmcli } from "../src/wifi.js";

// A placeholder hotspot name with the curly apostrophe an iPhone puts in its name.
const HOTSPOT = "Example’s Phone";

/**
 * A stand-in nmcli on PATH that behaves like the real one: in an ASCII locale it prints every non-ASCII
 * character of a network name as "?" (glib converts its output to the locale's character set).
 */
const FAKE = `#!/bin/sh
case "\${LC_ALL:-\${LANG:-C}}" in
  *UTF-8*|*utf8*) name='${HOTSPOT}' ;;
  *) name='Example?s Phone' ;;
esac
case "$*" in
  *ACTIVE,SSID*) printf 'yes:%s\\n' "$name" ;;
  *) printf ' :%s:70:WPA2\\n' "$name" ;;
esac
`;

describe("nmcli locale", () => {
  let dir = "";
  let oldPath: string | undefined;
  let oldLc: string | undefined;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "nmcli-"));
    await writeFile(path.join(dir, "nmcli"), FAKE, "utf8");
    await chmod(path.join(dir, "nmcli"), 0o755);
    oldPath = process.env.PATH;
    oldLc = process.env.LC_ALL;
    process.env.PATH = `${dir}${path.delimiter}${oldPath ?? ""}`;
    process.env.LC_ALL = "C"; // the screen service's environment has no UTF-8 locale
  });
  afterEach(async () => {
    process.env.PATH = oldPath;
    if (oldLc === undefined) delete process.env.LC_ALL;
    else process.env.LC_ALL = oldLc;
    await rm(dir, { recursive: true, force: true });
  });

  it("keeps a non-ASCII network name intact from the scan", async () => {
    const r = await runNmcli(["-t", "-f", "IN-USE,SSID,SIGNAL,SECURITY", "device", "wifi", "list"]);
    expect(r.code).toBe(0);
    expect(parseNetworks(r.stdout).map((n) => n.ssid)).toEqual([HOTSPOT]);
  });

  it("keeps a non-ASCII network name intact on the photo sheet", async () => {
    expect(parseActiveSsid(await runActiveNmcli())).toBe(HOTSPOT);
  });
});
