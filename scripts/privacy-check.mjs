#!/usr/bin/env node
// Household-details check for anything about to be pushed to the public repo.
//
// Every commit pushed to dwooods/mantel is public the moment it lands, so this
// runs before the push (from .githooks/pre-push), not after. It looks at the
// added lines, the added file names and the commit messages in a range, and
// fails if any of them contains a term from the household list.
//
// Two kinds of list, never committed (both match *.local.* in .gitignore):
//   plain:  one term per line (privacy-terms.local.txt on the Mac)
//   hashed: made from the plain list with --make-hashes, so a session that
//           only needs to check never reads the terms themselves
//
// Matching is on whole words: text and terms are lower-cased and split on
// anything that is not a letter or digit, so "Main St." matches "main st" and
// an email matches its parts. It does not see inside a longer word
// ("smithfamily"), in images or other binary files, or text typed on GitHub.
//
// It never prints a term or the matching line: only where the hit is.
//
// Usage:
//   node scripts/privacy-check.mjs --range A..B [--terms FILE | --hashes FILE]
//   node scripts/privacy-check.mjs --make-hashes privacy-terms.local.txt > out
// Exit 0 = clean, 1 = a term was found, 2 = could not run (fail closed).

import { createHmac, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const HEADER = "# mantel-privacy-hashes v1";

/** Lower-case words: letters and digits only, everything else splits. */
export function words(text) {
  return text.toLowerCase().normalize("NFKC").split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/** The terms file as lists of words; blank lines and # comments are skipped. */
export function parseTerms(text) {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"))
    .map(words)
    .filter((w) => w.length > 0);
}

function hmac(salt, phrase) {
  return createHmac("sha256", salt).update(phrase).digest("hex");
}

/** A matcher from a plain list: { maxWords, has(phrase) }. */
export function plainMatcher(termsText) {
  const set = new Set(parseTerms(termsText).map((w) => w.join(" ")));
  const maxWords = Math.max(0, ...[...set].map((p) => p.split(" ").length));
  return { maxWords, has: (p) => set.has(p) };
}

/** The hashed list for a plain list. The salt is random per file. */
export function makeHashes(termsText, salt = randomBytes(16).toString("hex")) {
  const phrases = [...new Set(parseTerms(termsText).map((w) => w.join(" ")))];
  const maxWords = Math.max(0, ...phrases.map((p) => p.split(" ").length));
  const lines = phrases.map((p) => hmac(salt, p)).sort();
  return [HEADER, `salt ${salt}`, `maxwords ${maxWords}`, ...lines, ""].join("\n");
}

/** A matcher from a hashed list. Throws if the file is not one. */
export function hashedMatcher(hashText) {
  const lines = hashText.split(/\r?\n/).filter(Boolean);
  if (lines[0] !== HEADER) throw new Error("not a mantel privacy hash file");
  const salt = /^salt ([0-9a-f]+)$/.exec(lines[1] ?? "")?.[1];
  const maxWords = Number(/^maxwords (\d+)$/.exec(lines[2] ?? "")?.[1]);
  if (!salt || !Number.isInteger(maxWords)) throw new Error("hash file header is damaged");
  const set = new Set(lines.slice(3));
  return { maxWords, has: (p) => set.has(hmac(salt, p)) };
}

/** True if any run of up to maxWords consecutive words is a term. */
export function containsTerm(text, matcher) {
  const w = words(text);
  for (let i = 0; i < w.length; i++) {
    let phrase = "";
    for (let n = 0; n < matcher.maxWords && i + n < w.length; n++) {
      phrase = n === 0 ? w[i] : `${phrase} ${w[i + n]}`;
      if (matcher.has(phrase)) return true;
    }
  }
  return false;
}

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
}

/**
 * Everything a push in `range` (A..B) would make public, as places to report:
 * added lines (file:line), file names and commit messages, commit by commit.
 * Each commit is read on its own: a term added in one commit and removed in
 * the next is still public in the first one.
 */
export function pushedText(range, cwd) {
  const items = [];
  const out = git(
    ["log", "-p", "-U0", "--no-color", "--no-ext-diff", "--text", "--format=%x01%H%x00%B%x02", range],
    cwd,
  );
  for (const chunk of out.split("\x01").slice(1)) {
    const [head, diff = ""] = chunk.split("\x02");
    const [sha, body] = head.split("\x00");
    const short = sha.slice(0, 7);
    if (body) items.push({ where: `commit message ${short}`, text: body });
    let file = "";
    let line = 0;
    for (const l of diff.split("\n")) {
      if (l.startsWith("diff --git ")) {
        // Covers renames and binary files too, which have no +++ line.
        const names = l.slice(11);
        file = names.replace(/^.* b\//, "");
        items.push({ where: `file name ${file} (${short})`, text: names });
      } else if (l.startsWith("+++ ")) {
        if (l !== "+++ /dev/null") file = l.slice(4).replace(/^b\//, "");
      } else if (l.startsWith("@@")) {
        line = Number(/\+(\d+)/.exec(l)?.[1] ?? 0);
      } else if (l.startsWith("+")) {
        items.push({ where: `${file}:${line} (${short})`, text: l.slice(1) });
        line++;
      }
    }
  }
  return items;
}

export function findHits(items, matcher) {
  return items.filter((it) => containsTerm(it.text, matcher)).map((it) => it.where);
}

function main(argv) {
  const arg = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (arg("--make-hashes")) {
    process.stdout.write(makeHashes(readFileSync(arg("--make-hashes"), "utf8")));
    return 0;
  }
  const range = arg("--range");
  const termsFile = arg("--terms");
  const hashFile = arg("--hashes");
  if (!range || (!termsFile && !hashFile)) {
    console.error("privacy-check: need --range A..B and --terms FILE or --hashes FILE");
    return 2;
  }
  let matcher;
  try {
    matcher = termsFile
      ? plainMatcher(readFileSync(termsFile, "utf8"))
      : hashedMatcher(readFileSync(hashFile, "utf8"));
  } catch (e) {
    console.error(`privacy-check: cannot read the terms list (${e.message})`);
    return 2;
  }
  if (matcher.maxWords === 0) {
    console.error("privacy-check: the terms list is empty");
    return 2;
  }
  const hits = findHits(pushedText(range, process.cwd()), matcher);
  if (hits.length) {
    console.error("privacy-check: a household term is in what would be pushed:");
    for (const h of hits) console.error(`  ${h}`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
