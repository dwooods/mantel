/**
 * Test-only Worker. It is never deployed: wrangler.jsonc points at worker/index.ts.
 *
 * Requests to /__test run a test operation. Every other request is handed to the real
 * Worker (worker/index.ts), so routes are tested as shipped, with TestSession bound
 * where SkylightSession would be.
 *
 * TestSession is the real SkylightSession plus the few extra methods a test needs to
 * set up and inspect storage. Those methods exist only here, so the production class
 * keeps its rule that nothing returns a credential.
 */
import type { Env as RealEnv } from "../../worker/env";
import { GoogleSession, googleFor, type GoogleToken } from "../../worker/google";
import { HomeSession, homeFor } from "../../worker/home";
import worker from "../../worker/index";
import { SkylightSession, sessionFor } from "../../worker/session";
import { pendingStore, type StoredCredential } from "../../worker/stores";
import { handleTextEmail, textsFor } from "../../worker/texts";
import { roomFor } from "../../worker/family-room";

export { TextsBox } from "../../worker/texts";
import { FamilyRoom as RealFamilyRoom, type Poll } from "../../worker/family-room";
/** The real room, plus what tests need: a poll saved with "when everyone has voted" (no time), and the first guide's items. */
export class FamilyRoom extends RealFamilyRoom {
  async legacyOpenEnded(id: string): Promise<void> {
    const all = this.ctx.storage.kv.get<Poll[]>("polls") ?? [];
    for (const p of all) if (p.id === id) p.closesAt = null;
    this.ctx.storage.kv.put("polls", all);
  }
  async oldGuide(items: unknown[]): Promise<void> {
    this.ctx.storage.kv.put("guide:items", items);
  }
}

import { PushBox as RealPushBox, pushFor } from "../../worker/push-box";
/** The real push box, plus what a test needs: run the reminder wake now, two at once, and read or set what is stored. */
export class PushBox extends RealPushBox {
  async wake(): Promise<number | null> {
    await this.alarm();
    return this.ctx.storage.getAlarm();
  }
  /** Two phones asking for the key first, at the same moment. */
  async firstKeys(): Promise<string[]> {
    return Promise.all([this.publicKey(), this.publicKey()]);
  }
  async wakeTwice(): Promise<void> {
    await Promise.all([this.alarm(), this.alarm()]);
  }
  stored(): string {
    return JSON.stringify([...this.ctx.storage.kv.list()]);
  }
  alarmAt(): Promise<number | null> {
    return this.ctx.storage.getAlarm();
  }
}

export class TestSession extends SkylightSession {
  seed(credential: StoredCredential): void {
    this.ctx.storage.kv.put("credential", credential);
  }
  /** Forgets what pages kept, and keeps new answers this long, so a test need not wait a minute. */
  keepFor(ms: number): void {
    this.keepMs = ms;
    this.kept.clear();
  }
  /** The hourly copy, run now. As on the real clock, the alarm that fires is used up first. */
  async copyNow(): Promise<void> {
    await this.ctx.storage.deleteAlarm();
    await this.alarm();
  }
  alarmAt(): Promise<number | null> {
    return this.ctx.storage.getAlarm();
  }
  raw(): StoredCredential | null {
    return this.ctx.storage.kv.get<StoredCredential>("credential") ?? null;
  }
  async savePending(value: string): Promise<void> {
    await pendingStore<string>(this.ctx.storage).save(value);
  }
  /** From now on, an event create and a meal delete throw inside the session, as a broken call would. */
  breakCommits(): void {
    this.ctx.storage.kv.put("test-break-commits", true);
  }
  override createEvent(...args: Parameters<SkylightSession["createEvent"]>): ReturnType<SkylightSession["createEvent"]> {
    if (this.ctx.storage.kv.get("test-break-commits")) return Promise.reject(new Error("rpc-leak-check"));
    return super.createEvent(...args);
  }
  override deleteMeal(...args: Parameters<SkylightSession["deleteMeal"]>): ReturnType<SkylightSession["deleteMeal"]> {
    if (this.ctx.storage.kv.get("test-break-commits")) return Promise.reject(new Error("rpc-leak-check"));
    return super.deleteMeal(...args);
  }
  /** Two takes started together, the way two sign-in completions could arrive. */
  async takePendingTwice(): Promise<(string | null)[]> {
    const store = pendingStore<string>(this.ctx.storage);
    return Promise.all([store.take(), store.take()]);
  }
}

