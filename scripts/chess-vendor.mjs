#!/usr/bin/env node
// Chess's bundled libraries (the wall's 3D chess, David 2026-12-20). The wall serves only what is in public/, and
// the Pi gets no node_modules (scripts/deploy-pi.sh copies dist/ and public/), so the chess page's three libraries
// are kept as files in public/chess/vendor/. This script makes those files again from the npm registry, at the
// exact versions below, and refuses a download whose checksum is not the one pinned here.
//
//   node scripts/chess-vendor.mjs          writes the files
//   node scripts/chess-vendor.mjs --check  exits 1 if a file in public/chess/vendor differs from the registry's
//
// - three 0.187.0 (MIT): the 3D drawing; plus two of its add-ons (RoomEnvironment, BufferGeometryUtils).
// - chess.js 1.4.0 (BSD-2-Clause): the rules.
// - stockfish 19.0.2 (GPL-3.0): the engine, lite single-threaded WebAssembly build only. It runs as its own program
//   in a Web Worker and is not part of Mantel's MIT code; its licence and source link sit beside it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(repo, "public/chess/vendor");
const check = process.argv.includes("--check");

const PACKAGES = [
  {
    name: "three",
    version: "0.187.0",
    integrity: "sha512-Qiu7R+Cmh8CstZsY1uJOSWnVlfo7ZtNLV7mF8Jltk3LB3AtDu9cRZlcnRKkAk8Y4z6KKw35z7Y7Urd7jWY8etA==",
    files: {
      "build/three.module.js": "three.module.js",
      "build/three.core.js": "three.core.js",
      "examples/jsm/environments/RoomEnvironment.js": "RoomEnvironment.js",
      "examples/jsm/utils/BufferGeometryUtils.js": "BufferGeometryUtils.js",
      LICENSE: "LICENSE-three.txt",
    },
  },
  {
    name: "chess.js",
    version: "1.4.0",
    integrity: "sha512-BBJgrrtKQOzFLonR0l+k64A98NLemPwNsCskwb+29bRwobUa4iTm51E1kwGPbWXAcfdDa18nad6vpPPKPWarqw==",
    files: { "dist/esm/chess.js": "chess.js", LICENSE: "LICENSE-chess.js.txt" },
  },
  {
    name: "stockfish",
    version: "19.0.2",
    integrity: "sha512-07S8KS41u7LbhlI3cgdl//zeJtBk9/ul3Q2FId9gWXNRXCoNn3D+iURp8DxYDEZtXhrx8lk6MeZR/jg46/eKIA==",
    files: {
      "bin/stockfish-19-lite-single.js": "stockfish-19-lite-single.js",
      "bin/stockfish-19-lite-single.wasm": "stockfish-19-lite-single.wasm",
      "Copying.txt": "COPYING-stockfish.txt",
    },
  },
];

// The repo's pre-commit hook refuses personal webmail addresses, and chess.js's copyright line
// carries its author's. The notice itself (name and year) is kept; only the address in brackets
// is dropped from the copies here. The untouched files are in the npm package named above.
const WEBMAIL = / \([A-Za-z0-9._%+-]+@(?:gmail|googlemail|yahoo|icloud|me|outlook|hotmail|proton(?:mail)?)\.[a-z]{2,}\)/g;
function scrub(name, bytes) {
  if (!/\.(m?js|txt)$/.test(name)) return bytes;
  return Buffer.from(bytes.toString("utf8").replace(WEBMAIL, ""), "utf8");
}

let differ = 0;
const work = fs.mkdtempSync(path.join(os.tmpdir(), "chess-vendor-"));
try {
  for (const p of PACKAGES) {
    const url = `https://registry.npmjs.org/${p.name}/-/${p.name}-${p.version}.tgz`;
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${p.name}: download failed (${res.status})`);
    const bytes = Buffer.from(await res.arrayBuffer());
    const got = "sha512-" + createHash("sha512").update(bytes).digest("base64");
    if (got !== p.integrity) throw new Error(`${p.name}: checksum is not the pinned one; nothing written`);
    const dir = path.join(work, p.name);
    fs.mkdirSync(dir);
    const tgz = path.join(dir, "p.tgz");
    fs.writeFileSync(tgz, bytes);
    execFileSync("tar", ["xzf", tgz, "-C", dir]);
    for (const [from, to] of Object.entries(p.files)) {
      const src = scrub(to, fs.readFileSync(path.join(dir, "package", from)));
      const dest = path.join(out, to);
      if (check) {
        const have = fs.existsSync(dest) ? fs.readFileSync(dest) : null;
        if (!have || !have.equals(src)) {
          console.error(`chess-vendor: ${to} differs from ${p.name} ${p.version}`);
          differ++;
        }
      } else {
        fs.mkdirSync(out, { recursive: true });
        fs.writeFileSync(dest, src);
      }
    }
  }
} finally {
  fs.rmSync(work, { recursive: true, force: true });
}
if (check && differ) process.exit(1);
console.log(check ? "chess-vendor: every file matches the pinned packages" : `chess-vendor: wrote ${out}`);
