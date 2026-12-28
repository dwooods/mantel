import { describe, expect, it } from "vitest";
import { asRaw, docLines, readDoc } from "../worker/guide-doc";
import type { GuideTask } from "../worker/guide";
import { readTasks } from "../worker/guide-when";

const TODAY = "2026-12-27"; // a Sunday
const one = (line: string, today = TODAY) => readTasks([line], today).tasks[0];

describe("a line of the to-do list", () => {
  it.each([
    ["Take out the trash cans on Thursday", { title: "Take out the trash cans", when: "weekly", days: [4] }],
    ["Trash out (Thursday)", { title: "Trash out", when: "weekly", days: [4] }],
    ["Trash out every Thursday at 7 PM", { title: "Trash out", when: "weekly", days: [4], time: "19:00" }],
    ["Trash out at 7 pm on Thursday", { title: "Trash out", when: "weekly", days: [4], time: "19:00" }],
    ["Thursday: trash out", { title: "trash out", when: "weekly", days: [4] }],
    ["Get ready for Friday", { title: "Get ready for Friday", when: "weekly", days: [5] }],
    ["Plants (Mon, Wed & Fri)", { title: "Plants", when: "weekly", days: [1, 3, 5] }],
    ["Plants on weekdays", { title: "Plants", when: "weekly", days: [1, 2, 3, 4, 5] }],
    ["Feed the dog every day at 7:30 AM", { title: "Feed the dog", when: "daily", time: "07:30" }],
    ["Feed the dog 7:30am", { title: "Feed the dog", when: "daily", time: "07:30" }],
    ["7:30 AM: feed the dog", { title: "feed the dog", when: "daily", time: "07:30" }],
    ["Midnight pill (daily at 12 AM)", { title: "Midnight pill", when: "daily", time: "00:00" }],
    ["Pay the sitter (cash)", { title: "Pay the sitter (cash)", when: "daily" }],
    ["Meds (blue box) (Monday)", { title: "Meds (blue box)", when: "weekly", days: [1] }],
    ["Sit on the sun porch", { title: "Sit on the sun porch", when: "daily" }],
    ["Open at 25 AM", { title: "Open at 25 AM", when: "daily" }],
    ["Vet visit (January 5)", { title: "Vet visit", when: "once", date: "2027-01-05" }],
    ["Vet visit on 12/28", { title: "Vet visit", when: "once", date: "2026-12-28" }],
    ["\u2022 Water bowl", { title: "Water bowl", when: "daily" }],
  ])("%s", (line, task) => expect(one(line)).toEqual(task));

  it("a day on a line of its own is for the lines under it", () => {
    expect(readTasks(["Bowl", "Thursday", "Trash out", "Recycling at 7 PM", "Walk every day", "Friday:", "Plants"], TODAY).tasks.map((t) => [t.title, t.when, t.days, t.time])).toEqual([
      ["Bowl", "daily", undefined, undefined],
      ["Trash out", "weekly", [4], undefined],
      ["Recycling", "weekly", [4], "19:00"],
      ["Walk", "daily", undefined, undefined],
      ["Plants", "weekly", [5], undefined],
    ]);
  });

  it("a date gone by is left out, also over New Year, and its day of the week tells the year", () => {
    expect(readTasks(["Vet (Monday, December 28)", "Walk"], "2027-01-02")).toEqual({ tasks: [{ title: "Walk", when: "daily" }], past: true });
    expect(one("Vet (Tuesday, December 28)", "2027-01-02")).toMatchObject({ date: "2027-12-28" });
    expect(one("Vet (February 30)")).toEqual({ title: "Vet (February 30)", when: "daily" });
  });
});

describe("what Mantel writes in the Doc", () => {
  it("reads back as the same guide", () => {
    const at = 0;
    const tasks: GuideTask[] = [
      { id: "a", title: "Feed (both) dogs", when: "daily", time: "00:05", at },
      { id: "b", title: "Trash on Monday", when: "weekly", days: [0, 2, 4], time: "12:00", at },
      { id: "c", title: "Every day: smile", when: "weekly", days: [6], at },
      { id: "d", title: "Package", when: "once", date: "2027-12-20", at },
    ];
    const contacts = "# Vet\n**Dr. Lee** 555-0123, https://example.com/a?b=1.\n\nwww.example.com";
    const notes = "One **big https://example.org/a scoop**.\n\u2022 dry food";
    const look = readDoc(asRaw(docLines({ contacts, notes, tasks }, true)));
    if (look === null || look === "not_ours") throw new Error("unread");
    expect(look.parts).toMatchObject({ contacts, notes });
    expect(readTasks(look.parts!.todo, TODAY).tasks).toEqual(tasks.map(({ id: _i, at: _a, ...t }) => t));
    expect(look.keepFrom).toBeNull();
  });

  it("reads what people put in a Doc: tables, chips, lists, words that hide a link, headings of their own", () => {
    const p = (style: string, elements: object[], more: object = {}) => ({ paragraph: { paragraphStyle: { namedStyleType: style }, elements, ...more } });
    const t = (content: string, textStyle: object = {}) => ({ textRun: { content, textStyle } });
    let endIndex = 1;
    const content = [
      p("TITLE", [t("House instructions and contacts\n")]),
      p("HEADING_1", [t("Contacts:\n")]),
      { table: { tableRows: [{ tableCells: [{ content: [p("NORMAL_TEXT", [t("Vet\n", { bold: true })])] }, { content: [p("NORMAL_TEXT", [t("555-0123\n")])] }] }] } },
      p("NORMAL_TEXT", [{ person: { personProperties: { name: "Avery", email: "person.one@example.com" } } }, t("\n")]),
      p("HEADING_1", [t("Instructions\n")]),
      p("HEADING_1", [t("Dog\n")]),
      p("NORMAL_TEXT", [t("One scoop\vno more\n")], { bullet: { listId: "x" } }),
      p("NORMAL_TEXT", [t("See "), t("the ", { link: { url: "https://example.com/v" } }), t("video", { bold: true, link: { url: "https://example.com/v" } }), t(" or "), t("call", { link: { url: "tel:5550123" } }), t(" \n")]),
    ].map((b) => ({ ...b, endIndex: (endIndex += 10) }));
    const look = readDoc({ body: { content } });
    if (look === null || look === "not_ours") throw new Error("unread");
    expect(look.parts!.contacts).toBe("**Vet**  555-0123\nAvery");
    expect(look.parts!.notes).toBe("# Dog\n\u2022 One scoop\nno more\nSee the **video https://example.com/v** or call");
  });
});
