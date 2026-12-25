/**
 * The Notifications page's switches (David, 2026-12-24: "that action of toggle on is the save as well"), with a
 * fake phone: the page's real script against small fakes of the page, the permission question, the push address and the Worker's answers.
 * What matters: a switch shows what is saved, so a change that fails puts it back, and quick taps end as they were left.
 * Not shown here: a real browser's page, or an iPhone's own permission question.
 */
import { describe, expect, it } from "vitest";
import { NOTIFY_JS } from "../worker/push-script";

const KEY = Buffer.from(new Uint8Array(65).fill(4)).toString("base64url");
const KINDS = ["event", "note", "vote", "plan"];
const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));

/** As much of an element as the script touches. */
class El {
  hidden = false;
  textContent = "";
  className = "";
  checked = false;
  dataset: Record<string, string> = {};
  #on: (() => void)[] = [];
  constructor(readonly name = "", readonly swap: (next: El) => void = () => undefined) {}
  addEventListener(_: "change", f: () => void) { this.#on.push(f); }
  click() { this.checked = !this.checked; for (const f of this.#on) f(); }
  replaceWith(next: El) { this.swap(next); }
}

interface Setup { saved?: string[] | null; permission?: string; answer?: string; hasSub?: boolean; status?: string }
async function open({ saved = null, permission = "granted", hasSub = saved !== null, status = "ok" }: Setup = {}) {
  const boxes = KINDS.map((k) => new El(k));
  const els: Record<string, El> = Object.fromEntries(["notify", "n-state", "n-install", "n-old", "n-blocked", "n-msg"].map((id) => [id, new El()]));
  els.notify!.dataset.key = KEY;
  els["n-kinds"] = Object.assign(new El(), { hidden: true, querySelectorAll: () => boxes });
  els["n-blocked"]!.hidden = true;
  els["n-devices"] = new El("", (next) => (els["n-devices"] = next));
  const document = { getElementById: (id: string) => els[id] ?? null };
  const at = { saved, status, asked: 0, subs: 0, dropped: 0, posts: [] as [string, any][] };
  const sub = () => ({ endpoint: `https://web.push.apple.com/${++at.subs}`, options: {}, toJSON() { return { endpoint: this.endpoint, keys: { p256dh: "p", auth: "a" } }; }, unsubscribe: async () => void at.dropped++ });
  const reg = { pushManager: { getSubscription: async () => (hasSub ? sub() : null), subscribe: async () => sub() } };
  const navigator = { userAgent: "Chrome", maxTouchPoints: 0, serviceWorker: { register: async () => reg, ready: Promise.resolve(reg) } };
  const Notification = { permission: "default", requestPermission: async () => (at.asked++, permission) };
  // The page's own HTML comes back as the text of its device list.
  class DOMParser { parseFromString(text: string) { return { getElementById: () => Object.assign(new El(), { textContent: text }) }; } }
  const fetch = async (url: string, init: any) => {
    await tick(5);
    if (init?.method !== "POST") return { text: async () => (at.saved ?? []).join() };
    const path = url.split("/").pop()!;
    const body = JSON.parse(init.body);
    at.posts.push([path, body]);
    if (path === "state") return { json: async () => ({ kinds: at.saved }) };
    if (at.status !== "ok") return { json: async () => ({ status: at.status }) };
    const first = at.saved === null;
    at.saved = path === "off" ? null : body.kinds;
    return { json: async () => ({ status: "ok", first }) };
  };
  const window = { navigator, PushManager: class {}, Notification };
  new Function("window", "document", "navigator", "Notification", "fetch", "DOMParser", NOTIFY_JS)(window, document, navigator, Notification, fetch, DOMParser);
  await tick(30);
  return { at, $: (id: string) => els[id]!, on: () => boxes.filter((b) => b.checked).map((b) => b.name), tap: (k: string) => boxes.find((b) => b.name === k)!.click() };
}

describe("the Notifications switches", () => {
  it("open as saved, with nothing to press but the switches", async () => {
    const p = await open({ saved: ["note"] });
    expect(p.on()).toEqual(["note"]);
    expect([p.$("n-kinds").hidden, p.$("n-state").hidden]).toEqual([false, true]);
    expect(p.at.asked).toBe(0);
  });

  it("the first one on asks the phone, saves, says so, and draws the device list again; the last one off turns the device off", async () => {
    const p = await open();
    p.tap("vote");
    expect(p.at.asked).toBe(1); // in the tap itself, or an iPhone ignores it
    await tick(60);
    expect(p.at.saved).toEqual(["vote"]);
    expect(p.$("n-msg").textContent).toBe("On. The first one is on its way.");
    expect(p.$("n-devices").textContent).toBe("vote");
    p.tap("vote");
    await tick(60);
    expect(p.at.posts.at(-1)![0]).toBe("off");
    expect([p.at.saved, p.on(), p.at.dropped]).toEqual([null, [], 1]);
  });

  it("goes back when the change is not saved, and says why", async () => {
    const p = await open({ saved: ["note"], status: "bad" });
    p.tap("event");
    await tick(60);
    expect(p.on()).toEqual(["note"]);
    expect(p.$("n-msg").textContent).toBe("That was not saved. Try again in a minute.");
    p.tap("note");
    await tick(60);
    expect(p.on()).toEqual(["note"]);
  });

  it("goes back when the phone says no, and shows where to allow it", async () => {
    const p = await open({ permission: "denied" });
    p.tap("event");
    await tick(60);
    expect(p.on()).toEqual([]);
    expect(p.$("n-blocked").hidden).toBe(false);
    expect(p.at.posts).toEqual([]);
  });

  it("three quick taps end as they were left", async () => {
    const p = await open();
    for (const k of ["event", "note", "event"]) p.tap(k);
    await tick(120);
    expect(p.at.saved).toEqual(["note"]);
    expect(p.on()).toEqual(["note"]);
  });

  it("a device the Worker has forgotten shows as off, and turning on gets it a new address", async () => {
    const p = await open({ hasSub: true });
    expect(p.on()).toEqual([]);
    p.tap("note");
    await tick(60);
    expect(p.at.dropped).toBe(1);
    expect(p.at.posts.at(-1)![1].endpoint).toBe("https://web.push.apple.com/2");
  });
});
