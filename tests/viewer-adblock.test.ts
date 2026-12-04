import fs from "node:fs";
import { describe, expect, it } from "vitest";

// deploy/pi/viewer-adblock.sh installs the viewer's ad blocker on the Pi. What matters: one pinned release, checked
// against a fixed SHA-256 before it is unpacked, fetched over https from uBlock Origin's own releases, never "latest".
const script = fs.readFileSync(new URL("../deploy/pi/viewer-adblock.sh", import.meta.url), "utf8");
const unit = fs.readFileSync(new URL("../deploy/pi/mantel-screen.service", import.meta.url), "utf8");

describe("the viewer's ad blocker install", () => {
  it("pins one release and its SHA-256", () => {
    expect(script).toMatch(/^VERSION="\d{4}\.\d{3,4}\.\d{3,4}"$/m);
    expect(script).toMatch(/^SHA256="[0-9a-f]{64}"$/m);
    expect(script.toLowerCase()).not.toContain("latest/download");
    expect(script).not.toMatch(/releases\/latest/);
  });

  it("downloads only that release, over https, from uBlock Origin's releases", () => {
    const url = script.match(/^URL="(.*)"$/m)?.[1];
    expect(url).toBe("https://github.com/uBlockOrigin/uBOL-home/releases/download/${VERSION}/uBOLite_${VERSION}.chromium.zip");
    expect(script).toMatch(/curl -fsSL --proto '=https'/);
  });

  it("checks the hash before it unpacks anything, and stops on a mismatch", () => {
    expect(script).toMatch(/^set -euo pipefail$/m);
    const check = script.indexOf("sha256sum --check");
    const unpack = script.indexOf("-m zipfile -e");
    expect(check).toBeGreaterThan(0);
    expect(unpack).toBeGreaterThan(check);
    expect(script.slice(0, check)).toContain('echo "$SHA256  $tmp/ubol.zip"');
  });

  it("replaces the installed folder only after the new one is complete", () => {
    const unpack = script.indexOf("-m zipfile -e");
    expect(script.indexOf('mv "$DEST.new" "$DEST"')).toBeGreaterThan(unpack);
    expect(script.indexOf('echo "$VERSION" > "$tmp/new/.mantel-version"')).toBeGreaterThan(unpack);
  });

  it("is off in the screen service until the household turns it on", () => {
    expect(unit).toMatch(/^#Environment=MANTEL_VIEWER_ADBLOCK=%h\/\.config\/mantel-viewer-adblock$/m);
    expect(unit).not.toMatch(/^Environment=MANTEL_VIEWER_ADBLOCK/m);
  });
});
