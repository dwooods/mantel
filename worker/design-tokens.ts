/**
 * The phone site's design tokens (David's brief, 2026-12-22): every colour, size, space, corner and shadow a page may
 * use, as CSS variables, light and dark. Pages use the names, never a value of their own, so one change here reaches
 * every page and dark mode needs no rule of its own anywhere else.
 *
 * The look: warm paper and charcoal ink, one blue-green for what can be tapped, and amber only for "now" and "next"
 * (today's date, the next event, tonight's dinner). People's own Skylight colours do the rest, as on the wall.
 *
 * Kept true by tests/design-tokens.test.ts, which works the contrast out from these values: text at 4.5 to 1 or more
 * on every ground it sits on, control edges and symbols at 3 to 1, in both modes.
 */
export const LIGHT = {
  paper: "#f7f4ec", // the page
  card: "#fffdf8", // a surface on the page
  sunk: "#eee9dd", // a quiet fill: a selected tab, a track
  line: "#ddd6c7", // a hairline between things; never the only sign of a control
  edge: "#84816f", // the outline of a field, chip or quiet button
  ink: "#20292b",
  soft: "#535e60", // second-level text
  accent: "#1f5a66", // links, icons and text that can be tapped
  fill: "#1f5a66", // a filled control
  "on-fill": "#ffffff",
  deep: "#173f48", // the one dark block: what is next
  "on-deep": "#ffffff",
  "on-deep-soft": "#d3e2e4",
  flame: "#f2b04a", // now, next, tonight
  "on-flame": "#2a1c00",
  "flame-ink": "#7a4a00", // amber as text
  "flame-wash": "#fbeccb", // a note
  bad: "#9b1c1c",
  "bad-fill": "#9b1c1c",
  "bad-wash": "#fae6e1",
  ok: "#27704a",
  "ok-fill": "#27704a",
} as const;

export const DARK: Record<keyof typeof LIGHT, string> = {
  paper: "#141a1b",
  card: "#1e2628",
  sunk: "#2a3436",
  line: "#354143",
  edge: "#839093",
  ink: "#eef0ea",
  soft: "#b0b9b8",
  accent: "#8fc9d3",
  fill: "#2b7180",
  "on-fill": "#ffffff",
  deep: "#1a4852",
  "on-deep": "#ffffff",
  "on-deep-soft": "#d3e2e4",
  flame: "#f2b04a",
  "on-flame": "#2a1c00",
  "flame-ink": "#f4c274",
  "flame-wash": "#3a2f1b",
  bad: "#ffa69b",
  "bad-fill": "#b2352b",
  "bad-wash": "#41231f",
  ok: "#74c596",
  "ok-fill": "#2b7a51",
};

/** Sizes that do not change with the mode. Text: five sizes, none under 13 px (a tab's name). */
const FIXED = {
  "t-title": "1.75rem",
  "t-head": "1.1875rem",
  "t-body": "1.0625rem",
  "t-small": ".9375rem",
  "t-tab": ".8125rem",
  s1: ".25rem",
  s2: ".5rem",
  s3: ".75rem",
  s4: "1rem",
  s5: "1.5rem",
  s6: "2rem",
  tap: "2.75rem", // 44 px, the least a finger gets
  "r-s": ".5rem",
  "r-m": ".875rem",
  "r-l": "1.375rem",
  lift: "0 .25rem .9rem rgb(20 30 32/.28)",
};

const vars = (t: Record<string, string>): string => Object.entries(t).map(([k, v]) => `--${k}:${v}`).join(";");

export const TOKENS =
  `:root{color-scheme:light dark;${vars(LIGHT)};${vars(FIXED)}}` + `@media (prefers-color-scheme:dark){:root{${vars(DARK)}}}`;
