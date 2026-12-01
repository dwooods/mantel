// Finds the real image tools the photo-job tests drive. ImageMagick 7 (Homebrew,
// the Pi) calls itself `magick`; ImageMagick 6 (Debian-family CI, older Linux)
// calls itself `convert`. Use whichever exists, so the real-decoder tests run on
// the Mac and on the Pi's own setup as well as in CI.
import { execFileSync } from "node:child_process";
import { imageMagickConverter } from "../../src/photo-sync.js";

function run(command: string, args: string[]): string | null {
  try {
    return execFileSync(command, args, { encoding: "utf8", stdio: "pipe" });
  } catch {
    return null;
  }
}

const hasMagick = run("magick", ["-version"]) !== null;
const hasConvert = run("convert", ["-version"]) !== null;

/** The ImageMagick binary to convert with, or null when neither is installed. */
export const convertBin: string | null = hasMagick ? "magick" : hasConvert ? "convert" : null;
export const haveConvert = convertBin !== null;

export const haveHeicDecoder = convertBin
  ? (run(convertBin, ["-list", "format"]) ?? "").split("\n").some((line) => /^\s*HEIC\b/.test(line))
  : false;

export const havePillowHeif = run("python3", ["-c", "import pillow_heif"]) !== null;

/** True on GitHub Actions and most CI. There a missing tool must fail, not skip. */
export const inCI = Boolean(process.env.CI);

/** Run ImageMagick (convert or magick) and throw on failure. */
export function imSync(args: string[]): void {
  if (!convertBin) throw new Error("ImageMagick is not installed");
  execFileSync(convertBin, args);
}

/** Run ImageMagick and return its output, or null on failure. */
export function imTool(args: string[]): string | null {
  return convertBin ? run(convertBin, args) : null;
}

/** `identify`, or `magick identify` where ImageMagick 7 has no separate one. */
export function identifyTool(args: string[]): string | null {
  if (convertBin === "magick") return run("magick", ["identify", ...args]);
  return run("identify", args);
}

/** The production converter, pointed at whichever binary this machine has. */
export function realConverter() {
  return imageMagickConverter(convertBin ?? undefined);
}
