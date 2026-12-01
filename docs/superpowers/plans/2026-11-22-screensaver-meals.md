# Meals on the screensaver Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show today's still-ahead meals under the upcoming events on the screensaver, each dropping off at a settable time for its kind, with an on/off switch.

**Architecture:** Two new settings on the Pi (`screensaver.meals`, `mealTimes`), a pure selection and render function in `public/panel-render.mjs`, and wiring in `public/panel.mjs` that passes the household minute and settings when the box is drawn each minute. The meals already arrive in the week the page reads; no Worker or library change.

**Tech Stack:** TypeScript (Pi server, `src/settings.ts`), plain browser ES modules (`public/*.mjs`), vitest, jsdom (throwaway wiring check), Chrome via `puppeteer-core` (render check).

**Spec:** `docs/superpowers/specs/2026-11-22-screensaver-meals-design.md`

## Global Constraints
- Defaults: `screensaver.meals` true; `mealTimes` = `{ breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 }` (minutes after midnight).
- A meal time is a whole number from 15 to 1440 and a multiple of 15; anything else is refused (`invalid`).
- A meal is shown while the household minute is before its kind's time; at the time exactly it is gone (drop off, no dimming).
- Only kinds ticked in `calendarMeals`; meals of an unknown kind never show here.
- Only `data.today`'s meals; nothing from tomorrow.
- Meal names are escaped. No Worker, no library change. Every Settings switch path stays under the server's schema.

## Review Focus
- An older settings file with no `mealTimes` or no `screensaver.meals`: must read the defaults, not fall back to all defaults (Task 1 test).
- Events switched off, meals on: the box must still show the meals (today the whole box hides with events off) (Task 3 jsdom check, Task 2 test).
- Two dinners on one night: both lines show, in the page's order (Task 2 test).
- A minute exactly at a meal's time, and the minute before (Task 2 tests).
- Three events and three meals at Large text at 1920x1080: the box stays on screen and lines ellipsise, not wrap (Task 3 render check).

---

### Task 1: Settings: `screensaver.meals` and `mealTimes`

**Files:**
- Modify: `src/settings.ts` (the `Settings` type, `DEFAULTS`, `SCHEMA`)
- Test: `tests/settings.test.ts`

**Interfaces:**
- Produces: `Settings.screensaver.meals: boolean`; `Settings.mealTimes: { breakfast: number; lunch: number; snack: number; dinner: number }`.

- [ ] **Step 1: Write the failing tests** in `tests/settings.test.ts`:
  - `DEFAULTS.screensaver` equals `{ weather: true, clock: true, events: true, meals: true }` (update the existing assertion) and `DEFAULTS.mealTimes` equals `{ breakfast: 600, lunch: 840, snack: 1020, dinner: 1200 }`.
  - `applyPatch(DEFAULTS, { mealTimes: { dinner: 1215 } })` is ok and only `dinner` changes.
  - Refused (`{ ok: false, error: "invalid" }`): `{ mealTimes: { dinner: 1210 } }`, `{ mealTimes: { dinner: 0 } }`, `{ mealTimes: { dinner: 1455 } }`, `{ mealTimes: { brunch: 600 } }`, `{ screensaver: { meals: "yes" } }`.
  - A store loading a file that holds only `{ "screensaver": { "weather": false } }` reads `screensaver.meals` true and `mealTimes` at the defaults, with `weather` false.
- [ ] **Step 2:** `npx vitest run tests/settings.test.ts` — FAIL on the new assertions.
- [ ] **Step 3:** Add the type fields, defaults and schema rules. Add a check `quarter(min, max)`: whole number in range and `% 15 === 0`.
- [ ] **Step 4:** `npx vitest run tests/settings.test.ts` — PASS; then `npm run typecheck` passes (fix any fake settings objects in other tests the type now flags by adding the new fields).
- [ ] **Step 5:** Commit `Settings: screensaver meals switch and meal end times`.

### Task 2: Pick and render the meals

**Files:**
- Modify: `public/panel-render.mjs` (`renderUpcoming`, new `upcomingMeals`)
- Test: `tests/screensaver-meals.test.ts` (new)

**Interfaces:**
- Consumes: `mealsOn(meals, date, shown)`, `mealKind(meal)`, `mealMark(kind)`, `MEAL_KINDS`, `esc` (all in `panel-render.mjs`).
- Produces:
  - `upcomingMeals(data, minutes, shown, times) -> meal[]`: today's meals (`data.today`) of the kinds in `shown`, whose kind's time in `times` is greater than `minutes`, in `mealsOn` order. Empty for no data.
  - `renderUpcoming(data, now, opts = { events: true }) -> string`: `opts = { events: boolean, meals: boolean, minutes: number, shown: MealKinds, times: MealTimes }`. Event lines as today when `opts.events`; then, when `opts.meals`, one line per meal: `<div class="up up-meal" style="--c:${kind.color}">${mealMark(kind)}<span class="up-time">${kind.label}</span><span class="up-title">${esc(meal.title)}</span></div>`. Called with only `(data, now)` it returns exactly what it does today (events only).

