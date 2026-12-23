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
      type: () => on.input!.forEach((f) => f({ target: { closest: () => ({}) } })),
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
