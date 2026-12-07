/**
 * Signs the wall in to Ring, once, on the Pi (docs/runbook.md, "Doorbell: sign in"). Run as the service's own user:
 *
 *   sudo -u mantel-ring node /opt/mantel/dist/ring-signin.js
 *
 * It asks for the Ring email, the password (not shown as typed) and the code Ring sends, then writes the token to
 * MANTEL_RING_TOKEN (default /var/lib/mantel-ring/token, mode 600). It prints "Signed in." and never the token.
 * The running service picks the token up within a minute.
 */
import readline from "node:readline";
import { Writable } from "node:stream";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DEVICE_NAME, RING_CLIENT_VERSION } from "./ring-cli.js";
import { saveToken } from "./ring.js";

interface RestClientLike {
  promptFor2fa?: string;
  getCurrentAuth(): Promise<{ refresh_token: string }>;
  getAuth(code?: string): Promise<{ refresh_token: string }>;
}

function ask(question: string, hidden: boolean): Promise<string> {
  let muted = false;
  const output = new Writable({
    write(chunk, _enc, done) {
      if (!muted) process.stdout.write(chunk);
      done();
    },
  });
  const rl = readline.createInterface({ input: process.stdin, output, terminal: true });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(answer.trim());
    });
    muted = hidden;
  });
}

async function main() {
  const tokenFile = process.env.MANTEL_RING_TOKEN || "/var/lib/mantel-ring/token";
  const modules = process.env.MANTEL_RING_MODULES || "/opt/mantel/ring/node_modules";
  const dir = path.join(modules, "ring-client-api");
  const { readFileSync } = await import("node:fs");
  const version = (JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { version?: string }).version;
  if (version !== RING_CLIENT_VERSION) throw new Error(`ring-client-api ${String(version)} found; expected ${RING_CLIENT_VERSION}`);
  const { RingRestClient } = (await import(pathToFileURL(path.join(dir, "lib", "rest-client.js")).href)) as {
    RingRestClient: new (o: Record<string, unknown>) => RestClientLike;
  };

  console.log("Sign the wall in to Ring. Your password and the token are not shown or kept anywhere but Ring and this Pi.");
  const email = await ask("Ring email: ", false);
  const password = await ask("Ring password: ", true);
  const client = new RingRestClient({ email, password, controlCenterDisplayName: DEVICE_NAME });
  let auth: { refresh_token: string } | null = null;
  try {
    auth = await client.getCurrentAuth();
  } catch {
    if (!client.promptFor2fa) throw new Error("Ring did not accept that email and password.");
  }
  for (let tries = 0; !auth && tries < 3; tries++) {
    const code = await ask(`${client.promptFor2fa ?? "Code from Ring"}: `, false);
    try {
      auth = await client.getAuth(code);
    } catch {
      console.log("That code did not work. Try again.");
    }
  }
  if (!auth) throw new Error("Not signed in. Run this again to get a new code.");
  await saveToken(tokenFile, auth.refresh_token);
  console.log(`Signed in. The Ring app now lists "${DEVICE_NAME}" under Control Center > Authorized Client Devices.`);
  console.log("The wall picks this up within a minute.");
  process.exit(0);
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
