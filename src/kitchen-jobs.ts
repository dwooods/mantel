/**
 * What only the kitchen's Mantel does with the Worker (David, 2027-01-01: "PI is the main system, PC is secondary").
 * The Worker keeps one of each and cannot tell two Mantels apart: they share one service token. A second one doing
 * these jobs stands in for the first:
 *
 * - its health report replaces the kitchen's, so the phone says all is well while the kitchen is down;
 * - its volume replaces the kitchen's, and it takes the phone's − and + as well;
 * - it can take a photo added on a phone and clear its mark, so the kitchen never fetches it.
 *
 * So a Mantel with `MANTEL_TEST_SYSTEM=on` does none of them. Everything else, changes to the calendar included, works
 * as usual there.
 */
import type { WorkerAccess } from "./config.js";
import { PhonePhotos } from "./phone-photos.js";
import type { PhotoAdder } from "./upload.js";
import { startHealthReports, type WallHealth } from "./wall-health.js";
import { WallVolumeLink } from "./wall-volume.js";

export interface KitchenJobsOptions {
  testSystem: boolean;
  /** The Worker, with the recorder's fetch. */
  worker: WorkerAccess & { fetchFn: typeof fetch };
  health: WallHealth;
  mediaDir: string;
  adder: PhotoAdder;
  onPhotos: () => void;
  level: () => number;
  setLevel: (level: number) => Promise<boolean>;
  log: (line: string) => void;
}

/** Starts the jobs and returns the volume link, for reporting a change made on the screen; a test system gets none. */
export function startKitchenJobs(o: KitchenJobsOptions): WallVolumeLink | undefined {
  if (o.testSystem) {
    o.log("test system: no health report, no phone volume, no phone photos");
    return undefined;
  }
  startHealthReports({ ...o.worker, health: o.health, cacheDir: o.mediaDir });
  // Photos added on a phone away from home, picked up from the Worker once a minute (src/phone-photos.ts).
  new PhonePhotos({ ...o.worker, dir: o.mediaDir, adder: o.adder, onAdded: o.onPhotos, log: o.log }).start();
  // The volume from a phone (David, 2026-12-20): asked every 10 seconds, applied as the wall setting.
  const volume = new WallVolumeLink({ ...o.worker, level: o.level, setLevel: o.setLevel, log: o.log });
  volume.start();
  return volume;
}
