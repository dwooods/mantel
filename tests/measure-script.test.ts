/**
 * Measuring the wall (2026-11-20): the Mac's script and the kiosk's port rule. The script checks its
 * arguments before it touches the Pi; the kiosk opens Chromium's debugging port only while the flag
 * file exists, and never on another address.
 */
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function run(args: string[], env: Record<string, string> = {}) {
  try {
    const out = execFileSync("bash", ["scripts/measure-pi.sh", ...args], { env: { ...process.env, PATH: "/usr/bin:/bin", MANTEL_PI_HOST: "pi-test.invalid", ...env }, encoding: "utf8", stdio: "pipe" });
    return { code: 0, out };
  } catch (e: any) {
    return { code: e.status as number, out: String(e.stdout) + String(e.stderr) };
  }
}

describe("scripts/measure-pi.sh", () => {
  it("refuses a host that is not a host name, before anything runs", () => {
    expect(run(["status"], { MANTEL_PI_HOST: "pi;rm -rf ~" }).code).toBe(64);
    expect(run(["status"], { MANTEL_PI_HOST: "-oProxyCommand=x" }).code).toBe(64);
  });
  it("checks the number of runs and hours before reaching the Pi", () => {
    for (const a of [["drive", "abc"], ["drive", "0"], ["drive", "21"], ["drive", "3;reboot"], ["memory", "73"], ["memory", "x"]]) {
      const r = run(a);
      expect([a.join(" "), r.code]).toEqual([a.join(" "), 64]);
      expect(r.out).not.toMatch(/ssh|Could not resolve/i);
    }
  });
  it("an unknown step prints the steps and does nothing", () => {
    const r = run(["reboot-everything"]);
    expect(r.code).toBe(64);
    expect(r.out).toContain("drive [N]");
  });
  it("results stay out of git", () => {
    expect(readFileSync(".gitignore", "utf8")).toMatch(/^measure-results\/$/m);
  });
});

describe("drive runs the driver on the Mac through an ssh tunnel (the Pi's Node has no WebSocket)", () => {
  const script = readFileSync("scripts/measure-pi.sh", "utf8");
  it("the tunnel listens only on the Mac's own address and reaches only the Pi's own port", () => {
    expect(script).toMatch(/ssh -N -L 127\.0\.0\.1:19222:127\.0\.0\.1:9222 /);
    expect(script).not.toMatch(/-L (0\.0\.0\.0:|\*:)?19222:/);
  });
  it("the driver runs from this repo's build against that port, and drive is removed on the way out", () => {
    expect(script).toMatch(/node dist\/measure-drive\.js --runs "\$runs" --port 19222/);
    expect(script).toMatch(/trap [^\n]*sudo rm -f \$M\/drive/);
  });
});

describe("finding the memory sampler on the Pi", () => {
  const script = readFileSync("scripts/measure-pi.sh", "utf8");
  const PATTERN = "[" + "m]easure-memory";
  // The ssh command that looks for the sampler carries its name in its own command line, so a plain
  // pattern finds itself: "memory" then never started the sampler, and "off" would kill itself.
  it("every pgrep and pkill uses a pattern that cannot match its own command line", () => {
    const uses = script.match(/p(grep|kill) [^|;\n]*\[?m\]?easure-memory[^ ]*/g) ?? [];
    expect(uses.length).toBe(3);
    for (const u of uses) expect(u).toContain(`'${PATTERN}'`);
  });
  it("that pattern finds a running sampler and never the command that looks for it", async () => {
    // procps (the Pi, Linux) prints the command line with -a; BSD pgrep (the Mac) prints only the pid with -a and needs -l.
    const flags = process.platform === "darwin" ? "-fl" : "-af";
    const list = () => execFileSync("bash", ["-c", `sleep 0.2; pgrep ${flags} '${PATTERN}'; true`], { encoding: "utf8" });
    expect(list()).not.toContain(PATTERN);
    const fake = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)", "measure-memory.js"]);
    try {
      const out = list();
      expect(out).toContain(`${fake.pid} `);
      expect(out).not.toContain(PATTERN);
    } finally {
      fake.kill();
      await new Promise((r) => fake.once("exit", r));
    }
  });
});

describe("the memory step does not find itself on the Pi (2026-11-21)", () => {
  // After a run ended, `memory` answered "the sampler is already running": the remote shell's own command line is
  // the text this step sends, and that text named the sampler's file, so pgrep matched the shell it ran in.
  const script = readFileSync("scripts/measure-pi.sh", "utf8");
  const sent = (script.match(/ssh "\$host" "(set -e\n\s+mkdir -p ~\/mantel-measure\n[\s\S]*?tail -n 1 ~\/mantel-measure\/memory\.csv)"/) ?? [])[1];
  const remote = (sent ?? "").replace(/\\"/g, '"').replace(/\$hours/g, "14"); // what the Pi's shell is handed once the Mac's shell is done
  it("finds the command this step sends", () => {
    expect(sent).toContain("pgrep -f");
  });
  it("a shell holding that exact text is not found by the step's own pgrep pattern", async () => {
    const shell = spawn(process.execPath, ["-e", "setTimeout(() => {}, 10000)", remote]);
    try {
      const out = execFileSync("bash", ["-c", `sleep 0.3; pgrep -f '[m]easure-memory'; true`], { encoding: "utf8" });
      expect(out).not.toContain(`${shell.pid}`);
    } finally {
      shell.kill();
      await new Promise((r) => shell.once("exit", r));
    }
  });
  it("the sampler it starts is still named so the pattern finds it once running", () => {
    // The Pi's shell joins the pieces: the running process is named measure-memory.js, which the pattern finds.
    expect(remote).toContain('node /opt/mantel/dist/measure-"memory".js --hours 14');
  });
});

describe("the kiosk's debugging port", () => {
  const kiosk = readFileSync("deploy/pi/mantel-kiosk.sh", "utf8");
  it("is added only when the port flag file exists", () => {
    expect(kiosk).toMatch(/\[ -e \/var\/lib\/mantel-screensaver\/measure\/port \] && debug="--remote-debugging-port=9222"/);
    expect(kiosk.match(/--remote-debugging-port/g)).toHaveLength(1);
  });
  it("never binds another address or turns off the browser's own guards", () => {
    expect(kiosk).not.toMatch(/remote-debugging-address|0\.0\.0\.0|remote-allow-origins|--no-sandbox|disable-web-security/);
  });
});
