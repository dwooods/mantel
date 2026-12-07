import { execFile } from "node:child_process";
import { chmod, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * The Pi deploy script, run with ssh, scp and npm replaced by recorders. Nothing leaves this machine.
 * The property that matters: it copies this repo's build and nothing else, wherever it is started.
 */
const SCRIPT = path.resolve("scripts/deploy-pi.sh");
let dir: string;
let bin: string;
let log: string;

async function repo(name: string, files: Record<string, string>): Promise<string> {
  const root = path.join(dir, name);
  await mkdir(path.join(root, "scripts"), { recursive: true });
  await cp(SCRIPT, path.join(root, "scripts/deploy-pi.sh"));
  for (const [file, body] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), body);
  }
  return root;
}
const MANTEL = {
  "package.json": '{\n  "name": "mantel"\n}\n',
  "dist/server.js": "// MediaLibrary\n",
  "dist/photo-sync-cli.js": "",
  "dist/week.js": "",
  "dist/smoke.js": "",
  "public/index.html": "",
  "public/panel.mjs": "",
  "ring/package.json": "{}\n",
  "ring/package-lock.json": "{}\n",
};

function run(root: string, cwd: string, env: Record<string, string> = {}) {
  return new Promise<{ code: number; out: string }>((resolve) => {
    execFile("bash", [path.join(root, "scripts/deploy-pi.sh")], { cwd, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CALLS: log, ...env } }, (error, stdout, stderr) =>
      resolve({ code: error ? ((error as { code?: number }).code ?? 1) : 0, out: stdout + stderr }),
    );
  });
}
const calls = async () => (await readFile(log, "utf8").catch(() => "")).split("\n").filter(Boolean);

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "mantel-deploy-"));
  bin = path.join(dir, "bin");
  log = path.join(dir, "calls.log");
  await mkdir(bin);
  for (const tool of ["ssh", "scp", "npm"]) {
    await writeFile(path.join(bin, tool), `#!/usr/bin/env bash\necho "${tool} cwd=$PWD args=$*" >> "$CALLS"\n`);
    await chmod(path.join(bin, tool), 0o755);
  }
});
afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

describe("npm run deploy:pi", () => {
  it("copies this repo's build even when started from another project's folder", async () => {
    const mantel = await repo("mantel", MANTEL);
    const other = await repo("other", { "package.json": '{\n  "name": "other"\n}\n', "dist/server.js": "", "public/index.xml": "" });
    const r = await run(mantel, other);
    expect(r.code, r.out).toBe(0);
    const scp = (await calls()).filter((c) => c.startsWith("scp"));
    expect(scp).toHaveLength(2);
    expect(scp[0]).toContain(`cwd=${mantel} `);
    expect(scp[0]).toContain("dist public pi:/tmp/mantel-new/");
    // The doorbell's lockfile, and nothing else from ring/ (never a node_modules folder).
    expect(scp[1]).toContain("ring/package.json ring/package-lock.json pi:/tmp/mantel-new/ring/");
  });

  it.each([
    ["another project", { "package.json": '{\n  "name": "other"\n}\n', "dist/server.js": "// MediaLibrary\n", "dist/photo-sync-cli.js": "", "dist/week.js": "", "public/index.html": "", "public/panel.mjs": "" }],
    ["a build with a file missing", { ...MANTEL, "public/panel.mjs": undefined }],
    ["a server.js that is not Mantel's", { ...MANTEL, "dist/server.js": "// some other server\n" }],
  ])("copies nothing and touches no Pi for %s", async (_name, files) => {
    const kept = Object.fromEntries(Object.entries(files).filter(([, v]) => v !== undefined)) as Record<string, string>;
    const root = await repo("r", kept);
    const r = await run(root, root);
    expect(r.code).not.toBe(0);
    expect((await calls()).filter((c) => c.startsWith("ssh") || c.startsWith("scp"))).toEqual([]);
  });

  it("replaces the Pi's folders whole, only after the new ones arrived, and reports the service", async () => {
    const mantel = await repo("mantel", MANTEL);
    await run(mantel, mantel);
    // The last ssh call spans several lines, so read the log whole.
    const all = await readFile(log, "utf8");
    const swap = all.slice(all.lastIndexOf("ssh cwd="));
    expect(swap).toContain("set -e");
    expect(swap.indexOf("test -f /tmp/mantel-new/dist/photo-sync-cli.js")).toBeLessThan(swap.indexOf("sudo rm -rf /opt/mantel/dist /opt/mantel/public"));
    expect(swap).toContain("sudo cp -r /tmp/mantel-new/dist /tmp/mantel-new/public /opt/mantel/");
    expect(swap).toContain("is-active mantel-screensaver.service");
    // The read-only smoke check runs last, after the restart, so a failure fails the deploy (set -e).
    expect(swap.indexOf("node /opt/mantel/dist/smoke.js")).toBeGreaterThan(swap.indexOf("systemctl restart mantel-screensaver.service"));
    expect(swap.trimEnd().endsWith("node /opt/mantel/dist/smoke.js")).toBe(true);
    // The doorbell's dependency is installed only where it is set up, from the lockfile, with no install scripts.
    expect(swap).toContain("if [ -d /opt/mantel/ring ]; then");
    expect(swap).toContain("sudo npm ci --prefix /opt/mantel/ring --omit=dev --ignore-scripts");
    expect(swap.indexOf("sudo npm ci")).toBeLessThan(swap.indexOf("rm -rf /tmp/mantel-new\n"));
    // Nothing outside the two folders is ever removed.
    expect(swap).not.toMatch(/rm -rf \/opt\/mantel(\s|$|')/);
  });

  it("refuses a host that could be read as an option or a command", async () => {
    const mantel = await repo("mantel", MANTEL);
    for (const host of ["-oProxyCommand=x", "pi; rm -rf /", "a b"]) {
      const r = await run(mantel, mantel, { MANTEL_PI_HOST: host });
      expect(r.code).toBe(64);
    }
    expect((await calls()).filter((c) => c.startsWith("ssh") || c.startsWith("scp"))).toEqual([]);
  });
});
