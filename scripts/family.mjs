#!/usr/bin/env node
/**
 * Add or remove people on the Cloudflare Access "Family" email list, from David's Mac.
 *
 *   node scripts/family.mjs list
 *   node scripts/family.mjs add someone@example.com
 *   node scripts/family.mjs remove someone@example.com
 *   node scripts/family.mjs find-list            (prints email lists, to find the list id once)
 *
 * Why a script on the Mac and not a page in Mantel: the token can change who gets in, so it
 * stays in the Mac's Keychain and is only used while this runs. Nothing on the internet holds it.
 *
 * Rules:
 * - One host only (api.cloudflare.com), no redirects. The token is never printed; any text
 *   from Cloudflare is scrubbed of it before it is shown.
 * - Only the one list named in scripts/family.local.json, and only if Cloudflare says it is an
 *   EMAIL list. The script never touches policies, apps or any other list.
 * - Every change shows what will happen and waits for "y". Then it reads the list back and
 *   says whether the change is really there.
 * - Remove also revokes the person's current Access sessions, so a phone that is already
 *   signed in loses access now rather than when its session runs out.
 * - It will not remove the last person on the list.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const API = "https://api.cloudflare.com/client/v4";
const KEYCHAIN_SERVICE = "mantel-family-admin";
const ID = /^[0-9a-f]{32}$/;
const LIST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Deliberately plain: one @, no spaces or angle brackets, a dot in the domain.
const EMAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;

export function normalizeEmail(raw) {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  return email.length <= 254 && EMAIL.test(email) ? email : null;
}

class FamilyError extends Error {}

/** A Cloudflare API client that can only reach api.cloudflare.com and never shows the token. */
export function cloudflare(token, fetchImpl) {
  const scrub = (text) => String(text).split(token).join("[token]");
  async function call(method, path, body) {
    const res = await fetchImpl(`${API}${path}`, {
      method,
      redirect: "error",
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try {
      json = await res.json();
    } catch {
      // fall through
    }
    if (!res.ok || !json || json.success === false) {
      const detail = json?.errors?.map((e) => `${e.code ?? ""} ${e.message ?? ""}`.trim()).join("; ") || `HTTP ${res.status}`;
      throw new FamilyError(`Cloudflare refused ${method} ${path.replace(/\/accounts\/[^/]+/, "/accounts/…")}: ${scrub(detail)}`);
    }
    return json;
  }
  return { call, scrub };
}

async function listDetails(cf, cfg) {
  const { result } = await cf.call("GET", `/accounts/${cfg.accountId}/gateway/lists/${cfg.listId}`);
  if (result?.type !== "EMAIL") throw new FamilyError(`That list is not an email list (type ${result?.type ?? "unknown"}). Check listId in scripts/family.local.json.`);
  return result;
}

async function listEmails(cf, cfg) {
  const emails = [];
  for (let page = 1; page <= 50; page++) {
    const json = await cf.call("GET", `/accounts/${cfg.accountId}/gateway/lists/${cfg.listId}/items?page=${page}&per_page=100`);
    // The items endpoint has returned both [item, …] and [[item, …]]; accept either.
    const items = (json.result ?? []).flat();
    for (const item of items) if (typeof item?.value === "string") emails.push(item.value.toLowerCase());
    const total = json.result_info?.total_count;
    if (items.length < 100 || (typeof total === "number" && emails.length >= total)) break;
  }
  return emails;
}

export function readConfig(path) {
  let raw;
  try {
    raw = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new FamilyError(`Could not read ${path}. Copy scripts/family.example.json to scripts/family.local.json and fill it in.`);
  }
  if (!ID.test(raw?.accountId ?? "")) throw new FamilyError("accountId in scripts/family.local.json should be 32 hex characters.");
  if (raw.listId !== undefined && !LIST_ID.test(raw.listId)) throw new FamilyError("listId in scripts/family.local.json should be a list id like 00000000-0000-0000-0000-000000000000.");
  return { accountId: raw.accountId, listId: raw.listId };
}

export function readTokenFromKeychain() {
  if (process.env.MANTEL_FAMILY_TOKEN) return process.env.MANTEL_FAMILY_TOKEN.trim();
  try {
    return execFileSync("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    throw new FamilyError(`No token found. Add it to the Keychain once with:\n  security add-generic-password -s ${KEYCHAIN_SERVICE} -a cloudflare -w\n(it prompts for the token, so it never lands in your shell history).`);
  }
}

/**
 * Runs one command. Everything outside is passed in, so tests can run it with a fake
 * Cloudflare and scripted answers. Returns the exit code.
 */
export async function run(argv, deps) {
  const { out, confirm } = deps;
  const [command, arg] = argv;
  try {
    if (!["list", "add", "remove", "find-list"].includes(command ?? "")) {
      out("Usage: node scripts/family.mjs list | add <email> | remove <email> | find-list");
      return 2;
    }
    let email = null;
    if (command === "add" || command === "remove") {
      email = normalizeEmail(arg);
      if (!email) {
        out(`"${arg ?? ""}" does not look like an email address. Nothing changed.`);
        return 2;
      }
    }
    const cfg = deps.config();
    const token = deps.token();
    const cf = cloudflare(token, deps.fetch);

    if (command === "find-list") {
      const { result } = await cf.call("GET", `/accounts/${cfg.accountId}/gateway/lists`);
      const emailLists = (result ?? []).filter((l) => l.type === "EMAIL");
      if (emailLists.length === 0) out("No email lists in this account.");
      for (const l of emailLists) out(`${l.name}  ${l.id}  (${l.count ?? "?"} entries)`);
      out("Put the Family list's id in scripts/family.local.json as listId.");
      return 0;
    }
    if (!cfg.listId) throw new FamilyError("listId is missing from scripts/family.local.json. Run: node scripts/family.mjs find-list");

    const details = await listDetails(cf, cfg);
    const before = await listEmails(cf, cfg);

    if (command === "list") {
      out(`${details.name}: ${before.length} ${before.length === 1 ? "person" : "people"}`);
      for (const e of before) out(`  ${e}`);
      return 0;
    }

    if (command === "add") {
      if (before.includes(email)) {
        out(`${email} is already on ${details.name}. Nothing changed.`);
        return 0;
      }
      out(`Add ${email} to ${details.name} (${before.length} now)?`);
      out("They will be able to sign in to Mantel and add, change and delete events on the family calendar.");
      if (email.endsWith("@gmail.com")) out("Gmail ignores dots but Access does not: use the exact spelling they will type when signing in.");
      if (!(await confirm("Add them? (y/N, anything but y cancels): "))) {
        out("Not added.");
        return 1;
      }
      await cf.call("PATCH", `/accounts/${cfg.accountId}/gateway/lists/${cfg.listId}`, { append: [{ value: email }] });
      const after = await listEmails(cf, cfg);
      if (!after.includes(email)) {
        out(`Cloudflare accepted the change, but ${email} is not on the list when read back. Check the dashboard.`);
        return 1;
      }
      out(`Added. ${email} can now sign in with a one-time PIN sent to that address, then set up a passkey.`);
      return 0;
    }

    // remove
    if (!before.includes(email)) {
      out(`${email} is not on ${details.name}. Nothing changed. (Check the spelling with: node scripts/family.mjs list)`);
      return 1;
    }
    if (before.length <= 1) {
      out(`${email} is the last person on ${details.name}. Removing them would lock everyone out. Nothing changed.`);
      return 1;
    }
    out(`Remove ${email} from ${details.name} and end their current Access sessions?`);
    out("They will be signed out of Mantel within about a minute and cannot sign in again.");
    if (!(await confirm("Remove them? (y/N, anything but y cancels): "))) {
      out("Not removed.");
      return 1;
    }
    await cf.call("PATCH", `/accounts/${cfg.accountId}/gateway/lists/${cfg.listId}`, { remove: [email] });
    const after = await listEmails(cf, cfg);
    if (after.includes(email)) {
      out(`Cloudflare accepted the change, but ${email} is still on the list when read back. Sessions were NOT revoked. Check the dashboard.`);
      return 1;
    }
    out(`Removed from ${details.name}.`);
    try {
      await cf.call("POST", `/accounts/${cfg.accountId}/access/organizations/revoke_user`, { email });
      out("Their current sessions are revoked.");
    } catch (error) {
      out(`They are off the list, but revoking their current sessions failed: ${error instanceof FamilyError ? error.message : "unknown error"}`);
      out("Revoke them by hand: Zero Trust > Team & Resources > Users > select them > Action > Revoke.");
      return 1;
    }
    return 0;
  } catch (error) {
    if (error instanceof FamilyError) {
      out(error.message);
      return 1;
    }
    out("Unexpected error. Nothing more was attempted.");
    return 1;
  }
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  const here = dirname(fileURLToPath(import.meta.url));
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const code = await run(process.argv.slice(2), {
    out: (line) => console.log(line),
    confirm: async (q) => (await rl.question(q)).trim().toLowerCase() === "y",
    config: () => readConfig(join(here, "family.local.json")),
    token: readTokenFromKeychain,
    fetch: globalThis.fetch,
  });
  rl.close();
  process.exit(code);
}