- [ ] **Step 1: Write the failing tests** (data: today `2026-11-22`, meals Breakfast "Eggs", Lunch "Wraps", Dinner "Pulled pork", Dinner "Tacos", Snack "Fruit", one with category `"Brunch"`, one Dinner on `2026-11-23`; shown all four; times the defaults):
  - at minute 599: Eggs, Wraps, Pulled pork, Tacos, Fruit (calendar order, both dinners, no Brunch, nothing from the 23rd).
  - at 600: Eggs gone; at 1019: Fruit still there; at 1020: Fruit gone; at 1199: both dinners; at 1200: empty.
  - `shown = { dinner: true }` at 700: only the two dinners.
  - `times.dinner = 1260` at 1230: both dinners.
  - `renderUpcoming(data, now, { events: false, meals: true, ... })` holds no event line and a `class="up up-meal"` line whose title `<b>x</b>` comes out escaped.
  - `renderUpcoming(data, now)` equals the output before the change for the same events (pin with one event fixture).
- [ ] **Step 2:** `npx vitest run tests/screensaver-meals.test.ts` — FAIL (`upcomingMeals` not exported).
- [ ] **Step 3:** Implement both in `public/panel-render.mjs`.
- [ ] **Step 4:** Run the test file — PASS; mutation-check per the project rules (known catch first: comparison `<` changed to `<=`; then dropped `shown` filter; dropped escaping; meals rendered with `opts.meals` false). Restore from the saved copy and `cmp`.
- [ ] **Step 5:** Commit `Screensaver: pick and draw today's meals still ahead`.

### Task 3: Wire it in, the Settings screen, and the box

**Files:**
- Modify: `public/panel.mjs` (`drawUpcoming`)
- Modify: `public/panel-render.mjs` (`renderSettings`)
- Modify: `public/panel.css` (`.up-meal`, the `no-events` rule)
- Test: `tests/screensaver-meals.test.ts` (settings render), plus the throwaway jsdom and Chrome checks

**Interfaces:**
- Consumes: Task 1 settings; Task 2 `renderUpcoming(data, now, opts)`; `localNow()` in `panel.mjs` (`{ today, minutes }` in the household zone).

- [ ] **Step 1: Write the failing tests:** `renderSettings(DEFAULTS_LIKE, status)` holds a "Meals" switch `data-set="screensaver.meals"` right after "Upcoming events", and a "Meal times" section with four steppers `data-step="mealTimes.<kind>"`, `data-by="15"`/`"-15"`, `data-min="15"`, `data-max="1440"`, labelled with `minutesLabel` (Dinner shows `8:00 PM`), in the order Breakfast, Lunch, Snack, Dinner.
- [ ] **Step 2:** Run — FAIL.
- [ ] **Step 3:** In `renderSettings`, add the switch row and a section `<h2>Meal times</h2>` with hint "when a meal leaves the screensaver" using the existing `stepper` (no new handler: `data-step` already clamps to min and max). In `drawUpcoming`, pass `{ events: s.screensaver.events, meals: s.screensaver.meals !== false, minutes: localNow().minutes, shown: s.calendarMeals, times: s.mealTimes }`. In `panel.css`, drop `body.no-events #upnext` from the hide rule (the events switch is now applied in `renderUpcoming`; `#upnext:empty` still hides an empty box), and give `.up-meal` the mark sized like the calendar's meals line, same row height as `.up`.
- [ ] **Step 4:** Run the test file and the full suite — PASS. jsdom wiring check against the real page (fake Pi server, a week with two events and two meals today, settings with events off): the box shows the meals only; switching events on shows both; changing `mealTimes.dinner` through the stepper posts `{ mealTimes: { dinner: 1215 } }`. Chrome render at 1920x1080, screensaver mode, three events and three meals, Medium and Large: the box sits inside the screen and long names ellipsise. Look at the screenshots.
- [ ] **Step 5:** Commit `Screensaver: meals under upcoming events, with a switch and meal times`.

### Task 4: Docs and full checks

**Files:**
- Modify: `README.md` (the Settings list, if it lists screensaver switches)
- Project docs (not in the repo): newest build log, `current-state.md`, lessons if one is learned.

- [ ] **Step 1:** `npm run typecheck`, `npm test`, `npm run build` all pass after the last edit, docs included.
- [ ] **Step 2:** Commit `Docs: meals on the screensaver` and hand the branch to David to push.
