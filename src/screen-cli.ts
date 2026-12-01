/**
 * The `mantel-screen` service: run in the desktop user's session (see deploy/pi/mantel-screen.service).
 *
 *   MANTEL_SCREEN_PORT      default 8788 (on 127.0.0.1 only)
 *   MANTEL_SCREEN_ORIGIN    default http://127.0.0.1:8787 (the wall page)
 *   MANTEL_SCREEN_INPUTS    default /dev/input/by-id (the touchscreen's event files)
 *   MANTEL_SCREEN_FAILSAFE_SECONDS  default 120
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createScreenServer, ScreenService, watchInputs, wlopmSwitch } from "./screen.js";

function int(value: string | undefined, fallback: number, min: number, max: number, name: string): number {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be a whole number between ${min} and ${max}`);
  return n;
}

async function main() {
  const port = int(process.env.MANTEL_SCREEN_PORT, 8788, 1024, 65535, "MANTEL_SCREEN_PORT");
  const origin = process.env.MANTEL_SCREEN_ORIGIN || "http://127.0.0.1:8787";
  const inputs = process.env.MANTEL_SCREEN_INPUTS || "/dev/input/by-id";
  const failSafeMs = int(process.env.MANTEL_SCREEN_FAILSAFE_SECONDS, 120, 30, 3600, "MANTEL_SCREEN_FAILSAFE_SECONDS") * 1000;
  const log = (line: string) => console.log(line);
  const service = new ScreenService({ screen: wlopmSwitch(), failSafeMs, log });
  await service.start();
  const watch = watchInputs({ dir: inputs, onInput: () => void service.touched(), log });
  await watch.scan();
  setInterval(() => void service.check(), 5_000);
  createScreenServer(service, { origin, port }).listen(port, "127.0.0.1", () => {
    console.log(`screen: listening on 127.0.0.1:${port}; the screen reads ${service.status().power}`);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
