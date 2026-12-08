import { spawnSync, execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without type declarations
import { containsTerm, hashedMatcher, makeHashes, plainMatcher, words } from "../scripts/privacy-check.mjs";

// Runs the real pre-push hook and the real check script in throwaway git repos.
// Only gitleaks is faked (a script on PATH): what is under test here is the
// hook's own decisions, not gitleaks' rules.

const HOOK = path.resolve(".githooks/pre-push");
const CHECK = path.resolve("scripts/privacy-check.mjs");
const PRIVATE_ROOT = "c09a7aa21dff77667118b1bd569c8ab6434ac72c";
// Made-up household details, standing in for the real list.
const TERMS = "Maple Street\nSpringfield Elm\nzebracorn\n";

let base: string;
let work: string;
let bin: string;

function git(args: string[], cwd = work) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

function commit(file: string, content: string, message = "change") {
  return writeFile(path.join(work, file), content).then(() => {
    git(["add", "--", file]);
    git(["commit", "-q", "-m", message]);
  });
}

function push(branch = "main", env: Record<string, string> = {}) {
  const r = spawnSync("git", ["push", "-q", "origin", `${branch}:${branch}`], {
    cwd: work,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, ...env },
  });
  return { code: r.status, err: r.stderr };
}

async function fakeGitleaks(exitCode: number) {
  await writeFile(path.join(bin, "gitleaks"), `#!/bin/sh\nexit ${exitCode}\n`);
  await chmod(path.join(bin, "gitleaks"), 0o755);
}

