/**
 * Measuring the wall: memory, sampled every second for a set number of hours (2026-11-20).
 *
 *   node /opt/mantel/dist/measure-memory.js --hours 24 --out ~/mantel-measure/memory.csv
 *
 * Run as the user the kiosk runs as: a process's smaps_rollup is readable only by its own user. Per
 * sample: Chromium's memory as the sum of Pss over its processes (Pss shares each shared page out, so
 * the sum is what the browser really costs), free memory (MemAvailable) and swap in use. Numbers only.
 */
import { appendFile, readFile, readdir, stat } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

export interface Sample { pssKb: number; procs: number; memAvailKb: number; swapUsedKb: number }

function field(text: string, name: string): number | null {
  const m = new RegExp(`^${name}:\\s+(\\d+) kB`, "m").exec(text);
  return m ? Number(m[1]) : null;
}

/** One reading of /proc (or a fake one, for tests). Never throws for a process it cannot read. */
export async function sampleOnce(procRoot = "/proc"): Promise<Sample> {
  let pssKb = 0;
  let procs = 0;
  for (const pid of await readdir(procRoot)) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const comm = (await readFile(path.join(procRoot, pid, "comm"), "utf8")).trim();
      if (!comm.startsWith("chrom")) continue;
      const pss = field(await readFile(path.join(procRoot, pid, "smaps_rollup"), "utf8"), "Pss");
      if (pss === null) continue;
      pssKb += pss;
      procs += 1;
    } catch {
      // Another user's process, or one that ended while we looked.
    }
  }
  const meminfo = await readFile(path.join(procRoot, "meminfo"), "utf8");
  const swapTotal = field(meminfo, "SwapTotal") ?? 0;
  const swapFree = field(meminfo, "SwapFree") ?? 0;
  return { pssKb, procs, memAvailKb: field(meminfo, "MemAvailable") ?? 0, swapUsedKb: Math.max(0, swapTotal - swapFree) };
}

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
}

async function main() {
  const hours = Number(arg("hours", "24"));
  const out = arg("out", path.join(process.env.HOME ?? ".", "mantel-measure", "memory.csv"));
  if (!Number.isFinite(hours) || hours <= 0 || hours > 72) throw new Error("--hours must be between 0 and 72");
  const exists = await stat(out).then(() => true, () => false);
  if (!exists) await appendFile(out, "t,pss_kb,procs,mem_avail_kb,swap_used_kb\n");
  const end = Date.now() + hours * 3_600_000;
  console.log(`measure-memory: sampling every second for ${hours} h into ${out}`);
  while (Date.now() < end) {
    const s = await sampleOnce();
    await appendFile(out, `${new Date().toISOString()},${s.pssKb},${s.procs},${s.memAvailKb},${s.swapUsedKb}\n`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.log("measure-memory: done");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
