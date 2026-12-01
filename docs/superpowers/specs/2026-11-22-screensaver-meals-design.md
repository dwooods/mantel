# Meals on the screensaver (design, 2026-11-22)

Approved by David in chat, 2026-11-22. Short design (a small change).

## Why
The screensaver (slideshow) is what the wall shows most of the day. It already shows today's upcoming events in the bottom-right box; David wants the day's meals there too, so the family sees what is planned without waking the calendar.

## What
- Under the upcoming events, today's meals that are still ahead, one line each: the kind's icon, the kind, the meal's name. In the calendar's order (Breakfast, Lunch, Dinner, Snack, as `MEAL_KINDS`).
- Only the meal kinds already ticked for the calendar (`calendarMeals`).
- A meal drops off (disappears, no dimming) at its kind's end time. Defaults: Breakfast 10:00 AM, Lunch 2:00 PM, Snack 5:00 PM, Dinner 8:00 PM. Times are the household's wall clock.
- Nothing after the last meal: no tomorrow's meals.
- Not a touch target: a tap still only wakes the wall.

## Settings (on the Pi, with the others)
- `screensaver.meals`: on by default, a switch next to Weather, Clock and Events (David's rule: every feature can be turned off).
- `mealTimes: { breakfast, lunch, snack, dinner }` in minutes after midnight, defaults 600, 840, 1020, 1200. Steps of 15 minutes with − and +, like the sleep times. The server refuses a value outside 15 to 1440 or not a multiple of 15. An older settings file without them reads the defaults.
- The times feed only the screensaver for now; the calendar's meals line does not change.

## Approaches
- **Fixed end time per kind, settable (chosen, David):** predictable, same idea as dimming past events.
- All of today's meals all day: rejected; at 4 PM it still shows breakfast.
- Dinner only: rejected; misses school-break lunches.

## Constraints
- Meal names are untrusted text: escaped.
- Wall-only change: the meals are already in the week the page reads. No Worker, no library change.
- The box must still fit at 1920x1080 with three events and three meals.

## Left to the builder
Exact markup and spacing; how the switch and times sit in the Settings screen, following its existing patterns.