beforeEach(async () => {
  base = await mkdtemp(path.join(tmpdir(), "pre-push-"));
  bin = path.join(base, "bin");
  work = path.join(base, "work");
  await mkdir(bin);
  await fakeGitleaks(0);
  git(["init", "-q", "--bare", "-b", "main", path.join(base, "remote.git")], base);
  git(["init", "-q", "-b", "main", work], base);
  git(["config", "user.name", "Test"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "commit.gpgsign", "false"]);
  git(["remote", "add", "origin", path.join(base, "remote.git")]);
  // The hook and script as they are in the repo, with the private root and the
  // project-files fallback pointed at things these tests control.
  // The hook lives outside the work tree so it stays put when a test switches
  // to a branch that does not have it.
  await mkdir(path.join(base, "hooks"));
  await mkdir(path.join(work, "scripts"));
  const hook = (await readFile(HOOK, "utf8")).replace(
    "/mnt/project-files/privacy/terms-hashes.txt",
    path.join(base, "no-such-hashes.txt"),
  );
  await writeFile(path.join(base, "hooks/pre-push"), hook);
  await chmod(path.join(base, "hooks/pre-push"), 0o755);
  await copyFile(CHECK, path.join(work, "scripts/privacy-check.mjs"));
  await writeFile(path.join(work, ".gitleaks.toml"), "");
  await writeFile(path.join(work, ".gitignore"), "*.local.*\n");
  await writeFile(path.join(work, "privacy-terms.local.txt"), TERMS);
  git(["add", "."]);
  git(["commit", "-q", "-m", "start"]);
  // The first push goes out before the hook is switched on.
  git(["push", "-q", "origin", "main"]);
  git(["config", "core.hooksPath", path.join(base, "hooks")]);
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

describe("privacy-check words and matching", () => {
  it("matches whole words across case and punctuation, never inside a word", () => {
    const m = plainMatcher(TERMS);
    expect(words("Maple-Street, 12")).toEqual(["maple", "street", "12"]);
    expect(containsTerm("we live on MAPLE   street.", m)).toBe(true);
    expect(containsTerm("maple_street", m)).toBe(true);
    expect(containsTerm("maplestreet", m)).toBe(false);
    expect(containsTerm("maple tree street", m)).toBe(false);
    expect(containsTerm("a zebracorn!", m)).toBe(true);
  });

  it("finds the same things from the hashed list, which does not hold the terms", () => {
    const hashed = makeHashes(TERMS, "00ff");
    for (const t of ["maple", "street", "springfield", "elm", "zebracorn"]) {
      expect(hashed.toLowerCase()).not.toContain(t);
    }
    const m = hashedMatcher(hashed);
    expect(m.maxWords).toBe(2);
    for (const s of ["on maple street", "springfield/elm", "zebracorn", "maple", "elm street"]) {
      expect(containsTerm(s, m)).toBe(containsTerm(s, plainMatcher(TERMS)));
    }
    expect(containsTerm("on maple street", m)).toBe(true);
  });
});

describe("pre-push hook", () => {
  it("lets a clean change through", async () => {
    await commit("a.txt", "the wall shows the week\n");
    expect(push().code).toBe(0);
  });

  it("blocks a household term in an added line without printing it", async () => {
    await commit("a.txt", "dinner at 12 Maple Street tonight\n");
    const r = push();
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("a.txt:1");
    expect(r.err.toLowerCase()).not.toContain("maple");
    expect(git(["ls-remote", "origin", "main"])).not.toContain(git(["rev-parse", "HEAD"]).trim());
  });

  it("blocks a term in a commit message or a file name", async () => {
    await commit("a.txt", "fine\n", "fix for the Springfield elm screen");
    expect(push().code).not.toBe(0);
    git(["reset", "-q", "--hard", "origin/main"]);
    await commit("zebracorn-notes.txt", "fine\n");
    const r = push();
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("file name");
  });

  it("sees renamed and binary file names", async () => {
    await commit("a.txt", "clean\n");
    expect(push().code).toBe(0);
    git(["mv", "a.txt", "maple-street.txt"]);
    git(["commit", "-q", "-m", "rename"]);
    expect(push().code).not.toBe(0);
    git(["reset", "-q", "--hard", "origin/main"]);
    await writeFile(path.join(work, "zebracorn.png"), Buffer.from([0, 1, 2, 0, 255]));
    git(["add", "zebracorn.png"]);
    git(["commit", "-q", "-m", "picture"]);
    expect(push().code).not.toBe(0);
  });

  it("checks every new commit, not only the last one", async () => {
    await commit("a.txt", "zebracorn\n");
    await commit("a.txt", "fixed\n");
    expect(push().code).not.toBe(0);
  });

  it("only checks what is new: a removed line or an already-public line passes", async () => {
    // Put a term on the remote without the hook, as if it predates the list.
    await commit("old.txt", "zebracorn\n");
    git(["-c", "core.hooksPath=/dev/null", "push", "-q", "origin", "main"]);
    await commit("old.txt", "gone\n");
    expect(push().code).toBe(0);
    git(["switch", "-q", "-c", "feat/new"]);
    await commit("b.txt", "clean\n");
    expect(push("feat/new").code).toBe(0);
  });

  it("checks a new branch against main", async () => {
    git(["switch", "-q", "-c", "feat/x"]);
    await commit("b.txt", "maple street\n");
    expect(push("feat/x").code).not.toBe(0);
  });

  it("works from the hashed list when there is no plain list", async () => {
    const hashes = path.join(base, "hashes.txt");
    await writeFile(hashes, makeHashes(TERMS));
    await rm(path.join(work, "privacy-terms.local.txt"));
    await commit("a.txt", "zebracorn\n");
    expect(push("main", { MANTEL_PRIVACY_HASHES: hashes }).code).not.toBe(0);
    git(["reset", "-q", "--hard", "origin/main"]);
    await commit("a.txt", "clean\n");
    expect(push("main", { MANTEL_PRIVACY_HASHES: hashes }).code).toBe(0);
  });

  it("fails closed without a terms list, with an empty list, or without gitleaks", async () => {
    await commit("a.txt", "clean\n");
    await rm(path.join(work, "privacy-terms.local.txt"));
    expect(push().code).not.toBe(0);
    await writeFile(path.join(work, "privacy-terms.local.txt"), "# nothing\n\n");
    expect(push().code).not.toBe(0);
    await writeFile(path.join(work, "privacy-terms.local.txt"), TERMS);
    await rm(path.join(bin, "gitleaks"));
    const r = spawnSync("git", ["push", "-q", "origin", "main"], {
      cwd: work,
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` },
    });
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain("gitleaks is not installed");
  });

  it("blocks when gitleaks reports a secret", async () => {
    await fakeGitleaks(1);
    await commit("a.txt", "clean\n");
    const r = push();
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("gitleaks found");
  });

  it("blocks any branch that carries the private repo's history", async () => {
    // Stand-in for the private repo: a separate history whose first commit is
    // treated as the private root.
    git(["switch", "-q", "--orphan", "old-private"]);
    await commit("p.txt", "private history\n");
    const root = git(["rev-parse", "HEAD"]).trim();
    const hookPath = path.join(base, "hooks/pre-push");
    await writeFile(hookPath, (await readFile(hookPath, "utf8")).replace(PRIVATE_ROOT, root));
    await commit("p.txt", "later work\n");
    const r = push("old-private");
    expect(r.code).not.toBe(0);
    expect(r.err).toContain("private repo's history");
  });
});
