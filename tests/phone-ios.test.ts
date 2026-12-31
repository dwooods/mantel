/**
 * The iPhone patterns the phone site follows on every page (David, 2026-12-23: "Follow standard IOS patterns"; checked
 * against Apple's Human Interface Guidelines): the way back at the top left, jobs that open with Cancel and no tabs,
 * a question before typed words are lost, and text that follows the phone's Text Size. The taps and swipes themselves
 * are checked in Chrome by scripts/phone-sizes-chrome.mjs.
 */
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { cameFrom, keepPlace } from "../worker/came-from";
import { TOKENS } from "../worker/design-tokens";
import { backTo, backWith, cancelTo, renderPage, switchRow } from "../worker/page-shell";
import { PAGE_STYLE } from "../worker/page-style";
import { SHELL_JS } from "../worker/shell-script";

type Page = Parameters<typeof renderPage>[1];
const page = async (body: string, more: Partial<Page> = {}): Promise<string> =>
  (await renderPage(200, { title: "T", heading: "Change the event", section: "calendar", body, ...more } as Page).text()).replace(/<style>[^]*?<\/style>/, "");
/** What a person reads: the page's tags and pictures taken out. */
const words = (html: string): string => html.replace(/<svg[^]*?<\/svg>/g, "").replace(/<[^>]+>/g, "");
const UP = /<div class="nav-bar">(<(a|form)\b[^]*?<\/\2>)/;

