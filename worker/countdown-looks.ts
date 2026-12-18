// The countdown looks on their own, with no imports, so the Pi's tests can hold the wall's copies against this one.
/**
 * Every look the phones offer (David, 2026-12-17: "make a dropdown list"): the icon, its name in the list, the colour
 * today's tile takes on the day, how the reveal celebrates, and whether the reveal says "It's <name>!" (holidays and
 * the like) or "Today: <name>!". The name is always the family's own; the look only picks the icon. Plain never
 * celebrates. The wall keeps the same table in public/panel-render.mjs and src/countdowns.ts (a test holds them equal).
 * Keys are stored: never rename one.
 */
export const LOOK_TABLE = [
  { key: "christmas", emoji: "\u{1F384}", name: "Christmas", tone: "green", effect: "snow", its: true, group: "Holidays" },
  { key: "newyear", emoji: "\u{1F942}", name: "New Year", tone: "gold", effect: "fireworks", its: true, group: "Holidays" },
  { key: "july4", emoji: "\u{1F386}", name: "4th of July", tone: "red", effect: "fireworks", its: true, group: "Holidays" },
  { key: "halloween", emoji: "\u{1F383}", name: "Halloween", tone: "orange", effect: "confetti", its: true, group: "Holidays" },
  { key: "thanksgiving", emoji: "\u{1F983}", name: "Thanksgiving", tone: "orange", effect: "confetti", its: true, group: "Holidays" },
  { key: "easter", emoji: "\u{1F423}", name: "Easter", tone: "teal", effect: "confetti", its: true, group: "Holidays" },
  { key: "valentines", emoji: "\u2764\uFE0F", name: "Valentine's Day", tone: "pink", effect: "confetti", its: true, group: "Holidays" },
  { key: "stpatricks", emoji: "\u2618\uFE0F", name: "St. Patrick's Day", tone: "green", effect: "confetti", its: true, group: "Holidays" },
  { key: "hanukkah", emoji: "\u{1F54E}", name: "Hanukkah", tone: "blue", effect: "snow", its: true, group: "Holidays" },
  { key: "lunarnewyear", emoji: "\u{1F9E7}", name: "Lunar New Year", tone: "red", effect: "fireworks", its: true, group: "Holidays" },
  { key: "diwali", emoji: "\u{1FA94}", name: "Diwali", tone: "gold", effect: "fireworks", its: true, group: "Holidays" },
  { key: "birthday", emoji: "\u{1F382}", name: "Birthday", tone: "pink", effect: "confetti", its: true, group: "Family" },
  { key: "graduation", emoji: "\u{1F393}", name: "Graduation", tone: "blue", effect: "confetti", its: true, group: "Family" },
  { key: "baby", emoji: "\u{1F476}", name: "Baby", tone: "teal", effect: "confetti", its: false, group: "Family" },
  { key: "wedding", emoji: "\u{1F48D}", name: "Wedding", tone: "purple", effect: "confetti", its: true, group: "Family" },
  { key: "anniversary", emoji: "\u{1F495}", name: "Anniversary", tone: "pink", effect: "confetti", its: true, group: "Family" },
  { key: "retirement", emoji: "\u{1F305}", name: "Retirement", tone: "orange", effect: "confetti", its: false, group: "Family" },
  { key: "pet", emoji: "\u{1F436}", name: "New pet", tone: "teal", effect: "confetti", its: false, group: "Family" },
  { key: "moving", emoji: "\u{1F4E6}", name: "Moving day", tone: "orange", effect: "confetti", its: false, group: "Family" },
  { key: "visitors", emoji: "\u{1F9F3}", name: "Visitors", tone: "purple", effect: "confetti", its: false, group: "Family" },
  { key: "schoolstart", emoji: "\u{1F392}", name: "First day of school", tone: "blue", effect: "confetti", its: false, group: "School" },
  { key: "summer", emoji: "\u{1F3D6}\uFE0F", name: "Summer break", tone: "gold", effect: "confetti", its: false, group: "School" },
  { key: "trip", emoji: "\u2708\uFE0F", name: "Trip", tone: "blue", effect: "confetti", its: false, group: "Outings" },
  { key: "vacation", emoji: "\u{1F3DD}\uFE0F", name: "Vacation", tone: "teal", effect: "confetti", its: false, group: "Outings" },
  { key: "camping", emoji: "\u26FA", name: "Camping", tone: "green", effect: "confetti", its: false, group: "Outings" },
  { key: "ski", emoji: "\u26F7\uFE0F", name: "Ski trip", tone: "blue", effect: "snow", its: false, group: "Outings" },
  { key: "themepark", emoji: "\u{1F3A2}", name: "Theme park", tone: "purple", effect: "confetti", its: false, group: "Outings" },
  { key: "show", emoji: "\u{1F39F}\uFE0F", name: "Concert or show", tone: "purple", effect: "confetti", its: false, group: "Outings" },
  { key: "gameday", emoji: "\u{1F3C8}", name: "Game day", tone: "green", effect: "confetti", its: false, group: "Outings" },
  { key: "party", emoji: "\u{1F389}", name: "Party", tone: "purple", effect: "confetti", its: false, group: "Other" },
  { key: "celebration", emoji: "\u{1F38A}", name: "Celebration", tone: "gold", effect: "confetti", its: false, group: "Other" },
  { key: "plain", emoji: "\u{1F4C5}", name: "Plain", tone: "none", effect: "none", its: false, group: "Other" },
] as const;
export type Look = (typeof LOOK_TABLE)[number]["key"];
export const LOOKS: readonly Look[] = LOOK_TABLE.map((l) => l.key);
export const LOOK_EMOJI = Object.fromEntries(LOOK_TABLE.map((l) => [l.key, l.emoji])) as Record<Look, string>;
export const LOOK_NAME = Object.fromEntries(LOOK_TABLE.map((l) => [l.key, l.name])) as Record<Look, string>;
/** The dropdown's groups, in order. */
export const LOOK_GROUPS = ["Holidays", "Family", "School", "Outings", "Other"] as const;
