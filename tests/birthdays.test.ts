/** Birthday countdowns' rules (worker/birthdays.ts, 2026-12-27) on fixed days. The pages and the room: countdowns-worker.test.ts. */
import { describe, expect, it, vi } from "vitest";

vi.mock("cloudflare:workers", () => ({ DurableObject: class {} }));
import { birthdayCountdowns, birthdayIn, checkBirthday, countingTo, personKey, type Birthdays } from "../worker/birthdays";
import { MAX_COUNTDOWN_NAME, type Countdown } from "../worker/countdowns";
import { readCountdown } from "../src/countdowns.js";

const own = (name: string, date: string, look: Countdown["look"] = "birthday"): Countdown => ({ id: "x", name, date, look, unit: "days", at: 1 });
const names = (all: Birthdays, today: string, typed: Countdown[] = []): string[] => birthdayCountdowns(all, today, typed).map((c) => `${c.name} ${c.date}`);

describe("when a birthday counts down", () => {
  const mom = { month: 3, day: 14 };
  it("from the 1st of its month through the day, and at no other time", () => {
    expect(countingTo(mom, "2027-02-28")).toBeNull();
    expect(countingTo(mom, "2027-03-01")).toBe("2027-03-14");
    expect(countingTo(mom, "2027-03-14")).toBe("2027-03-14");
    expect(countingTo(mom, "2027-03-15")).toBeNull();
    expect(countingTo(mom, "2028-03-02")).toBe("2028-03-14");
  });
  it("February 29 is the 28th in a year without one", () => {
    expect(birthdayIn({ month: 2, day: 29 }, 2027)).toBe("2027-02-28");
    expect(birthdayIn({ month: 2, day: 29 }, 2028)).toBe("2028-02-29");
    expect(countingTo({ month: 2, day: 29 }, "2027-02-28")).toBe("2027-02-28");
  });
  it("takes only a day the month has", () => {
    expect(checkBirthday("2", "29")).toEqual({ month: 2, day: 29 });
    expect(checkBirthday("12", "31")).toEqual({ month: 12, day: 31 });
    for (const [m, d] of [["2", "30"], ["4", "31"], ["0", "1"], ["13", "1"], ["1", "0"], ["1", "32"], ["", ""], ["1.5", "2"], [1, 2]]) expect(checkBirthday(m, d), `${m}/${d}`).toBeNull();
  });
});

describe("the countdowns made", () => {
  const all: Birthdays = { Gran: { month: 3, day: 20 }, Mom: { month: 3, day: 14 }, Alex: { month: 4, day: 2 } };
  it("one for each person whose month it is, nearest first", () => {
    expect(names(all, "2027-03-01")).toEqual(["Mom's birthday 2027-03-14", "Gran's birthday 2027-03-20"]);
    expect(names(all, "2027-03-15")).toEqual(["Gran's birthday 2027-03-20"]);
    expect(names(all, "2027-05-01")).toEqual([]);
  });
  it("one id for the whole month, another next year, and the Pi takes it as it is", () => {
    const [a] = birthdayCountdowns(all, "2027-03-01", []);
    expect(birthdayCountdowns(all, "2027-03-14", [])[0]!.id).toBe(a!.id);
    expect(birthdayCountdowns(all, "2028-03-01", [])[0]!.id).not.toBe(a!.id);
    expect(readCountdown({ ...a, added: "2027-03-01" })).toMatchObject({ name: "Mom's birthday", date: "2027-03-14", look: "birthday", added: "2027-03-01" });
  });
  it("one the family typed for the same person and day stands alone; anything else does not hide it", () => {
    const one: Birthdays = { Sam: { month: 3, day: 14 } };
    expect(names(one, "2027-03-02", [own("SAM's 10th birthday!", "2027-03-14")])).toEqual([]);
    expect(names(one, "2027-03-02", [own("Samantha's birthday", "2027-03-14")])).toHaveLength(1);
    expect(names(one, "2027-03-02", [own("Sam's birthday party", "2027-03-13")])).toHaveLength(1);
    expect(names(one, "2027-03-02", [own("Sam's recital", "2027-03-14", "show")])).toHaveLength(1);
  });
  it("a long name still fits a countdown", () => {
    const [c] = birthdayCountdowns({ "Maximiliana Alexandrina Rose": { month: 3, day: 14 } }, "2027-03-02", []);
    expect(Array.from(c!.name).length).toBeLessThanOrEqual(MAX_COUNTDOWN_NAME);
    expect(c!.name).toMatch(/^Maximiliana.*…'s birthday$/);
  });
  it("a key for an address does not hold the name", () => {
    expect(personKey("Gran")).toMatch(/^[0-9a-f]{16}$/);
    expect(personKey("Gran")).not.toBe(personKey("Mom"));
  });
});