describe("the way back", () => {
  it("is lifted from wherever the page put it to the bar above the heading, once", async () => {
    const html = await page(`<p>words</p><button class="btn">Go</button>${backTo("/app/family", "Family")}`);
    expect(html.match(/class="up"/g)).toHaveLength(1);
    expect(words(UP.exec(html)![1]!)).toBe("Back to Family");
    expect(html.indexOf('class="up"')).toBeLessThan(html.indexOf("<h1>"));
    expect(html).toContain('<nav class="tabs"');
  });

  it("a job opens with Cancel, its next step goes back to Edit, and neither has tabs to lose it by", async () => {
    for (const [body, says] of [[cancelTo("/app/calendar"), "Cancel"], [backWith("/app/add/edit", "", "Edit"), "Back to Edit"]] as const) {
      const html = await page(body);
      expect(words(UP.exec(html)![1]!)).toBe(says);
      expect(html).toContain('<body class="task">');
      expect(html).not.toContain('<nav class="tabs"');
    }
  });

  it("no page puts its own Back or Cancel among the buttons at the bottom", () => {
    const own = fs.readdirSync("worker").filter((f) => f.endsWith(".ts")).flatMap((f) =>
      [...fs.readFileSync(`worker/${f}`, "utf8").matchAll(/class="btn"[^>`]*>(?:Back|Cancel|Keep [A-Z]\w+)<[^\n]*/g)].map((m) => `${f}: ${m[0].slice(0, 60)}`));
    // The filter sheet's Cancel closes a sheet, at its bottom, as Apple's do.
    expect(own.filter((o) => !/^calendar-view\.ts: .*popovertargetaction="hide"/.test(o))).toEqual([]);
  });

  it("goes to where the person came from, by that place's name; Cancel goes there too", async () => {
    const at = async (from: string, body: string): Promise<[string, string]> => {
      const res = await keepPlace(new Request(`http://mantel.test/app/calendar/event?${from}`), renderPage(200, { title: "T", heading: "H", section: "calendar", body } as Page));
      const up = UP.exec(await res.text())![1]!;
      return [/href="([^"]*)"/.exec(up)![1]!.replaceAll("&amp;", "&"), words(up)];
    };
    for (const [from, href, name] of [["from=home", "/app/", "Home"], ["from=meals&at=2026-12-24", "/app/meal-plan?date=2026-12-24", "Meals"], ["from=calendar&view=week&who=2", "/app/calendar?view=week&who=2", "Calendar"]] as const) {
      expect(cameFrom(new URL(`http://mantel.test/?${from}`))!.name).toBe(name);
      expect(await at(from, backTo("/app/calendar", "Calendar"))).toEqual([href, `Back to ${name}`]);
      expect(await at(from, cancelTo("/app/calendar"))).toEqual([href, "Cancel"]);
    }
  });
});

describe("Cancel", () => {
  /** The shell script on a page with a form and Cancel; the few things it touches are stood in for. */
  const open = (pathname: string) => {
    type El = Record<string, any>;
    const on: Record<string, ((e: El) => void)[]> = {};
    const shown: El[] = [];
    let gone = false;
    const el = (tag: string): El => {
      const parts: El[] = [];
      const e: El = { tag, parts, setAttribute: () => undefined, append: (p: El) => parts.push(p), showModal: () => undefined, remove: () => shown.splice(shown.indexOf(e), 1), close: () => e.onclose() };
      return e;
    };
    const document = { addEventListener: (k: string, f: (e: El) => void) => (on[k] ??= []).push(f), createElement: el, querySelector: () => ({}), querySelectorAll: () => [], body: { append: (e: El) => shown.push(e) } };
    const cancel: El = { closest: (q: string) => (q === ".cancel" ? cancel : null), click: () => {
      let stopped = false;
      on.click!.forEach((f) => f({ target: cancel, preventDefault: () => (stopped = true) }));
      if (!stopped) gone = true;
    } };
    new Function("navigator", "document", "window", "location", SHELL_JS)({}, document, { addEventListener: () => undefined }, { pathname });
    return {
      type: () => on.input!.forEach((f) => f({ target: { closest: (q: string) => (q === "main form" ? {} : null) } })),
      cancel: () => cancel.click(),
      asks: () => shown[0]?.parts.map((p: El) => p.textContent) ?? null,
      tap: (w: string) => shown[0]!.parts.find((p: El) => p.textContent === w)!.onclick(),
      left: () => gone,
    };
  };
  const ASK = ["Discard what you typed?", "Discard", "Keep Editing"];

  it("leaves at once when nothing was typed", () => {
    const p = open("/app/add");
    p.cancel();
    expect(p.asks()).toBeNull();
    expect(p.left()).toBe(true);
  });

  it("asks once something was typed: Keep Editing stays, Discard leaves", () => {
    const p = open("/app/add");
    p.type();
    p.cancel();
    expect(p.asks()).toEqual(ASK);
    expect(p.left()).toBe(false);
    p.tap("Keep Editing");
    expect(p.asks()).toBeNull();
    expect(p.left()).toBe(false);
    p.cancel();
    p.tap("Discard");
    expect(p.left()).toBe(true);
  });

  it("asks on a form that came back from its preview, where the words were typed a page ago", () => {
    const p = open("/app/add/edit");
    p.cancel();
    expect(p.asks()).toEqual(ASK);
    expect(p.left()).toBe(false);
  });
});

describe("a tapped link", () => {
  /** The shell script on a page with two tabs, Calendar open; the clock and the timers are the test's own. */
  const open = () => {
    type El = Record<string, any>;
    const on: Record<string, ((e: El) => void)[]> = {};
    const win: Record<string, (e: El) => void> = {};
    const timers = new Map<number, () => void>();
    const bars: El[] = [];
    let id = 0;
    let now = 1000;
    const tabs: El[] = [];
    const link = (href: string, tab = false, more: El = {}): El => {
      const url = new URL(href, "http://mantel.test");
      const attrs = new Map<string, string>();
      const a: El = {
        attrs, href: url.href, origin: url.origin, pathname: url.pathname, search: url.search, hash: url.hash, target: "", ...more,
        matches: () => tab, hasAttribute: (k: string) => attrs.has(k), setAttribute: (k: string, v: string) => attrs.set(k, v), removeAttribute: (k: string) => attrs.delete(k),
        closest: (q: string) => (q === "a[href]" ? a : q === "nav" && tab ? { querySelectorAll: () => tabs.filter((t) => t.attrs.has("aria-current")) } : null),
      };
      if (tab) tabs.push(a);
      return a;
    };
    const calendar = link("/app/calendar", true);
    const meals = link("/app/meal-plan", true);
    calendar.attrs.set("aria-current", "page");
    const document = {
      addEventListener: (k: string, f: (e: El) => void) => (on[k] ??= []).push(f), querySelector: () => null, querySelectorAll: () => [],
      createElement: () => { const e: El = { attrs: {} as El, setAttribute: (k: string, v: string) => (e.attrs[k] = v), remove: () => bars.splice(bars.indexOf(e), 1) }; return e; },
      body: { append: (e: El) => bars.push(e) },
    };
    new Function("navigator", "document", "window", "location", "setTimeout", "clearTimeout", "Date", SHELL_JS)(
      {}, document, { addEventListener: (k: string, f: (e: El) => void) => (win[k] = f) }, { pathname: "/app/calendar", search: "", origin: "http://mantel.test" },
      (f: () => void) => (timers.set(++id, f), id), (n: number) => timers.delete(n), { now: () => now });
    return {
      calendar, meals, link, bars, win,
      /** Whether the browser was left to open it. */
      tap: (a: El, more: El = {}): boolean => {
        const e: El = { target: a, button: 0, defaultPrevented: false, preventDefault: () => (e.defaultPrevented = true), ...more };
        on.click!.forEach((f) => f(e));
        return !e.defaultPrevented;
      },
      wait: (ms: number) => { now += ms; const due = [...timers.values()]; timers.clear(); due.forEach((f) => f()); },
      current: () => tabs.filter((t) => t.attrs.get("aria-current") === "page").map((t) => t.pathname),
      waiting: () => timers.size,
    };
  };

  it("marks its tab at once, and a wait that lasts is shown and said", () => {
    const p = open();
    expect(p.tap(p.meals)).toBe(true);
    expect(p.current()).toEqual(["/app/meal-plan"]);
    expect(p.bars).toEqual([]);
    p.wait(300);
    expect(p.bars.map((b) => [b.className, b.attrs.role, b.textContent])).toEqual([["loading", "status", "Loading"]]);
  });

  it("tapped again it does not start over, until the wait is long enough to try again; another tab always opens", () => {
    const p = open();
    p.tap(p.meals);
    expect(p.tap(p.meals)).toBe(false);
    expect(p.tap(p.calendar)).toBe(true);
    expect(p.current()).toEqual(["/app/calendar"]);
    expect(p.tap(p.meals)).toBe(true);
    p.wait(8000);
    expect(p.tap(p.meals)).toBe(true);
    p.wait(300);
    expect(p.bars).toHaveLength(1);
  });

  it("a link that leaves this page where it is says nothing", () => {
    const p = open();
    p.tap(p.meals, { metaKey: true });
    p.tap(p.meals, { defaultPrevented: true });
    p.tap(p.link("/app/meal-plan", false, { target: "_blank" }));
    p.tap(p.link("https://example.com/recipe"));
    p.tap(p.link("/app/calendar#today"));
    expect([p.current(), p.waiting()]).toEqual([["/app/calendar"], 0]);
  });

  it("back on a page the phone kept, its own tab is marked again and nothing is loading", () => {
    const p = open();
    p.tap(p.meals);
    p.wait(300);
    p.win.pageshow!({ persisted: true });
    expect([p.current(), p.bars]).toEqual([["/app/calendar"], []]);
    expect(p.tap(p.meals)).toBe(true);
  });
});

describe("text size and controls", () => {
  it("on an iPhone the page's text is the size set in Settings, and spaces stay as they are", () => {
    expect(TOKENS).toMatch(/@supports \(-webkit-touch-callout:none\)\{:root\{font:-apple-system-body/);
    for (const space of ["s1", "s2", "s3", "s4", "s5", "s6"]) expect(TOKENS).toMatch(new RegExp(`--${space}:\\d+px`));
    // Nothing takes the setting away again.
    expect(PAGE_STYLE).not.toMatch(/(?:html|:root)[^{}]*\{[^}]*font-size:\d+px/);
    expect(PAGE_STYLE).not.toMatch(/text-size-adjust:none/);
  });

  it("an on-or-off row is a real switch with its words as its name, and says which way it is", () => {
    expect(switchRow("allDay", "All <day>", true)).toBe('<label class="switch-row"><span>All &lt;day&gt;</span><input type="checkbox" role="switch" class="tog" name="allDay" value="on" checked></label>');
    expect(switchRow("repeat", "Repeats", false)).not.toContain("checked");
  });

  it("a page with something to add has + at the top right, just before the profile button", async () => {
    const html = await page("", { heading: "Calendar", add: { href: "/app/add", label: "Add Event" } });
    expect(html).toMatch(/<header class="head top">.*<a class="round plus" href="\/app\/add" aria-label="Add Event">.*<\/a><a class="round" href="\/app\/more" aria-label="You and settings">/);
  });
});