/** The real GoogleSession plus the two methods a test needs to set up and inspect storage. */
export class TestGoogle extends GoogleSession {
  seed(token: GoogleToken): void {
    this.ctx.storage.kv.put("google-token", token);
  }
  raw(): GoogleToken | null {
    return this.ctx.storage.kv.get<GoogleToken>("google-token") ?? null;
  }
}

/** The real HomeSession plus what a test needs: put a value in storage, read one, and time travel for the read cache. */
export class TestHome extends HomeSession {
  put(key: string, value: unknown): void {
    this.ctx.storage.kv.put(key, value);
  }
  get(key: string): unknown {
    return this.ctx.storage.kv.get(key) ?? null;
  }
  alarmAt(): Promise<number | null> {
    return this.ctx.storage.getAlarm();
  }
  /** Two alarms at the same moment, as a retried one could overlap. */
  async wakeTwice(): Promise<void> {
    await Promise.all([this.alarm(), this.alarm()]);
  }
  /** Two calls started together, as two taps or two screens would be. */
  async both(a: [string, unknown[]], b: [string, unknown[]]): Promise<unknown[]> {
    const t = this as unknown as Record<string, (...x: unknown[]) => Promise<unknown>>;
    return Promise.all([t[a[0]]!(...a[1]), t[b[0]]!(...b[1])]);
  }
}

const HOME_OPS = new Set(["put", "get", "both", "alarmAt", "wakeTwice", "setupStatus", "saveNestClient", "saveTuyaKeys", "setTuyaRenewBy", "beginNest", "completeNest", "home", "setThermostat", "setLight"]);

type Env = Omit<RealEnv, "SESSION" | "GOOGLE"> & { SESSION: DurableObjectNamespace<TestSession>; GOOGLE: DurableObjectNamespace<TestGoogle> };

type Op = { op: string; args?: unknown[] };

const GOOGLE_OPS = new Set([
  "seed", "raw", "events", "previewCreateEvent", "createEvent", "previewUpdateEvent", "updateEvent", "previewDeleteEvent", "deleteEvent", "status",
]);

const OPS = new Set([
  "seed", "raw", "savePending", "takePendingTwice", "breakCommits", "keepFor",
  "profiles", "labels", "sources", "events", "previewCreateEvent", "createEvent", "previewUpdateEvent", "updateEvent", "previewDeleteEvent", "deleteEvent", "chores", "mealSittings", "recipes", "mealCategories", "lists", "listItems",
  "previewCreateMeal", "createMeal", "previewUpdateMeal", "updateMeal", "previewDeleteMeal", "deleteMeal",
  "status", "signOut", "calendarChoices", "setDefaultCalendar", "fallback", "setFallback", "mealCopy", "copyNow", "alarmAt",
]);

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    // Anything that is not a test operation goes through the real Worker, unchanged unless the test asks.
    if (new URL(request.url).pathname !== "/__test") {
      // X-Test-Break names a binding that throws when it is read, standing in for a bug nobody foresaw.
      const broken = request.headers.get("X-Test-Break");
      const given = broken ? new Proxy(env as object, { get: (t, k) => { if (k === broken) throw new RangeError("family words in here"); return Reflect.get(t, k) as unknown; } }) : env;
      // FAKE_AI stands in for Cloudflare's AI binding: what it is asked goes to the test, as a request to ai.test.
      if ((env as unknown as { FAKE_AI?: string }).FAKE_AI) {
        const AI = {
          run: async (model: string, input: unknown): Promise<unknown> => {
            const r = await fetch("https://ai.test/", { method: "POST", body: JSON.stringify({ model, input }) });
            if (!r.ok) throw new Error("leak-check-ai-text");
            return r.json();
          },
        };
        return worker.fetch(request, { ...(given as object), AI } as unknown as RealEnv, ctx);
      }
      return worker.fetch(request, given as unknown as RealEnv, ctx);
    }
    const { op, args = [] } = (await request.json()) as Op;
    // An email as Cloudflare Email Routing would hand it over: envelope, size and the raw bytes (latin1 string).
    if (op === "email") {
      const [m] = args as [{ from: string; to: string; raw: string; rawSize?: number }];
      const bytes = Uint8Array.from(m.raw, (c) => c.charCodeAt(0) & 0xff);
      const message = { from: m.from, to: m.to, raw: new Response(bytes).body!, rawSize: m.rawSize ?? bytes.byteLength };
      return Response.json({ result: await handleTextEmail(message, env as unknown as RealEnv) });
    }
    // Several emails at once, as a burst of texts would arrive.
    if (op === "emails") {
      const list = args as { from: string; to: string; raw: string }[];
      const results = await Promise.all(list.map((m) => {
        const bytes = Uint8Array.from(m.raw, (c) => c.charCodeAt(0) & 0xff);
        return handleTextEmail({ from: m.from, to: m.to, raw: new Response(bytes).body!, rawSize: bytes.byteLength }, env as unknown as RealEnv);
      }));
      return Response.json({ result: results });
    }
    if (op === "texts:add" || op === "texts:send" || op === "texts:listForWall" || op === "texts:list" || op === "texts:senders" || op === "texts:saveSenders") {
      const box = textsFor(env as unknown as RealEnv) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
      return Response.json({ result: await box[op.slice(6)]!(...args) });
    }
    // The family room's methods, named "room:<method>"; "room:many" runs several at once, as phones tapping together would.
    if (op === "room:many") {
      const room = roomFor(env as unknown as RealEnv) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
      const calls = args as [string, unknown[]][];
      return Response.json({ result: await Promise.all(calls.map(([m, a]) => room[m]!(...a))) });
    }
    if (op.startsWith("push:")) {
      const box = pushFor(env as unknown as RealEnv) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
      return Response.json({ result: (await box[op.slice(5)]!(...args)) ?? null });
    }
    if (op.startsWith("room:")) {
      const room = roomFor(env as unknown as RealEnv) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
      return Response.json({ result: (await room[op.slice(5)]!(...args)) ?? null });
    }
    if (op.startsWith("home:")) {
      const home = homeFor(env as unknown as RealEnv) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>> | null;
      if (!home) return Response.json({ configured: false });
      const name = op.slice("home:".length);
      if (!HOME_OPS.has(name)) return new Response("unknown op", { status: 400 });
      return Response.json({ configured: true, result: (await home[name]!(...args)) ?? null });
    }
    // Operations on the Google object are named "google:<method>".
    if (op.startsWith("google:")) {
      const google = googleFor(env as unknown as RealEnv) as unknown as DurableObjectStub<TestGoogle> | null;
      if (!google) return Response.json({ configured: false });
      const name = op.slice("google:".length);
      const g = google as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
      // Two calls started together, as two display requests or two taps would be.
      if (name === "twoReads") {
        const range = { from: "2026-11-09", to: "2026-11-10" };
        return Response.json({ configured: true, result: await Promise.all([g.events!(range), g.events!(range)]) });
      }
      if (name === "twoCreates") {
        return Response.json({ configured: true, result: await Promise.all([g.createEvent!(args[0]), g.createEvent!(args[0])]) });
      }
      if (!GOOGLE_OPS.has(name)) return new Response("unknown op", { status: 400 });
      const result = await g[name]!(...args);
      return Response.json({ configured: true, result: result ?? null });
    }
    const stub = sessionFor(env as unknown as RealEnv) as unknown as DurableObjectStub<TestSession> | null;
    if (!stub) return Response.json({ configured: false });
    // Two reads started together, as two display requests would be.
    if (op === "twoReads") {
      const [profiles, events] = await Promise.all([
        stub.profiles(),
        stub.events({ from: "2026-11-09", to: "2026-11-10" }),
      ]);
      return Response.json({ configured: true, result: [profiles, events] });
    }
    // Two taps started together, as a display double-tap would be.
    if (op === "twoCreates") {
      return Response.json({ configured: true, result: await Promise.all([stub.createEvent(args[0] as never), stub.createEvent(args[0] as never)]) });
    }
    // The same call twice at once: [method, argument].
    if (op === "twice") {
      const [method, arg] = args as [string, unknown];
      if (!OPS.has(method)) return new Response("unknown op", { status: 400 });
      const t = stub as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
      return Response.json({ configured: true, result: await Promise.all([t[method]!(arg), t[method]!(arg)]) });
    }
    if (!OPS.has(op)) return new Response("unknown op", { status: 400 });
    // An RPC stub is a proxy: call the method on it directly.
    const target = stub as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    const result = await target[op]!(...args);
    return Response.json({ configured: true, result: result ?? null });
  },
};
