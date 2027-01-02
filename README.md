# Mantel

> **Unofficial. Not affiliated with, endorsed by or supported by Skylight.** Mantel reads and writes a Skylight account through [`@davidwoods/skylight-mcp`](https://www.npmjs.com/package/@davidwoods/skylight-mcp), a reverse-engineered client for Skylight's private, undocumented API. It can stop working without notice whenever Skylight changes that API.
>
> **Terms risk.** Skylight's terms of service bar access other than through its publicly supported interfaces (section 5.4) and let Skylight end the service without cause (section 16). Using Mantel with your account may break those terms, and the risk is yours. Mantel does not disguise its traffic and keeps its calls to Skylight few.
>
> **A reference, not a product.** It was built for one family. Meal times, meal names and some behaviour are still hard-coded, and there is no installer and no support. Read it and borrow from it, but expect to change things to use it yourself.

Mantel is a family calendar and photo display. This package is the display itself, built to run on a Raspberry Pi kiosk: a main panel (week calendar with dinners, meals, a photo grid, settings) and a photo slideshow that takes over when nobody is using it. It serves a folder of photos on localhost. The calendar comes from Mantel's own Worker (`worker/`), read with a Cloudflare Access service token; the Pi never holds a Skylight or Google credential.

Part of a larger plan (calendar, meals and recipes, events) tracked in the build log.

## Build your own

Parts, accounts, the Worker, the Pi and every optional feature, in order, with a link for each step: [docs/setup.md](docs/setup.md).

### With or without Skylight

`npm run setup` asks "Do you have Skylight?" first, writes `wrangler.local.jsonc` for your answer and lists what to do
next. It asks for no password or key, and never changes a `wrangler.local.jsonc` that is already there.

| | With Skylight | Without Skylight |
|---|---|---|
| Events | Skylight | Google Calendar |
| Repeating events | Added on Mantel or the phone | Shown, but added and changed in Google Calendar |
| Meals | Skylight | Kept in Mantel only |
| People | Skylight's | The names you type in setup |
| Chores and subscribed calendars | Skylight | Not available |
| What you need | A Skylight account and its frame ID | A Google Cloud service account, and each calendar shared with it |

Steps for each: [docs/setup.md, step 5](docs/setup.md#5-skylight-or-google-calendar). The path without Skylight is tested
against a fake Google only; no real household has run it yet.

## Run it

Needs Node 22.12 or newer (the Worker build tool, wrangler, requires it).

```sh
npm install
npm run build
SCREENSAVER_MEDIA_DIR=/path/to/media npm start
# open http://127.0.0.1:8787
```

## Demo mode

For screen recordings with no household data: `npm run demo:wall` serves the real Mantel page at
<http://127.0.0.1:8787/> with a made-up family, and `npm run demo:phone` runs the real phone site at
<http://127.0.0.1:8789/> against a fake Skylight. Nothing is deployed and no real account is touched. Clips, settings
(`DEMO_DATE` for holiday themes) and what is not real: [docs/demo.md](docs/demo.md).

## Settings

Two kinds. What a person changes on the screen (Settings in the left rail) is kept in a small file on the Pi. What only the owner sets, such as folders, the weather location and the calendar credential, is environment variables, so nothing personal is ever committed.

### On the screen

| Setting | Default | Meaning |
|---|---|---|
| What the screensaver shows | always | Weather, time and date, upcoming events, and today's meals still ahead (only the kinds shown on the calendar) in the corner over the slideshow. No switches since 2026-12-09; Weather and Meals still follow Sections |
| Meal times | Breakfast 10:00 AM, Lunch 2:00 PM, Snack 5:00 PM, Dinner 8:00 PM | When each kind leaves the screensaver; quarter-hour steps |
| Screensaver: start after | 5 minutes | With no touch, the slideshow starts. One of 1, 2, 5, 10, 15, 30 minutes or 1 hour |
| Sleep | on, 8:00 PM to 6:30 AM (ends as the first weekday calendar time starts, 2026-12-09) | The screen turns off (backlight off) once nobody has touched it for the idle time; a touch wakes it until it is idle again. Needs the screen service on the Pi; without it the screen goes black with the backlight on |
| Sleep: calendar instead of screensaver | Weekdays 6:30 to 8:30 AM and 4:00 to 7:00 PM; weekends 7:30 to 10:00 AM and 5:00 to 7:00 PM | Times when the calendar shows by itself instead of the slideshow, each on the days picked (Mon to Sun), at most 8. None until **+ Add a time**. Sleep wins: a time inside sleep hours stays dark, and the page says which part. A settings file from before 2026-12-09 (weekday and weekend lists) is read as these times, weekday ones on Monday to Friday and weekend ones on Saturday and Sunday |
| Slideshow: order, position, blur, seconds | shuffle, fit, on, 10 | Oldest first or shuffled; fit or fill the screen |
| Calendar: week starts on, dim past events, shade weekends | Sunday, on, off | Display choices |
| Meals on the calendar | dinner only | Which of breakfast, lunch, dinner and snack show on the day tiles |
| Meals view filter | all four | Which kinds the Meals view lists. Each kind has a fixed colour |
| Text size | medium | Small, medium or large, for the panel and the corner |
| Holiday themes | on | By date, on Calendar, Meals, Apps, House and Photos (and Weather, below): three emoji in the side rail's empty middle and a pale tint behind the cards, for Thanksgiving, Christmas, New Year, Valentine's, St. Patrick's, Easter, July 4th and Halloween (each for a few days up to its date), plus a drawn border along the bottom edge (a vine, garland or bunting) and a small drawn scene in the bottom corners (both corners in Month; the right one only in Week and on Meals, over the Next week box's empty bottom). The scenes are 8.5em wide (2026-12-01, was 15.5em) so in Month they take about a third of the corner day at most, below its number. They sit under any sheet. After each draw the page hides a scene that would cover a card for that draw, as on a full Next week box at Large. `scripts/header-wiring.mjs` checks this in Chrome. **On Apps** (2026-12-03) it is the same as on Calendar, and a scene that would sit on an app tile is hidden (`scripts/apps-wiring.mjs`). **On Weather** (2026-12-03) the theme does not tint or edge the screen; instead every sun and moon icon there gets the holiday's touch (a Santa hat for Christmas, a party hat for New Year, a witch's hat for Halloween, a small heart, clover, egg, star or leaf for the others; clouds, rain and snow stay plain), and on the holiday itself (Christmas Day, New Year's Day, Valentine's Day, St. Patrick's Day, Easter Sunday, July 4th, Thanksgiving, Halloween) a wide drawn scene fills the room under the detail tiles: Santa's sleigh and reindeer on December 25th, fireworks on July 4th, a turkey, a heart, a bunny and so on. The scene never covers a card; at Large there is no room for it, so it is not seen. `scripts/weather-holiday-wiring.mjs` checks this in Chrome. **The bottom-right scene always shows** (2026-12-08: the tree at the bottom right on Calendar): instead of hiding it, the list under it makes room. In Week the Next week box's rows end above it (what no longer fits goes into its "+N more"; about one row fewer at Large); in Month the scenes are 7em and the last day's events end above the tree, keeping its dinner and "+N more" line (only where even those would not fit, a six-week month at Large with a busy last day, does it hide for that draw). **On House and Photos** (2026-12-08) the theme is as on Calendar: on House the light tiles stop above the scenes; on Photos a page whose last row would reach the tree leaves that row's last place empty, and that photo moves to the next page. The left scene still hides wherever it would cover something. `scripts/holiday-theme-wiring.mjs` checks every themed screen at Small, Medium and Large in Chrome. **The rail's three emoji show on every screen** (2026-12-04), Weather, Photos, House and Settings included, while the tint, border and scenes stay on Calendar, Meals, Apps, House and Photos; between holidays the rail shows the season's art instead (winter, spring, summer, fall by month: December to February is winter), so it is never bare. The same Holiday themes switch turns both off. The rail emoji are drawn by the Pi's Noto Color Emoji font (`fonts-noto-color-emoji`); the border and scenes are original drawings made by `scripts/holiday-art.py` into `public/themes/` |

The Settings screen has four tabs: Display, Calendar, Meals and General (2026-12-09; before, six). **Display** comes first and holds everything that changes what the screen shows, in three columns: Sleep (a switch, From, Until, and under it the calendar's times, one line each that opens a small sheet with the time, the days and Remove; a line under them says which part of a time sleep keeps dark), then Screensaver (its start) and Slideshow, then Sections and Text (size and holiday themes). **General** holds Home, Wi-Fi, Alerts and sounds, and Status; Status says in plain words how the calendar is ("Up to date, read at 7:06 AM", 2026-12-01) with a **Check now** button beside it, which asks the Pi for a fresh read, at most once in 30 seconds however often it is tapped. Settings always opens on Display, and leaving Settings and coming back does too. Every on/off setting is a switch (2026-12-24; a tap anywhere on its row flips it), and the tabs, Text size, the screensaver's start and Week / Month are one joined control with the choice filled in (2026-12-01, one look for every "pick one"); lists to pick from (people, meal kinds, Meals' Show, a calendar time's days) are chips. **Sections** (2026-12-03; on Display since 2026-12-09) has a switch for each of Meals, Weather, Photos, House and Apps, for a household without those connections; all are on by default, and Calendar and Settings always show. Off takes the section off the rail and off the rest of Mantel: with Meals off the Pi sends no meal in `/api/week` (calendar days, the screensaver and day sheets show none) and the Meals tab goes; with Weather off the Pi's weather reads stop and no weather shows anywhere; House off stops its checks of `/api/control`; Photos off hides only the Photos screen, and the slideshow keeps running; Apps off hides the Apps screen. A screen being shown when its section goes off returns to Calendar. House still hides itself until a thermostat or light is set up. The Worker still reads meals with the week; only the Pi's hand-over drops them. `scripts/sections-wiring.mjs` checks the rail in jsdom. `scripts/settings-wiring.mjs` runs the real page in jsdom against a fake Pi to check the tabs and the controls inside them are wired (not part of `npm test`; it needs `npm i --no-save jsdom`; esbuild comes with vite).

They are saved in `MANTEL_SETTINGS_FILE`. A change is refused unless it comes from the display's own page (the browser's `Origin` must match and the body must be JSON), and only known settings with allowed values are stored.

### Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `SCREENSAVER_MEDIA_DIR` | required | Folder of photos and videos, scanned recursively |
| `SCREENSAVER_HOST` | `127.0.0.1` | Bind address. Leave on loopback for a kiosk |
| `SCREENSAVER_PORT` | `8787` | Port |
| `SCREENSAVER_ALLOWED_HOSTS` | none | Extra Host names accepted (for a LAN preview, e.g. `pi.local`) |
| `SCREENSAVER_PHOTO_SECONDS` | `12` | Seconds per photo if the panel never loads (the on-screen setting wins) |
| `SCREENSAVER_VIDEO_MAX_SECONDS` | `60` | Cut a video off after this long |
| `SCREENSAVER_RESCAN_SECONDS` | `600` | How often the folder is rescanned |
| `SCREENSAVER_QUIET_FROM` / `_TO` | off | `HH:MM` window (24h, may cross midnight) when the picture dims |
| `SCREENSAVER_QUIET_BRIGHTNESS` | `0.25` | Dim level inside the quiet window |
| `MANTEL_SETTINGS_FILE` | none | Absolute path of the `.json` file that keeps on-screen settings. Unset, they last until the next restart |
| `MANTEL_WORKER_URL` | off | `https://host` of Mantel's Worker, nothing after the host |
| `MANTEL_ACCESS_CLIENT_ID` / `_SECRET` | off | The Cloudflare Access service token for the Pi. All three or none. Keep them in a root-only file on the Pi, never in the repo |
| `MANTEL_UPLOAD_PORT` | off | Port (1024-65535) for adding photos from a phone on the home network; see "Photos from a phone". Unset, there is no upload listener at all |
| `MANTEL_USB_ROOT` | off | Absolute folder whose direct subfolders are USB sticks (`/media` on the Pi); see "Photos from a USB stick". Unset, there is no USB step and every `/api/usb/*` route answers 404 |
| `MANTEL_LINK_SITES` | off | Absolute path of Mantel's link allowlist (`/etc/mantel/link-sites.json` on the Pi); see "Links in meals". Read by both the Pi server and the screen service. Unset, missing or unreadable: no link in a meal opens |
| `MANTEL_APPS` | off | Absolute path of the Apps file (`/etc/mantel/apps.json` on the Pi); see "Apps: YouTube, Plex and music". Read by both the Pi server and the screen service. Unset, missing or unreadable: Apps says there are no apps |
| `MANTEL_WIFI` | off | `on` shows Wi-Fi in Settings > General, to change the network Mantel is on; see "Wi-Fi on Mantel". Needs the polkit rule in `deploy/pi/`. Unset, there is no Wi-Fi line and every `/api/wifi*` route answers 404 |
| `MANTEL_TEST_SYSTEM` | off | `on` for a second Mantel beside the main one, such as a test PC: it sends no health report, leaves the phone's volume buttons and the photos added on phones to the main one, and works as usual otherwise. Any other value stops the start. See [docs/linux-pc.md, 5a](docs/linux-pc.md#5a-a-second-mantel-beside-the-pi) |
| `WEATHER_LAT` / `WEATHER_LON` | off | Where to read the weather for until a Home is picked on Mantel (decimal degrees, both or neither). Two decimals is enough |

## The panel

The page opens on the panel: a left rail (Calendar, Meals, Weather, Photos, Apps, then Settings and Sleep at the bottom), a header with the date, time and weather (on the Weather screen only the date and time, since its "now" card shows the weather; 2026-12-03), and one view.

**Portrait** (David, 2026-12-18): with the screen turned on its mount (Settings > Display > "Which way the screen stands"), the layout follows the screen's real shape through CSS (`@media (orientation: portrait)`), so a desktop window or the demo at 1080x1920 shows it too. Sizes are in `vmin`, so type and touch targets keep landscape's pixel sizes. The rail becomes a tab bar along the bottom (its holiday art is left out there); the header takes two rows (date, time and weather; then the chips, the bar and + Add, in the same place on every screen); Week is one tall list of the seven days and Next week, where a day that is over shrinks to its own rows; Meals has this week above next; Weather stacks the weather now over the hours; House has one thermostat to a row; on the screensaver the corner card and Up next are wider. Today's notes sit at the right end of its row, under its dinner. `scripts/portrait-wiring.mjs` checks this in Chrome at Small, Medium and Large (not part of `npm test`). Settings > Display has two columns with Screen and text across the bottom; the doorbell sheet is the whole width with a square picture box; Daily word puts the keyboard under the board. Apps, the other games, Polls, Timers and the other sheets fit as they are (checked by `scripts/portrait-wiring.mjs` and `SHEET_FIT_PORTRAIT=1 node scripts/sheet-fit.mjs`). The link viewer's window is 1080x1800 in portrait: the screen service rewrites the window rule's size in labwc's `rc.xml` with the touch matrix, so a viewer already open keeps its old size until it is opened again.

- **Calendar:** one week at a time, starting Sunday, Monday or Today (a rolling week: today and the next six days, set in Settings), plus a tile for the week after. On a Sunday or Monday week, once every day in the top row is over, that row shrinks to fit its compact rows (up to 42% of the height) and the days still to come get the rest. Swipe left or right (a mouse drag works over Raspberry Pi Connect), press the arrow keys, or use the ‹ › buttons above the week to move, from four weeks back to 52 forward (a year; David, 2026-11-21; was eight); tapping the week's dates opens a month calendar (David, 2026-11-21) where a tap on any day in that range jumps to its week (the week on screen is shaded, today outlined, days outside the range greyed, Close or a second tap on the dates shuts it); **Today** returns to this week, and so does leaving the panel alone. This week and next come from the five-minute reading; any other week is read from the Worker when you move to it (`GET /api/week/at?offset=N` on the Pi) and kept for five minutes, or until a change is made from Mantel; the page forgets weeks older than that as it reads new ones, so a year of browsing does not pile up in memory. Each event is a card with its title, time range and the people's initials, filled with the person's colour and split when there are several (people and calendar labels alike, as on Skylight: a feed event with a person is two colours, a holiday is its label's colour); events on Mantel's own Google calendar take the colour Skylight gives its copy (the calendar's label) once Skylight has synced it, and a fixed colour until then. All-day events come first, then the meals switched on for the calendar, then the timed events. A day that does not fit first turns its later events into one-line rows (title, time and initials, in the person's colour), the latest first, keeping the first one a full card, and only then says "+N more" (2026-12-02; before, a busy day showed three cards and "+4 more" over empty space). Today first hides what is already over, earliest first, and says so: "+2 earlier" at the top when only those are hidden, "+1 earlier · +3 more" at the bottom when later ones are hidden too (2026-12-01; before, the earlier ones were counted in "+N more", which read as later ones).
- **Look (design review, 2026-11-18, scored against the Project's design rubric):** one bundled font, Atkinson Hyperlegible (SIL OFL 1.1, licence in `public/fonts/OFL.txt`), served by the Pi so the screen shows the designed face. At Medium on a 1080p screen event titles are about 24px, times 20px and initials 18px. The screensaver corner (clock, date, weather, what is next) uses the same font since 2026-12-02 (the clock and date were Georgia, which the Pi does not have), and its times read "4:30 PM" as the rest of Mantel does. A card is filled with its first person's colour; a second colour (another person, or a label such as a school) is a stripe on the left edge, never half the card. Today stands out: a stronger tint, a thicker outline and the date in the accent (the same marker as the month view's; the "Today" tag went 2026-12-01, one marker is enough), and today's dinner in full ink. A day with no events says "Nothing planned", the words Meals uses. A thick red line with the time on it (in the household's zone, redrawn on the minute so it matches the header clock) marks the first event still to come; when nothing is left today, the same line and time sit under the day's events, above the dinner. Each day has three bands: all-day events as thin strips under the date (two at most, then "+N all day"), timed events in the middle (the only band that grows, and the only one "+N more" counts), and the meals switched on for the calendar pinned at the bottom, on at most two lines, each meal marked by a small drawn icon in its kind's colour (a cup for breakfast, a burger for lunch, an apple for a snack, a knife and fork for dinner; each carries its name for a screen reader): today shows the next meal by the household's clock (breakfast until 10:00, lunch until 2:00, snack until 4:30) and then dinner; every other day shows dinner, or its first planned meal when no dinner is planned. When more meals are planned than show (on today, counting only those still to come), "+N meals" ends the top meal line (so dinner keeps the whole width); tapping a day's meals opens a meal sheet over the calendar: one meal shows its details at once (name, kind with its icon, the day, how it repeats in words ("Every Monday and Thursday, until Feb 23, 2027", or just "Repeats" for a rule the library cannot describe), "For" and the people it is for, then its Instructions and Note as typed in Skylight); several are listed in the day's order and a tap opens one, with Back to the list and Close to the calendar. Instructions and Note are text a person wrote: escaped, shown with their line breaks, capped at 5,000 characters, and a link in them stays plain text (never tappable, so the kiosk cannot be sent to another site); a long recipe scrolls inside the sheet. Once the sheet is open, the day's meals are read fresh from the Worker (`GET /api/meals/day` on the Pi); when that read names the meal once, Edit and Delete appear. Edit changes the name (on-screen keyboard), the kind (four chips with their icons) and who it is for; a repeating meal first asks which days (Only this day, This day and every later one, Every day), then a preview shows what changes before Save. Delete on a repeating meal asks which days too, then confirms with what will go. Instructions, notes and moving a meal to another day are not offered from Mantel. A meal with instructions or a note opens in a wide sheet so the text fits without scrolling. On the Meals screen, tapping a meal opens the same sheet at that meal's details (Back shows the day's meals). "+ Add" in the header on the Meals screen (the same button, in the same place, as the calendar's "+ Add", 2026-11-24), and "Add a meal" on the meal sheet, open a form: the name (on-screen keyboard), the day (− and + move one day; tapping the day opens a month to pick any day from today on, 2026-11-22), the kind, who it is for, and how it repeats. Repeats is one line beside the name, in the same place whether or not the keyboard is up, reading as the rule in words ("Every Tuesday, until Jan 24, 2027 ›" or "Doesn't repeat ›"); tapping it opens a Repeats step of its own with Back, in Skylight's order and words (2026-11-24): Repeats Off or On (On starts weekly), Every 1 to 99 with Day, Week, Month or Year, On (weekdays for weeks, with the first day's weekday fixed on; the date or the nth weekday for months), Repeats until, and the rule in words at the bottom. Daily and weekly must end: the end starts 2 months after the first day and can be moved up to a year after it, from its own calendar step inside Repeats. Monthly may have an end or "No end"; yearly has no end. There is no count of times (David, 2026-11-20/21 and 2026-11-24). Back from Repeats returns to the form as it was, keyboard included. The keyboard shows while the name is being typed; tapping anything else on the form puts it away. Day and Kind share a row. The form and Preview fit a 1080p screen at every text size with up to 12 people, without scrolling (2026-11-22; at Large it was 126 px over, so Preview was below the screen): when a sheet would be taller than the screen its keyboard gives up height first (keys from 2.7em down to 2.1em, 2026-11-25), and the add-event form gets the same. `scripts/sheet-fit.mjs` checks this in Chrome (not part of `npm test`; it needs `puppeteer-core` and Chrome, see the file). A preview shows what will be added before Add: for a repeat, the rule in words, the library's first five dates and last date, and, when the rule skips months, "In the first year, no meal in ..." (the library only looks at the first year). Events that are over shrink to one line on a lighter fill (title and time, no badges), in dark text that keeps 4.5:1 contrast; a past day is marked by its quieter name, not by fading the whole card (fading stacked and took past rows under 4.5:1). No day is cut by a row count: after drawing, the page measures each day (margins included, so the card under the now line is never cut at the bottom); if its cards do not fit, today hides what is over first, then later events become one-line rows, and only then are the last ones hidden behind "+N more", so no card is ever cut in half; a day with no meal shown has room for more events. The week bar is in the header: ‹, the dates as a short range ("Nov 15 – 21", "Nov 29 – Dec 5", a button that opens the month calendar) and › as one joined control, then Today when away from this week. The bar sits in the same place on Calendar (Week and Month) and Meals, and does not move when Today appears: the chips' slot keeps its width where a screen has no chips, the arrows and label keep one width whatever the label says, and the bar keeps room for Today (2026-12-01). At Large text there is no room for that, so there Today pushes the bar left and a month's name shortens ("Jan 2027", never cut) while it shows. `scripts/header-wiring.mjs` measures all of this, and today's list on a busy day, in Chrome (not part of `npm test`). **Week or Month** (2026-11-27): two chips left of the bar switch the calendar between the week and the calendar month, as Skylight's Week and Month; the choice is a setting (`calendar.view`) and stays when Mantel is left alone, which only brings it back to this week or this month. The month is drawn in whole weeks (Monday first when the week starts on Monday, Sunday otherwise): all-day events are bars across the days they cover, in at most two rows; each day lists its timed events with their start and then its meals (the kinds shown on the calendar), one line each, and a day that does not fit ends with "+N more", counting events only: dinner always shows, last (David, 2026-12-02: "no hiding dinner"); today hides what is over first, as on the week ("+3 earlier · +1 more") (2026-12-02; dinner came first and today showed the morning's swim while hiding the evening). A tap on a day, bars included, opens that day's sheet. The bar names the month; ‹ and › step a month, and Today comes back. The month reads the weeks it shows from the Pi's `/api/week/at` (each reading covers two weeks, so three or four readings a month) and reads them again every 15 minutes while someone has touched the screen in the last 15 minutes, every hour otherwise, and never while Mantel is dark; a touch on a month left alone reads its older weeks at once. This week and next always come from Mantel's own 5-minute reading, so a change made in Skylight shows there as on the week. It goes to this month and the next twelve; not to last month, because the Pi reads at most four weeks back; this month's first row can reach five weeks back on the last days of a month, and those days are shaded as not read rather than shown empty. `scripts/month-wiring.mjs` checks the wiring in jsdom (not part of `npm test`). **One person's calendar** (2026-12-03): with two or more people in Skylight, a row under the header on Calendar (Week and Month) holds Everyone and a chip per person, each with their initial in their colour as on the cards. A tap shows only the events that person is on (by name; a label such as a school is not a person, and an event with nobody on it is left out); the day's count follows; meals are not filtered, so dinner still shows. Tapping the chosen person again keeps them chosen (David, 2026-12-04: a double tap undid the pick); Everyone shows everyone. The choice is never saved: left alone, Mantel goes back to everyone, so the next person to walk up never sees one person's calendar unawares. The day sheet still lists the whole day, since that is where events are changed. With many people or long names the chips shrink and a name ends in "…"; the row never wraps. `scripts/person-wiring.mjs` checks the wiring in jsdom (not part of `npm test`). The Meals screen has the same week bar, in the same place in the header (2026-11-24): its two weeks are headed "This week", "Next week", "Last week" or the dates, a tapped meal opens on that week's meal, and leaving the screen comes back to this week; `scripts/meals-week-wiring.mjs` checks the wiring in jsdom (not part of `npm test`). Every button shares one shape (0.7em corners), light for secondary and filled for the one main action, and every touch target is at least 48px at Medium on 1080p, and the calendar has no scrollbar. On a day with room, an event's whole title shows on up to two lines; a day that would not fit them drops back to one line each before any card is hidden, and the week-after tile is always one line. Tapping an event card opens that event directly when the day's list names it once and it can be edited; otherwise the day's list opens.
- **Adding an event:** **+ Add** in the header (a filled button, the header's one main action) opens a sheet with the title and an optional place side by side, then the date, All day (Off or On), start and end, who it is for, the calendar (its notes run together as one short paragraph) and a keyboard built into the page (a real keyboard works too). The form fits a 1080p screen at every text size with up to 12 people and every calendar note (2026-11-25; at Large it was up to 180 px over): the keys give up height first, down to 52 px at Large, never under the 48 px touch target. Touching the date opens a month to pick from; touching a time opens a number pad to type it (8 0 5 for 8:05, AM or PM), so times are not limited to quarter hours. **Repeats** (2026-11-28, Skylight backend only) is one line beside "For", reading as the rule in words ("Every Tuesday, until Mar 2, 2027 ›" or "Doesn't repeat ›"); tapping it opens the meal form's Repeats step, with the event's own rules (library 1.32.0): a weekly repeat may be on several days, picked from seven day chips with the event's own day always on (2026-12-06; "Every Monday, Wednesday and Friday", and a run of days reads short, "Every Mon–Fri"), daily and weekly end on a date at most a year after the first day (2 months by default), monthly may have no end, yearly has none, and there is never a count. Moving the event's day keeps the rule fitting it (its days stay, and the new day's is turned on). An event's sheet names a series' rule as the library reads it ("Every Monday, Wednesday and Friday, until Apr 23, 2027"), or "Yes" for a rule Mantel does not read. The edit form has no Repeats: the library cannot change a repeat. A row of its own did not fit at Large text, so Repeats shares the people's row (David chose it, 2026-11-28). **Preview** asks the Worker what it would add and shows exactly that, and for a repeat the rule, the library's first five dates, its last date (or "No end") and, when a month or a year has no such day, which ones are skipped; a repeating preview without the library's dates has no Add it. **Add it** adds it to the calendar chosen. The Pi's server sends a closed set of fields and hands back either the event or one of a fixed list of reasons, never text the Worker or Google wrote.
- **Changing or deleting an event** (Skylight backend only): touching a day opens that day's sheet, read fresh from the Worker; if that read fails the sheet says only why ("Mantel couldn't read this day. Try again." with Try again, or that the calendar is signed out or not set up), never "Nothing planned" (2026-12-02). A day with more events than fit pages instead of scrolling: "‹ Page 1 of 3 ›" at the bottom left, Add an event at the right, and the arrow keys turn pages too; the pages are measured to fit the text size (20 events: 9, 8 and 6 a page at Small, Medium and Large), a day that fits has no bar, and Back from an event returns to its page. A long title wraps to two lines in the list (2026-12-02). Touch an event (rows that can be changed carry a **›**), then **Edit** (the same form, filled in) or **Delete**. A repeating event first asks which ones: only this one or every one for a change; only this one, this and every later one, or every one for a delete. Nothing is chosen for you. A change is previewed as was and now, then **Save**; a delete names the event and what it reaches, then **Delete**. Every sheet follows one rule: **Back** goes one step back and keeps what was typed, **Close** goes out to the calendar and changes nothing, and there is at most one main action. Neither Mantel nor `/app/add` says where an event is saved or which service holds it. That includes Google: every calendar Mantel can change here is Google-backed, so an edit or delete reaches everyone that Google calendar is shared with, and the screen does not say so (David's call, 2026-11-18, to keep plumbing off Mantel). Only the fields you changed are sent. The event's id, date and version stay in the page's memory while the sheet is open and never go into the page's HTML. An event changed elsewhere since the sheet opened is refused (`stale`) and nothing is changed. On the Google backend every event shows as not changeable. The Pi's routes are `GET /api/events/day?date=`, `POST /api/events/edit/preview|commit` and `POST /api/events/delete/preview|commit`, with the add route's guards (same Origin, JSON, 2 KB), and they hand back a fixed set of fields or reasons, never text the Worker or Skylight wrote.
- **Meals:** this week and next, each meal an outlined card in its kind's colour (breakfast, lunch, dinner, snack), with a filter to hide a kind. **Edit** on an open meal changes its name, kind, people and instructions (David, 2026-12-24). Instructions open on their own page: the whole text, a cursor that a tap or the arrow keys move, **Remove line** for a link that is no longer wanted, and the keyboard with symbols and Return. The preview lists only the lines that change. Text at Skylight's limit (5,000 characters) can't be changed here, because part of it may be missing. The Worker has to be deployed before the Pi for this: with an older Worker the Pi refuses the change instead of saving without it. Check it in Chrome with `node scripts/meal-text-wiring.mjs`.
- **Photos:** a grid of small copies (made by the photo job). Touching one starts the slideshow from that photo and holds it 20 seconds before playing on (David, 2026-11-29). A slideshow started from Photos follows the order Photos shows, whatever the Order setting: a swipe goes to the next or previous photo there, from the last round to the first and from the first back to the last, and left alone it plays on in that order. Mantel's own slideshow (nobody touched a photo) keeps the Order setting. In any slideshow, the one started from Photos and the one Mantel shows when left alone, a sideways swipe (80 px or more, mostly across; right to left is next, as on the calendar) shows the next or previous photo and holds it 20 seconds; the slideshow keeps the last 50 photos shown, so a swipe back goes through what was on screen, and playing on goes forward through them before taking new ones. A tap leaves: back to Photos when the slideshow was started there, else to the calendar. Starting from a touched photo lets the last picture go first, so the slideshow opens on dark and the chosen photo fades in, never the one left from last time. The arrow keys swipe too. A touch is decided when the finger lifts, so a swipe never wakes the panel; the dark screen's first touch still only wakes it. The slideshow sets `touch-action: none` and its pictures cannot be dragged, or the browser cancels the touch mid-swipe (found in Chrome, not in jsdom). The grid is newest first, grouped by age (David, 2026-11-30, "Automatic by age", no setting): the last 14 days get a heading per day ("Today", "Yesterday", "Sat, Nov 28"), older photos in the current month a heading per week ("Week of Nov 8", the week starting on the calendar's week start and never before the 1st), and every earlier month one heading with all its photos under it ("October 2026"); "Date unknown" for a photo with no date; the day is the photo file's date in the household's time zone (a NAS photo carries the NAS file's date, which may be the day it was copied rather than taken). There is no note line above the grid (David, 2026-11-30), and each tile tells a screen reader where its photo came from. A square tile crops a portrait photo top and bottom, so the grid and the USB picker frame it a quarter of the way down (`object-position: 50% 25%`), where faces usually are; a landscape photo is only cropped at the sides and is unchanged. The grid is one long list that scrolls up and down (David, 2026-12-18; it was pages turned by a bar in the header until then): it starts with about two screens of photos, measured from the real layout (columns, tile height and the room under the header, so any text size works), and adds about two screens more each time it is scrolled within a screen and a half of its end, with a quiet "Loading more photos…" line at its foot while more are left. It keeps its place as it grows or when new photos arrive, starts at the top whenever Photos is opened, and ends with room under the last row for the holiday corner scene. A sideways swipe does nothing on Photos. Days (or weeks, or months) whose photos fit in one row share a row, side by side under their own headings, while it has room (2026-12-07). The grid is measured again when the layout settles (the first draw can come before the font) or the screen turns. `/api/media` gives each item a `source` (`nas`, `upload` or `usb`, from the reserved top-level name prefixes) and `at` (the file's date in ms), never a name or path; the server lists oldest first and the page turns it round. Adding photos is the header's **+ Add** (the same button, in the same place, as the calendar's and Meals'; David, 2026-11-29). It shows only while the Pi has a way to add: with one way (phone uploads) it opens that sheet at once; with two (the Pi's `/api/upload/info` also says `usb`, true when `MANTEL_USB_ROOT` is set) it opens an "Add photos" step with **From a phone** and **From a USB stick**, and the phone sheet then has Back (Escape is Back there). The phone sheet is a sheet with the left nav's Photos drawing above a QR code of the upload page's address, the address in words, and the Wi-Fi network to join by name (read from NetworkManager with `nmcli … --rescan no`, kept a minute, never logged or stored; "the home Wi-Fi" when it cannot be read). The page asks the Pi whether uploads are on each time Photos opens, so turning them on or off needs no reload; the sheet reads the address each time it opens, and closing it re-reads the photo list so new photos show at once. **Deleting a photo (David, 2026-11-30; X added 2026-12-07):** every photo on the grid has an **X** in its top-right corner; it asks "Delete this photo?" over the grid, with the photo shown small, **Cancel** and **Delete**, then re-reads the list and says "Deleted.". In the slideshow, a finger held still (0.6 s, moving less than 12 px) on a photo opened from Photos asks "Delete this photo?" with **Cancel** and **Delete**; there is no bar or button on the photo, and a tap leaves as it always did. The question is the same for every photo, whatever its source; it says the photo's day and that it is removed from Mantel. While it is open the slideshow stops advancing, Cancel holds the photo 20 seconds again, and Delete shows the next photo (or goes back to Photos, with "Deleted.", when it was the last). A finger that moves 80 px or more is a swipe; one that drifts between 12 and 80 px ends as a tap and leaves. The long press works only on a photo opened from Photos, not in Mantel's own slideshow, and the lift after it is never a tap; the browser's own long-press menu is blocked in the slideshow. The route is `POST /api/photos/delete` with `{ "id" }` on 127.0.0.1 only (same origin, JSON, 16-hex id; not on the upload listener): the server looks the id up, resolves the real path under the media root and removes an image and its small copy (409 for a video, 404 for an unknown id). A phone upload or USB import (a top-level `upload-…` or `usb-…` file) is removed for good. A NAS photo would be copied straight back by the hourly photo job, so its name (the cached copy's path, `IMG_0001.HEIC.jpg`) is first added to `.hidden-photos.json` in the photo folder, which the job skips and prunes (see [docs/photo-job.md](docs/photo-job.md)); if that list cannot be written the photo is left alone. The photo job then also writes the photo to `delete-requests.txt` in a small share the Pi may write to (`PHOTO_REQUESTS_DIR`, only if the share holds the marker `.mantel-requests`), and a script on the NAS (`deploy/nas/mantel-delete-requests.sh`, run just before the hourly copy) permanently deletes the original: image files only, inside the Mantel folder only, only if its modification time still matches the one the Pi wrote, at most 20 a run, every decision logged. Once the original is gone the hidden name is dropped, so the same photo can be added again and show up. Steps and timing are in [docs/photo-job.md](docs/photo-job.md). It needs the photo folder writable for the service, which phone uploads already require (`ReadWritePaths`). The backup copy of a phone upload or USB import (below) is not touched, so a delete on Mantel leaves it on the NAS. Once an hour the photo job copies the top-level `upload-…` and `usb-…` files to a `mantel-backup` share on the NAS (`PHOTO_BACKUP_DIR`, only if the share holds the marker `.mantel-backup`; add-only, it never deletes or overwrites there; steps and how to restore are in [docs/photo-job.md](docs/photo-job.md), "Backing up uploads").
- **A photo that will not load** (2026-12-18): the slideshow reads its list every 10 minutes, so a photo job that renames or removes photos in between leaves it asking for files that are gone. The first photo that fails to load makes it read the list again (gone photos leave its queue and its swipe history) and go on to the next; only after 5 more misses on the fresh list does it say "Media files are not loading." and wait 30 seconds. Seen on Mantel 2026-12-18 after the photo job renamed 679 photos. `scripts/slideshow-stale-wiring.mjs` checks it in jsdom.
- **Settings:** the table above in four tabs (Display, Calendar, Meals, General), plus read-only status.

The Pi's server reads the Worker's `/app/week` every five minutes with the service token and hands the page a cleaned copy at `/api/week`. **While Mantel is dark (its Sleep hours, Settings > Display) the timer reads nothing, retries included** (David, 2026-11-23; about 11 of 24 hours with the default 8 PM to 7 AM, so nearly half the calls): it checks the clock every minute and reads again two minutes before the screen wakes, so the morning's first screen is fresh. A touch that wakes Mantel inside sleep hours asks `POST /api/week/wake` (same Origin) for one read, which happens only if the last read began more than three minutes ago; reads that follow a change from Mantel, and weeks opened on demand, are not paused. The Pi's sleep check (`readsPaused` in `src/settings.ts`) is a copy of the page's `asleep`; a test runs both over every minute of the day. The page hands over: this week and next, only known fields, text length-capped, colours six-digit hex or nothing. The token goes out only in two request headers, to the one configured https host, and redirects are not followed (a redirect means Access refused the token). The page escapes every title, location, meal name, meal instruction and note; they are family-typed or come from a calendar feed.

When the calendar cannot be read the panel says why (not set up, signed out, access refused, cannot be reached) and keeps showing the last good week, marked with its time, for up to six hours. It never falls back to another credential.

**When only Skylight's events are missing** (a Google calendar is connected and was read; the Worker says `partial`, 2026-12-22), the panel shows Google's events as just read, and Skylight's as they were at the last full read of those days, for up to six hours. Week, Meals and Month say "Some events could not be read just now. Showing them as they were at 10:42 AM."; with no earlier read to keep (right after a restart, or a week not opened before) the line has only its first sentence. The Pi reads again after 10, 20, 40 and then every 60 seconds until Skylight answers, and logs `week: this week read without Skylight's events` once. Skylight being signed out is not treated this way: its own line shows, and only Google's events.

**After a deploy.** `npm run deploy:pi` ends with a read-only smoke check on the Pi (version, week, calendar list; see `docs/runbook.md`); a failure fails the deploy. The Pi's server serves a short fingerprint of the page's own files at `/api/version`. The page checks it every minute and reloads itself when it changes, so a `deploy:pi` shows on Mantel without a hand reload; it waits while a sheet is open or the screen was touched in the last 30 seconds. The header keeps the date, time and weather on one line; on a narrow screen the week range is what shortens.

**Starting up.** Until the Pi's server has finished its first read it reports `starting`, and the panel says "Starting up…" in the calendar's place with no red banner. A "cannot be reached" (the Worker, or the Pi's own server while it restarts or the page reloads) is also shown as starting for its first minute; after a minute of failing the panel says so. Signed out and access refused show at once, since waiting will not change them. While the reading is not right the page asks again every 5 seconds, and the Pi's server retries the Worker after 10, 20, 40 and then every 60 seconds until it has a week. The same short retries follow any failed read later on, while the last good week stays shown, so a brief network drop clears in seconds rather than at the next five-minute read (2026-11-22).

**Read failures in the journal.** The Pi's server writes one line when a read of the Worker fails, for example `week: this week read failed (unavailable, http 502)` or `week: +2 read failed (unavailable, TimeoutError)`, and one line when reads work again (`week: this week read ok again after 3 failed`). The same failure is not repeated on every retry. A line holds only which week, the state and the HTTP status or the error's name: never the Worker address, the token, an error message or anything from the reply. To see them on the Pi: `journalctl -u mantel-screensaver --since today --no-pager | grep 'week:'`. A read whose connection fails outright is tried once more at once and logged as `week: a read could not connect (TypeError EAI_AGAIN; links up: wlan0); trying once more`: the code is Node's reason (`EAI_AGAIN` a DNS timeout, `UND_ERR_CONNECT_TIMEOUT` no answer to the connection in 10 s) and `links up` names the Pi's network links that were up at that moment (`none` means the Pi itself was off Wi-Fi; `wlan0` means it was on Wi-Fi and the router or internet did not answer). Names only, never an address. The server waits for the network at boot (`network-online.target`, wanted, not required), so it still starts without Wi-Fi.

**Panel, slideshow or sleep.** During sleep hours the screen is off unless someone touched it within the idle time; sleep wins over a scheduled calendar time. **Sleep** at the bottom of the side rail (under Settings; Skylight's "Enter Sleep Mode Now", David, 2026-11-27) turns the screen off at any hour; it stays off until someone touches it, and a scheduled calendar time does not end it. The calendar keeps being read every five minutes while it is off this way (David's choice; only sleep hours pause reads). **Off means off** (2026-11-27): a small service in the desktop session, `mantel-screen` (`src/screen.ts`, `deploy/pi/mantel-screen.service`), powers the HDMI output down with `wlopm` so the monitor goes to standby with its backlight off (the monitor shows its own blue "No signal" for a few seconds first), and turns it on at any touch, read from the touchscreen itself since the browser sees nothing while the screen is off. It answers only on 127.0.0.1:8788 and only to Mantel's own page's origin. Every switch is read back and tried once more through the opposite state when the two disagree (on the Pi, `wlopm` once reported off for a lit screen and refused to switch). **Connect holds the screen** (2026-12-01): while someone watches through Raspberry Pi Connect's screen sharing, its `wayvnc` holds the screen's power control; `wlopm` then lists the lit screen as "off" and cannot switch it, until about a minute after the viewer leaves. Nothing on the Pi tells that from a real off (`wlr-randr` says "enabled" both ways), so failed switches are bounded instead. **Sleep ends a Connect session** (David, 2026-12-03): each time Mantel goes dark (Sleep, or sleep hours) the page asks for off at least once, even when the screen already reads off. If `rpi-connect status` then reports a screen-sharing session (checked after every off, because on the Pi `wlopm --off` exits cleanly and the lit screen reads off while a session holds it), the service restarts the desktop user's `rpi-connect-wayvnc.service` (a user unit, no sudo), which ends the viewer's session, waits 3 seconds, then switches off and reads once more. At most once per try, never on an on; Connect stays installed and the viewer can connect again (the screen is then dark). **A switch that does not take is not hammered** (2026-12-01): retried every 5 seconds for 83 minutes, the off-and-on toggling ended with the page's renderer dead and the screen white. Now a failed switch is not tried again for a minute (a repeat ask only reads), a retry is the switch alone (only the first try goes through the opposite state), a touch still tries at once, and the page waits a minute before re-sending a request that failed (Sleep always sends). The page asks about the screen every second while dark and every five seconds otherwise; if it stops asking for two minutes with the screen off (the page is gone), the service turns the screen on. Every off carries the wake count the page has seen, so an off already on its way cannot undo a touch; touches in the 1.5 seconds after an off are the finger lifting off Sleep and are ignored. **A dead page restarts the browser** (2026-12-01): the same service notices when the page stops asking (its renderer died and Chromium showed white for hours) and, once `MANTEL_KIOSK_RESTART` is set, runs `deploy/pi/mantel-kiosk-restart.sh` after two minutes of silence, then waits 10 minutes, doubling to an hour, before another try (`src/kiosk-watchdog.ts`; setup in `docs/runbook.md`, "The wall is white"). **A Chromium update restarts the browsers** (2026-12-11): when the kiosk or the ring.com window still runs a Chromium that apt has since replaced, the same service restarts it once between 3 and 5 AM while the screen is dark and the viewer closed (`src/browser-update.ts`; runbook, "After a Chromium update"). Without the service the page behaves as before (a black page). `scripts/screen-wiring.mjs` checks the page's side in jsdom (not part of `npm test`). Setup: `docs/runbook.md`, "Screen off at night". Otherwise, inside a scheduled time the calendar shows. Outside one, the slideshow starts after the idle time. Any touch, click or key brings the panel back; that first touch only wakes it and does not press what is under the finger. Photos chosen from the grid play until a touch or until the next scheduled time starts. If the panel's script fails to load, the slideshow starts by itself. While the screen is dark the slideshow lets its photos go (the full-size picture and its blurred copy), so they are not held in memory all night; waking to the slideshow loads the next photo. A page that loads during sleep hours (after a deploy at night, or the nightly reload) starts dark rather than lighting the room for the idle time. Once a night, the first time the screen is dark after 3:00 AM by the display's clock, the page reloads itself, as a guard against memory growing over days in a browser that never closes; never while a sheet is open, and not at all if sleep is off (David, 2026-11-21).

Checked in headless Chromium against a fake week (behaviour checks with touch emulation) and by unit tests. On the real Pi (2026-11-15) the calendar, settings file, thumbnails and reboot were seen working with the real service token. **Adding an event has only run against fakes: not on the Pi and not against the real Worker. Nothing has run on a touch screen.** Changing and deleting an event ran in jsdom against a faked Pi server (day sheet, edit preview and save, scope chooser, delete confirm, Escape), not in a real browser, not on the Pi and not against the real Worker or Skylight.

**Kitchen timers** (2026-12-07; moved into Apps 2026-12-08). **Timer** is the last tile on Apps, always there whatever the Pi's apps file lists, and opens the Timers sheet: quick picks (1, 5, 10, 15, 30 min) and a stepper up to 4 hours, then Start. Up to three run at once; each shows its time left with +1, +5, +10, Restart and Cancel, and while one runs a **floating timer** shows over every screen of Mantel (David, 2026-12-08: "like a floating movable timer"): each running timer's time left and name on one card, bottom right at first, dragged anywhere like a sticky note (touch or mouse; never under the rail or off the screen), kept where it was put across screens and reloads (the page's own storage, `mantel.timerFloat`). It sits above every other sheet (David, 2026-12-08: "timer should be on top of everything"); a tap opens the Timers sheet, also over a meal being read, and Close (or Start) comes back to that meal, as does the meal's own Timer button (David, 2026-12-08); over any other sheet a tap does nothing so a half-filled form is never lost (it still drags). It hides while the Timers sheet, "Timer done" or a ring at the door is up. While a recipe, video or app is open in the viewer window, the countdown and name show in the Close bar across the top instead (that window covers Mantel, card included), left of Close. A tap on it opens the Timers sheet: the page steps behind Mantel first (a recipe is held, as for the alarm; a playing video plays on behind; a paused one closes) and comes back when the sheet closes or a timer is started. The Timer tile carries the soonest countdown too. The rail has no Timer (David, 2026-12-08: not used enough to earn a rail slot). `scripts/timer-float-wiring.mjs` proves the drag, the card over a sheet and the countdown in the Close bar in Chrome. A meal's sheet has a **Timer** button that starts one named after the meal (it works with Apps turned off in Settings > Display > Sections, which also hides the Timer tile). When a timer ends, "Timer done" shows over everything, from any screen, the screensaver or a dark screen (it lights it), and an app open over Mantel goes away first (a music app stays behind Mantel and plays on under the alarm, reachable from the rail's "Playing"; a link's page, such as a recipe or a Google Doc, waits behind Mantel and comes back over it when the alarm ends, by Stop, +1, Restart or clearing itself, David 2026-12-08; it closes if nothing brings it back within 20 minutes, or if the window will not move; a video still closes). Mantel asks for this with `POST /viewer/away?for=timer`; the slideshow and a ring still close a recipe, with +1 min, +5 min, Restart and Stop; nobody stopping it, it clears after 15 minutes. Running timers also show in the screensaver's corner. An alarm beeps through the monitor's speakers (the doorbell chime's Web Audio path) every few seconds while "Timer done" is up, and goes quiet after 2 minutes; Settings > General > Timer sound turns it off. Timers live in Mantel's own page's own storage (a reload keeps them); nothing goes to the Worker or Skylight. `scripts/timers-wiring.mjs` checks the wiring in jsdom.

## Clock, date and weather

The bottom-left corner shows the time, the date and, when `WEATHER_LAT` and `WEATHER_LON` are set, the current
temperature, today's high and low and an icon. The time and date follow the weather location's time zone (taken from
Open-Meteo's reply, checked against the runtime's zone list, US English format), so moving the coordinates moves the
clock. With no weather set, or before the first good read since the page loaded, they use the Pi's own time zone; after
that a failed read keeps the last zone. Quiet hours still use the Pi's own clock. The weather is read by the server, not the page, from Open-Meteo (`api.open-meteo.com`, no account,
free for non-commercial use; data CC BY 4.0), every 15 minutes (about 100 calls a day, against a limit of 10,000). The
page only ever calls its own server. The server asks that one host over https and follows no redirect. A bad or
failed read keeps the last good one, and a reading older than three hours is dropped so the corner shows no weather
rather than a stale one. The coordinates are personal config: set them in the environment (on the Pi, a root-only file
read by the service), never in the repo. Running on the Pi against the real service since 2026-11-14. Whether
Open-Meteo's licence wants an on-screen credit for a private display was not settled from the page I read. The same read asks for seven days of forecast (David, 2026-11-27; still one call each time): each day of the week shows a small icon and its high, and each day of the month an icon by its date, for the seven days read; a day whose fields do not all check out is left out, never guessed. The icons are drawn in their own colours everywhere (header, screensaver corner, days): a yellow sun and bolt, a grey cloud, blue rain, each with a darker edge where the fill alone would be too faint on the light screen (every part reaches 3:1 against it). Thirteen drawings, a filled style drawn for Mantel (not copied from any icon set): sunny, partly cloudy, cloudy, fog (a cloud with lines), drizzle, rain, heavy rain, sleet (freezing drizzle and rain included), snow, thunderstorms and hail, plus a moon and a moon behind a cloud for the current weather after dark (the reply's `is_day`; the days always show daytime icons). Wind, haze, smoke and the like are not in the weather code and are not drawn. The Next week box shows each day's icon on that day's first row. The drawings and colours live in both `public/app.js` and `public/panel-render.mjs`; a test keeps the two copies equal.

**The Weather screen** (David, 2026-11-28; Weather in the rail, after Meals). Today large (temperature, words, high and low, feels like, air quality), today's next 12 hours with the temperatures drawn as a line, seven day cards (high, low, a bar for the day's range on one scale for the week, the chance of rain from 10% up), and six tiles: sunrise and sunset, chance of rain, wind, UV index, feels like and humidity. Tapping a day shows that day's hours (8 AM to 7 PM) and its own values in the tiles; leaving the screen and coming back opens on today. The same forecast read asks for the hours and the day's details (feels like, humidity, wind in mph, UV, sun times, rain chance); every extra value is checked on its own and shows as a dash when missing, never dropping the day. Air quality (US AQI) is a second read, from `air-quality-api.open-meteo.com` (same rules: one fixed host, https, no redirects, nothing logged); a failed read keeps the last value until it is three hours old. The taps are checked in jsdom by `scripts/weather-wiring.mjs`. Today's card ends with a sentence or two made by fixed rules from the reading (never AI): the sky and the temperature for the rest of today ("Cloudy, high of 60° around 2 PM, 50° by 9 PM."), rain due today from 50%, and rain ahead ("Rain likely tomorrow (90%); a chance Mon and Tue.", likely from 50%, a chance from 30%). The rain tile says "None" under 10%. **A day's icon comes from its daytime hours** (8 AM to 7 PM) on the Pi, for every screen: Open-Meteo's daily code is the worst weather of the whole day, so fog at 9 PM had put fog on a cloudy day. Rain or snow for 3 daytime hours or more makes the day wet (its most severe kind); otherwise the commonest dry kind wins; a day with no daytime hours keeps the daily code.

**The Weather screen, second version** (David, 2026-11-28, "do it" to the plan for an 8 to 9 design score). Top to bottom: a **National Weather Service alert strip** when one is in force (amber; red for Severe or Extreme), **today's card** tinted by the weather now (sun, cloud, fog, rain, snow, storm, night; text stays dark, every line at least 5.9:1) with the summary sentence large and **what to wear and take** as words, never buttons (warm coat under 45°, jacket under 58°, light layer under 66° by the coldest of now's feels-like and the hours to 9 PM; umbrella from the first hour at 50% or "maybe" from 30%; sunscreen from UV 6; wind from 25 mph; poor air over 100), **the hours** in 8 bigger columns (now and the next 3 hours, then every 2 hours up to 11 PM, never the small hours; late in the evening the rest are tomorrow from 7 AM, marked "Tomorrow"; a tapped day 7 AM to 9 PM every 2 hours) with a bar per hour for the chance of rain (the row is left out on a dry day), **the seven days** as outlined cards (a hint on today says they can be tapped), then six details in two rows of three (chance of rain, wind, UV, feels like, humidity, and daylight with sunrise and sunset, added 2026-12-03), with the holiday's scene beside them on a holiday. (The list of the week's events was removed on 2026-12-03 at David's request: the calendar already shows the weather on each event.) Alerts come from `api.weather.gov/alerts/active?point=` (US only), with a `User-Agent` naming Mantel as the NWS asks, the point rounded to 4 decimals, no redirects, and only each alert's name, severity and end kept; a failed read keeps the last list for up to three hours, and an alert drops at its own end.

Dimming is a software filter. It does not switch the panel off; do that at the OS or panel level if you want the backlight down.

## Today in history

In the screensaver's top-right corner, a card with a line from this day in history: "On this day in 1969", the line,
and a small credit for where it came from. The day's lines take turns every 10 minutes. The day follows the household's
time zone, as the clock does. Settings > Display > Slideshow > Today in history turns it off.

The card is glass (David, 2026-12-18): the photo shows through it, blurred. Like Mac glass it follows the photo: each
time the photo changes the page measures the part under the card, and over a bright part the card is light glass with
dark text, otherwise dark glass with white text, so the text keeps at least 4.5:1 over any photo. A video gets the dark
glass. `scripts/glass-card-chrome.mjs` checks this in Chrome over every demo photo (not part of `npm test`).

The lines are pulled live (2026-12-14) by Mantel's Worker, at `GET /app/history?day=MM-DD` (`worker/history.ts`, the
sources and filter in `worker/history-lines.ts`). It tries, in order, Wikipedia's own "On this day" feed
(`en.wikipedia.org/api/rest_v1/feed/onthisday`), then the same feed through Wikimedia's API gateway (`api.wikimedia.org`,
which Wikimedia is retiring). No key is needed for either. Each pull keeps up to 12 of the editors' "selected"
anniversaries only (never the full, unpicked list), and is kept in the family room Durable Object (`history:MM-DD`) for a week, so
a date is pulled about once a year and an outage still shows the last pull of that date. A failed pull is not tried
again for 15 minutes. The Pi asks the Worker once a day (`src/history-live.ts`), and again every 15 minutes while it has
nothing.

Jokes and quotes take turns with the history line on the same card (2026-12-14): history, then a joke, then a quote,
10 minutes each, skipping a kind that has nothing or is switched off (Settings > Display > Slideshow > Jokes, Quotes).
Jokes are a hand-picked list bundled with the page (`public/jokes/jokes.json`, about 890 since 471 more were added 2026-12-18, each read by hand and
also passed through the keyword filter by the tests), 4 a day in order, moving on each day (2026-12-14: API Ninjas'
free dad jokes were not good enough). Quotes come from API Ninjas (random quotes without the death, faith, love,
relationships and fear categories) through the Worker's `GET /app/smiles?date=YYYY-MM-DD` (`worker/smiles.ts`,
`worker/smiles-lines.ts`), which pulls once a day, 4 quotes (4 calls, about 120 a month on the free plan's 3,000), runs
each through the same keyword filter, and keeps only the newest day in the family room. It needs the household's own
key as a Worker secret: `npx wrangler secret put API_NINJAS_KEY`. Without it, the card shows history and jokes. The Pi
side is `src/smiles-live.ts`. API Ninjas' free plan is for personal use only.

The feeds are not written for a family screen, so every line goes through a keyword filter first: no wars, violence,
disasters, deaths, crime, religion or party politics. It errs towards dropping a line, but it is a keyword filter, not
a reading, so an odd line can get through.

With no live lines (no Worker, or every source down and nothing kept) the card falls back to the bundled snapshot in
`public/history/on-this-day.json`: English Wikipedia's Selected anniversaries for all 366 dates, taken 2026-12-12,
filtered the same way and then read line by line. With neither, no card. All of the text is CC BY-SA 4.0 (Wikipedia
contributors); `public/history/NOTICE.txt` gives the attribution and says what changed.

## Supported media

JPEG, PNG, WebP, MP4/M4V, WebM. Not supported: HEIC (iPhone originals) and MOV/HEVC, because Chromium on a Pi will not decode them reliably. Convert on sync (below).

## Getting photos onto the Pi

Keep the photos on a NAS and let the Pi keep a resized local copy, so the screensaver keeps working when the NAS or network is down. `npm run photos:sync` (run hourly by a systemd timer) mirrors a mounted, read-only NAS folder into the folder the screensaver serves: images only, HEIC converted to JPEG, longest side 1920 px, rotation applied, metadata removed, photos deleted on the NAS removed, and nothing deleted when the NAS is off or the listing looks wrong. The job deletes only what it made: files at the top of the folder named `upload-…` or `usb-…` (phone uploads and USB imports, added later) are never touched. Setup, the timer and the first real checks are in [docs/photo-job.md](docs/photo-job.md).

The NAS is optional (2026-12-06): with no `PHOTO_SOURCE_DIR` the mirror is off and the photos come from phones and USB sticks alone. The same job backs those up each hour, add only, to a folder (`PHOTO_BACKUP_DIR`: a NAS share or a USB drive holding `.mantel-backup`) and off-site to the Worker's R2 bucket (`PHOTO_CLOUD_BACKUP=on`; the Worker routes `/app/photo-backup`, Mantel's service token only, no delete). After each run the job saves what it saw of the NAS in the cache's hidden `.mantel-photo-job.json`; Mantel's
health report carries it, and Manage's Photos tile shows it with the cloud backup (one run that missed the NAS is
Having trouble; not read for 3 hours, or a share that lists no photos, is Needs attention; with no NAS it says nothing).
The phone's Manage page has a Photos tab that shows the cloud copy (photos stored, newest, when Mantel last checked in) and turns new copies off or on. `photo-restore-cli.js` puts them back after a rebuilt Pi, from the folder or with `--cloud`. Steps in [docs/photo-job.md](docs/photo-job.md), "A home with no NAS" and "Cloud backup".

| Variable | Default | Meaning |
|---|---|---|
| `PHOTO_SOURCE_DIR` | off | The mounted NAS folder (read only). Unset: no NAS, the mirror is off |
| `PHOTO_CACHE_DIR` | required | The folder the screensaver serves (`SCREENSAVER_MEDIA_DIR`) |
| `PHOTO_MAX_EDGE` | `1920` | Longest side in pixels (640-4096) |
| `PHOTO_QUALITY` | `85` | JPEG quality (40-95) |
| `PHOTO_CONVERT_BIN` | `convert` | ImageMagick command (`magick` on ImageMagick 7) |
| `PHOTO_BACKUP_DIR` | off | Folder backup of uploads and USB imports; written only if it holds `.mantel-backup` |
| `PHOTO_CLOUD_BACKUP` | off | `on`: off-site backup of the same photos through the Worker, using `MANTEL_WORKER_URL` and the Access token |

Needs ImageMagick with a HEIC decoder. Running on a real Pi 5 since 2026-11-14.

Bringing photos from Skylight (2026-12-18): Skylight keeps only display copies (about 1200x1600). Export them with `skylight-mcp photos export` (1.34.0) straight into the NAS album, date them with `scripts/skylight-photo-dates.mjs`, and re-run to pick up new ones. Mantel never reads Skylight's photos live. Steps and limits in [docs/setup.md](docs/setup.md#bring-your-existing-skylight-photos-optional).

### Photos from a phone (optional, home network only)

Anyone on the home Wi-Fi can add photos from a phone (David, 2026-11-29: no PIN, no sign-in). With `MANTEL_UPLOAD_PORT` set (8789 here), the Pi's server opens a second listener on every network address at that port, beside its own on 127.0.0.1. It serves the upload page (`public/upload.html`) at `/` and takes photos at `POST /upload`, and answers 404 to everything else: none of Mantel's settings, calendar, media or other `/api/*` routes are reachable on it. A photo sent here never passes through Cloudflare on its way to Mantel, and the page never works away from home (the hourly cloud backup, when on, keeps the resized copy). The Photos screen's **+ Add > From a phone** shows a QR code of `http://<the Pi's address>:<port>`, drawn on the Pi by Mantel's own encoder (`src/qr.ts`; the Pi has no npm packages).

- **On the phone:** in Mantel's own font (the listener serves the two Atkinson Hyperlegible files at `/font-400.woff2` and `/font-700.woff2`, nothing else from the folder). Choose photos (the phone's own picker, several at once), the chosen photos as small previews, **Upload N photos**, an × in each preview's corner to remove it before sending (a 44 px target), "Uploading 4 of 12…" with the photo on its way ringed and marked with an arrow, then a tick or a cross on each, "Added 12 photos to Mantel." in large type, and **Add more photos** (it opens the picker again). Before anything is chosen the button is a quiet outline. While sending, **Stop** sits beside the main button: it cuts off the photo being sent (or ends a wait for a busy screen) and sends no more; the end says "Stopped. Added 3 photos to Mantel.", that the photo that was sending was not added, and how many were not sent, in plain text, not red. **Already on Mantel (2026-12-02, David: same file only):** Mantel fingerprints the bytes the phone sent (as for a USB stick: size, first and last 64 KB) and refuses a file whose photo, from a phone or a stick, is still on Mantel (409 `already`, nothing converted); the page marks it with a grey tick, does not count it as added and says "1 photo was already on Mantel." in plain text; when every photo sent was already there, the heading says "Already on Mantel." instead of "No photos were added." (David, 2026-12-02). A re-encoded copy (an iPhone turning the same HEIC into a new JPEG) or a photo added before the ledger existed is not recognised. Mantel keeps nothing of a photo whose phone has gone before it is saved: after converting, it checks the connection is still open and otherwise drops the photo and its small copy (a phone that drops off the Wi-Fi mid-photo is treated the same). A lost connection stops the rest without marking them failed. Turned sideways (landscape, at most 32 rem tall), the bar is slimmer and the previews six to a row. Small print says anyone on the Wi-Fi can add photos and why the browser calls the page "Not Secure". At most 50 photos at a time and 30 MB a photo; one photo per request, so a slow phone never holds a big request open.
- **What goes in:** images only, judged by their first bytes (JPEG, PNG, HEIC/HEIF), never by name or the type the phone gives; the decoder is named from those bytes. Each photo is converted like a NAS photo (longest side 1920 px, rotation applied once, metadata including location removed), with a thumbnail, written to hidden temporary names and then renamed `upload-<date>-<time>-<random>.jpg` at the top of the photo folder, which the hourly photo job never deletes. Nothing half-written is ever visible, and temporary files are removed on every path. Where a NAS files full-size photos (docs/photo-job.md, "Full-size photos"), a JPEG or HEIC is also kept whole in the hidden folder `.originals` until the NAS has it.
- **Limits:** one photo is converted at a time (another phone is told "busy" and its page waits and tries again); uploads stop while the disk has under 2 GB free (also when free space cannot be read); a photo over 30 MB is refused before anything is written when its size is declared, and as soon as it passes 30 MB when not.
- **Against other web pages:** the upload needs an `X-Mantel-Upload: 1` header (a page on another site cannot send one without a preflight this listener never answers), an `Origin`, when sent, must be the Pi's own, and the `Host` must be one of the Pi's own addresses or `<hostname>.local` (no DNS rebinding).
- **Trade-offs accepted (David, 2026-11-29):** plain HTTP on the home network (no certificate warning, but not encrypted on the LAN), no sign-in (guests on the Wi-Fi can upload), a new open port on the home network (the Pi has no firewall rules), never away from home.

**Turning it on (once, on the Pi):** the server's unit must be allowed to write the photo folder, and the port set. A drop-in file leaves the installed unit as it is:
```sh
sudo -v
sudo mkdir -p /etc/systemd/system/mantel-screensaver.service.d
printf '[Service]\nReadWritePaths=/var/lib/mantel/photos\n' | sudo tee /etc/systemd/system/mantel-screensaver.service.d/uploads.conf
echo 'MANTEL_UPLOAD_PORT=8789' | sudo tee -a /etc/mantel-screensaver.env
sudo systemctl daemon-reload
sudo systemctl restart mantel-screensaver.service
journalctl -u mantel-screensaver.service -n 5 --no-pager
```
The journal should say `upload: phones on the home network on port 8789`. To turn it off, remove that line from `/etc/mantel-screensaver.env` and restart the service. `deploy/pi/mantel-screensaver.service` carries the same `ReadWritePaths` for a fresh install.

### Photos from a USB stick (optional)

Photos can be copied in from a USB stick at the screen (David, 2026-11-29, option A). Nothing pops up when a stick goes in: **+ Add > From a USB stick** (or **+ Add** alone when phone uploads are off) opens a picker.

- **The picker:** a sheet with the stick's photos newest first, twelve small copies a page (6 by 2), a page bar with arrows (the arrow keys turn it too), and one chip per stick, by the name the system mounted it under, when more than one is in. A tap picks or unpicks a photo (a tick and an outline); **Pick all N** picks every photo on the stick that is not already on Mantel, not only the page, and **Clear** unpicks them. A photo already on Mantel is dimmed with an **Added** label and the hint counts them ("12 photos on the stick, 4 already on Mantel"); a tap on one is refused with "That photo is already on Mantel." (David, 2026-12-01). The main button reads **Add N photos**, a quiet "Pick photos" while nothing is picked, then "Adding 3 of 12…". When every photo is in, the sheet closes with "Added 12 photos." and Photos shows them at once. A photo that fails is marked with a cross and stays picked, with one sentence saying what happened; a full disk or a stick taken out stops the rest and says so. With no stick in, the sheet says so and "Waiting for a stick...", and asks the Pi every 2 seconds while it stays open, so a stick put in shows its photos with no tap (nothing pops up when the sheet is closed). An empty stick or a failed read says what to do, with **Look again**. Close (or Escape) stops after the photo in hand; Back returns to the Add photos step when there is one. Mantel stays awake while photos are added, and the idle reset closes the sheet.
- **Never writes the stick:** the server reads directory listings and file bytes, nothing else. Sticks are mounted read-only by the system (below); the picker's small copies (320 px) go to the service's private `/tmp`, made one at a time and emptied at each start.
- **No paths reach the page:** a stick is a 16-hex key of its mount point and a photo a 16-hex key of its path on the stick, looked up in the server's last listing. Before a photo is read the server checks the stick is still mounted and that the file's real path is still inside the stick, so a link swapped in after the listing cannot lead out of it.
- **What goes in:** `.jpg`, `.jpeg`, `.png`, `.heic` and `.heif` files are listed (hidden files, macOS `._` copies, `$RECYCLE.BIN`, `System Volume Information` and links are skipped; at most 8 folders deep, 5000 photos and 80 MB a photo). Each is then judged by its first bytes, never by its name, and converted exactly like a phone upload: longest side 1920 px, rotation applied, metadata removed, a thumbnail, temporary names then a rename to `usb-<date>-<time>-<random>.jpg` (the import time) at the top of the photo folder, which the photo job never deletes and backs up to the NAS. Phone uploads and USB imports share one lock, so only one photo is converted at a time whichever way it came, and the 2 GB free-space floor applies to both.
- **Already on Mantel:** each import records a fingerprint of the stick's file (a SHA-256 of its size and its first and last 64 KB; not its name or path) against the Mantel photo it made, in `.usb-imported.json` in the photo folder (hidden, so the grid and the photo job leave it alone; written through a temporary name). An entry counts only while its `usb-…` photo is still in the folder, so deleting the photo on Mantel lets it be added again. Listing a stick reads a file for this only when its size matches an entry, so a new stick costs nothing extra. The same file moved or renamed on the stick is still recognised; two different files with the same size, head and tail would be taken as one (not seen in practice for photos). Since 2026-12-02 phone uploads use the same ledger (src/photo-ledger.ts; the file keeps its old name so earlier imports still count): a file that came in from a phone or a stick is known both ways.
- **Routes (127.0.0.1 only, not on the upload listener):** `GET /api/usb/sticks` (`[{key, label}]`), `GET /api/usb/photos?stick=` (`[{id, at, added}]`, or 404 when the stick is gone), `GET /api/usb/thumb?stick=&id=` (a JPEG), and `POST /api/usb/import` with `{ "stick", "id" }` (same origin, JSON): 200 added, 409 already on Mantel, 503 busy (the page waits a second and asks again), 507 full, 404 gone, 415 not a photo, 422 unreadable, 500 failed.

**The Pi's mounts (option A, set up 2026-11-29):** the desktop mounts sticks at `/media/<desktop user>/<id>`, read-write and closed to `mantel`. Two files change that: `/etc/udev/rules.d/99-mantel-usb.rules` sets `UDISKS_FILESYSTEM_SHARED=1` for USB filesystems, so they mount at `/media/<id>`, and `/etc/udisks2/mount_options.conf` mounts vfat and exFAT read-only with `nosuid,nodev,noexec`. Copies are in `deploy/pi/` (`99-mantel-usb.rules` and `udisks2-mount_options.conf`); install them with `sudo install -m 644 deploy/pi/99-mantel-usb.rules /etc/udev/rules.d/` and `sudo install -m 644 deploy/pi/udisks2-mount_options.conf /etc/udisks2/mount_options.conf`. Apply them with `sudo udevadm control --reload` and `sudo systemctl restart udisks2`, then replug the stick; `findmnt /media/<id>` should show `ro`. NTFS sticks are not covered. To undo, delete the two files and run the same two commands.

**Turning it on (once, on the Pi):**
```sh
sudo -v
echo 'MANTEL_USB_ROOT=/media' | sudo tee -a /etc/mantel-screensaver.env
sudo systemctl restart mantel-screensaver.service
journalctl -u mantel-screensaver.service -n 5 --no-pager
```
The journal should say `usb: photos from sticks under /media`. To turn it off, remove that line from `/etc/mantel-screensaver.env` and restart the service.

### Links in meals (optional)
A link in a meal's instructions or note opens on Mantel when its site is on the Pi's link allowlist (David, 2026-12-02). The allowlist is a file on the Pi, never in the repo: a JSON list of `{ "host": "…", "kind": "recipe" | "video" | "doc" }` (`deploy/pi/link-sites.example.json`). A link opens only if it is `https`, has no user name, password or port, and its host is a listed host or a subdomain of one (`www.example.org` matches `example.org`; `example.org.example.net` and `https://example.org@example.net/` do not). The page and the Pi apply the same rule (`public/panel-render.mjs` `linkSite`, `src/link-sites.ts` `matchLink`); tests keep them in step. Anything else stays plain, escaped text. No file, an unreadable file or one that is not a list means no link opens; a bad entry is dropped and logged (`links: …`) and the rest load.

**Google Docs links are not shown** (David, 2026-12-24: "something we track but not something we need to show"). A `docs.google.com` address in a meal's instructions or note stays in Skylight and in the change form, and is left out where a meal is shown, on Mantel and on the phone, with a line that only led up to it ("Recipe:"). `shownMealText` in `public/panel-render.mjs` and `worker/meal-links.ts`; a test keeps the two in step.

On the meal sheet an allowlisted link is a button naming the site ("Recipe on example.org ›", "Video on …", "Doc on …"), never an `<a>`, and its address is not in the markup: a tap finds it again from the meal's text by its number. The tap asks the screen service (`POST http://127.0.0.1:8788/viewer/open`, from Mantel's own page's origin only, the link as text/plain JSON, at most 4 KB), which checks the allowlist again and opens the **real page** in a second Chromium window over Mantel (`src/viewer.ts`): an app window with its own profile (`~/.config/mantel-viewer`), never the kiosk's. Sites refuse to be framed and some only let a real browser past their bot check, so a window is the only way to show the page itself; it scrolls with a finger and plays video with sound through the monitor. A Close bar along the top of Mantel names the site (never the path) and closes the window; it sits at the top (since 2026-12-03) because Raspberry Pi OS's own on-screen keyboard, which comes up from the bottom when a page in the window has a text box selected (YouTube's search, a sign-in), covered it there and has no key to put itself away. There is no keyboard button on the bar (David, 2026-12-03); Close puts the keyboard away with the window (the screen service asks squeekboard over the desktop session's D-Bus, `src/os-keyboard.ts`), and Enter in a one-line text box (YouTube's search) ends the typing: the guard lets go of the box once the page has had the key, and the keyboard goes with it. The viewer runs with `--disable-notifications`, so no site can pop a notification over the bar (YouTube did, 2026-12-03). One window at a time: a new link closes the old one. The exception is music: a music app (Spotify, Pandora) playing behind Mantel, or shown over it, keeps playing behind Mantel while a link's page (a recipe, a Google Doc) is open over it, and the page's Close leaves it there, the rail reading Playing again (David, 2026-12-20: opening a recipe stopped the music). For that the page opens in a profile of its own (`~/.config/mantel-viewer-links`, always, for pages): with the apps' profile Chromium would hand the address to the music's browser. Cookies and site settings of recipe sites live there, apart from the apps' sign-ins. A YouTube link in a meal still closes the music, so two sounds never play at once; so does opening another app, and the screen going dark ends both. The window closes itself after 30 minutes with no touch anywhere on the screen (`MANTEL_VIEWER_IDLE_MINUTES`; the screen service sees every touch), when the screen goes dark, and when Mantel leaves the calendar for the slideshow or sleep. While it is open Mantel never goes idle underneath, and a tap in the half second after it closes is dropped.

The viewer is kept in bounds by its own extension, the guard (`src/viewer-guard.ts`), written from the allowlist each time the screen service starts and loaded into the viewer's profile only: a page may load only from a listed host (anything else shows Chromium's "blocked" page), any new tab or window (an ad, a `target=_blank` link) is closed at once, downloads are cancelled, and full screen is off (it would cover the Close bar, and a touch screen has no Esc key), except on the Apps' own web apps (see Full screen, below). A YouTube link (watch, `youtu.be`, Shorts, live) opens only that video's player, inside Mantel's own page `public/player.html` (`viewerUrl` in `src/link-sites.ts`): YouTube refuses its player as a page of its own (error 153, seen on the Pi), so the Pi server serves a page that holds it in a frame, without full screen. The guard lets no YouTube page load at the top, so Mantel never shows its feed, search, Shorts or comments (David, 2026-12-02); a YouTube link that is not one video (a channel, a search) does not open. A Google Doc, Sheet or Slides link opens read-only, at its `/preview` page, whatever the link ends with: opened as `/edit` it brought up the on-screen keyboard and let a tap change the plan (seen at the screen, 2026-12-03). The doc must be shared "anyone with the link can view" unless the viewer is signed in to Google. On a `/preview` page nothing may keep focus for typing (the guard lets it go at once, in the page and its frames): a tap there still put focus in a hidden text box and the Pi's own keyboard came up over the Close bar (seen at the screen, 2026-12-03). Forms keep their typing. `scripts/docs-keyboard-chrome.mjs` checks this in Chromium. Seen on the Pi 2026-12-02: the video plays, full screen is off, and the player's links to YouTube go nowhere. A page's `window.open` does nothing, and a new tab is closed a quarter of a second after it appears (closing it at once took the opener down too in Chromium). It is not a Chromium policy, because a policy applies to every Chromium on the Pi, the kiosk included. `scripts/viewer-guard-chrome.mjs` checks the guard in Chromium; on the Pi, Chromium loads the guard and the ad blocker from folders (seen 2026-12-02). A labwc window rule (`deploy/pi/labwc-rc.xml`, installed by hand, runbook "The viewer's window rule") keeps the viewer above Mantel with no title bar, 1920x960 from 120 px down, so the Close bar above it stays visible and the keyboard never covers it (the bottom-of-screen version was seen on the Pi 2026-12-02; the top one is not yet). It matches `chrome-*`, the name Chromium gives an app window on Wayland (it ignores `--class`); the kiosk is a `--kiosk` window, not an app window, so the rule does not reach it.

The viewer can also run an ad blocker, uBlock Origin Lite, in its own profile only (David, 2026-12-02). It comes from uBlock Origin's own GitHub releases (`uBlockOrigin/uBOL-home`), pinned to one version and checked against a SHA-256 in `deploy/pi/viewer-adblock.sh` before it is unpacked; nothing is fetched at run time and never "latest". To update it, change the version and hash in that script in a reviewed commit, run it on the Pi again and restart the screen service (runbook, "The viewer's ad blocker"). It is on when `MANTEL_VIEWER_ADBLOCK` names the folder in `mantel-screen.service`; without it the viewer runs with the guard alone. It blocks ads on recipe sites well; against ads inside YouTube's player it is unreliable, and YouTube's ads cannot be promised away.

To turn it on, on the Pi (the file must be readable by the desktop user, who runs the screen service):
```sh
sudo mkdir -p /etc/mantel
echo '[{ "host": "example.org", "kind": "recipe" }]' | sudo tee /etc/mantel/link-sites.json
sudo chmod 644 /etc/mantel/link-sites.json
echo 'MANTEL_LINK_SITES=/etc/mantel/link-sites.json' | sudo tee -a /etc/mantel-screensaver.env
sudo systemctl restart mantel-screensaver.service
```
Then uncomment the `MANTEL_LINK_SITES` line in `~/.config/systemd/user/mantel-screen.service` and run `systemctl --user daemon-reload && systemctl --user restart mantel-screen.service`. The Pi server reads the list to draw the buttons; the screen service reads it to open them. Neither fetches a linked page itself.

**Add site** (David, 2026-12-24, on the kitchen screen only). A meal's https link to a site that isn't on the list reads "Can't open example.net yet" with **Add site** beside it. Add it, after a question that names the site, keeps the host name (never the path) in `link-sites-added.json` beside the settings, and the link is a button at once, with no restart. The Pi's own file is never changed, and its entries come first. The kind is guessed from the host (YouTube is a video, Google Docs a doc, anything else a recipe). A link that isn't https, or that has a user name, a port, an IP address or a home-network name (`.local`, `.lan`), stays plain text and can't be added. The screen service asks the Pi server for the list only when a tapped link's site is new to it, checks it as strictly as the file, and writes the viewer's guard again before the window opens. Trade-off: anyone who can touch the screen can add a site, though only one a meal already links to is offered. To take one off, remove it from `/var/lib/mantel-screensaver/link-sites-added.json` on the Pi and restart both services. It needs `MANTEL_LINK_SITES` and `MANTEL_SETTINGS_FILE` to be set.

### Apps: YouTube, Plex and music (optional)
Apps sits below Photos in the rail (David, 2026-12-02). It opens on a tile per app, in the `web` list's order; the word `"youtube"` in that list places the picks tile (shown only when the file lists picks), else it comes first. David's order (2026-12-02): Plex, Prime Video, YouTube, YouTube TV. Each tile is a square icon with the name under it, like a phone (David, 2026-12-03), large and centred on the screen: up to 4 apps in one row (icons about 340 px on a 1080p screen), 5 to 8 in rows of 4 and 9 in rows of 5 at smaller sizes, so the screen never scrolls (8 web apps at most, plus the picks tile). Icons are bundled, never loaded from the services: Plex, YouTube, Spotify and Pandora use [Simple Icons](https://simpleicons.org) marks (simple-icons 16.39.0, CC0; the trademarks belong to their owners and are shown only to name the service), YouTube TV is a TV with the play triangle drawn for Mantel (its wordmark cannot be read in a square), Prime Video is its name in white on blue (Simple Icons has no Amazon marks), and any other app gets its first letter. The icon is picked from the address's host (`src/apps.ts` `iconFor`); a new service needs its mark added to `APP_LOGOS` in `public/panel-render.mjs`, else it shows a letter. A picks tile opens its picks one step in, with the page bar and a filled **Close** at the top right, like every app (David, 2026-12-13: "same for all"; Escape goes back too).

**Web apps (Plex; David, 2026-12-02).** A `web` entry `{ "title": "Plex", "url": "https://app.plex.tv/desktop/", "hosts": ["plex.tv"] }` is a tile that opens that address in the viewer window. The address must be https with a plain host name (no port, no IP address, no user name), except for a device on the home network (a private IPv4 address: 10.x, 172.16-31.x, 192.168.x), which may use http and a port. A Plex server's own copy of the web app works the same way: `{ "title": "Plex", "url": "http://192.168.1.50:32400/web", "hosts": ["192.168.1.50", "plex.tv"] }` with the server's own address. It is not needed for smooth play (see next). **Plex's pause loop (2026-12-13).** On the first play after the window opened, Plex Web (4.163 on app.plex.tv and 4.162 on the NAS alike) could fall into a loop: its own player paused and resumed the video dozens of times a second, the play/pause button flipped by itself, the page's thread ran at 100% and the film stuttered until Stop and Play. A DevTools probe at the screen showed the pauses coming from Plex's own code, not from media keys, Bluetooth or focus. The viewer guard now breaks the loop on Plex pages: once the page pauses a video 4 times in 3 seconds with no touch or key, its further pauses are ignored until it has been quiet for 3 seconds; a pause within a second of a real touch or key always goes through (`GUARD_PAGE_LIMITS` in `src/viewer-guard.ts`; checked in Chromium by `scripts/plex-pause-chrome.mjs`). Swallowing the pauses by hand cleared the loop at the screen twice; the built-in version is not yet seen on the Pi. The tile keeps the Plex icon on port 32400; `hosts` (1 to 6, default the address's own host) are the only sites the window may load pages from, each with its subdomains, and the address must be on one of them. The viewer's profile keeps the sign-in, so **whoever uses Mantel uses that account**. Sign in once over Pi Connect with a real keyboard (Mantel's keyboard types only into Mantel's own page); a "Sign in with Google/Apple" button opens a new window, which the guard closes, so use email and password. Searching inside the app has the same keyboard limit; browsing by touch works. The page is told titles only; a tile asks the screen service for `{ "app": n }`. At most 8. **Prime Video** (David, 2026-12-02): `{ "title": "Prime Video", "url": "https://www.amazon.com/gp/video/storefront", "hosts": ["amazon.com"], "chromebook": true }`. Amazon refuses copy-protected video to Chromium on Linux ARM (error 7031, seen on the Pi); `"chromebook": true` makes that one window tell sites it is a Chromebook, and then it plays (seen on the Pi 2026-12-02, a live channel). Amazon can stop accepting this at any time. Prime Video is on amazon.com, so the guard cannot keep the tile out of the Amazon store: a signed-in tile is the whole Amazon account. David chose it knowing that; turn on Prime Video's purchase PIN (Prime Video, Settings, Parental Controls, Purchase restrictions) before signing in. The PIN covers video purchases only. **YouTube TV** (David, 2026-12-02): `{ "title": "YouTube TV", "url": "https://tv.youtube.com/", "hosts": ["tv.youtube.com", "accounts.google.com", "accounts.youtube.com"], "chromebook": true }`. Without the Chromebook setting it says "This video format is not supported"; with it a live channel played (seen on the Pi 2026-12-02). The hosts keep the window on YouTube TV and Google's sign-in pages: `tv.youtube.com` does not open `www.youtube.com`, and Gmail, Drive and the rest of Google stay blocked, though the window is signed in to the whole Google account. If the sign-in ends on Chromium's "blocked" page, note the address it shows: Google sent it to a host not listed.

**Spotify and Pandora** (David, 2026-12-07): `{ "title": "Spotify", "url": "https://open.spotify.com/", "hosts": ["spotify.com"] }` and `{ "title": "Pandora", "url": "https://www.pandora.com/", "hosts": ["pandora.com"] }`. Each tile opens the service's own web player in the viewer window, signed in; sound comes from the monitor's speakers. No Spotify Connect and no now-playing on Mantel. **Music behind Mantel** (David, 2026-12-07: "music keeps on, wall comes back"; music apps only, and a **Back** button beside Close, David 2026-12-07 evening). Only a music app does this: Spotify and Pandora are music unless their entry says `"music": false`, and any other app only with `"music": true`; a film on Plex, Prime Video, YouTube or YouTube TV closes at the idle time and when Mantel moves on, as before, and never plays on unseen. A music app's bar has Back, which drops the player behind Mantel at once, playing or paused (Close still stops it). A ring at the door dips a music app to a quarter of its volume only while the door chime sounds (about 2.5 seconds), then brings it back to full volume while the ring stays on Mantel (David, 2026-12-08; `wpctl` on the viewer's own streams; back up by itself after 30 seconds at the latest). With Doorbell sound off there is no chime and no dip. A music app that is still playing after 5 minutes with no touch, or when Mantel moves on (the slideshow, a ring at the door, a timer), drops behind Mantel instead of closing, and Mantel carries on as usual. While it plays there the rail's Apps reads "Playing" in the accent, and on Apps the app's tile carries a Playing pill; tapping it brings the player back over Mantel. Behind Mantel it closes after 10 minutes of silence (paused or finished), and when the screen goes dark. The screen service hears the sound from PipeWire's list of running audio streams (`pw-dump`, the viewer's own processes only) and moves the window with `wlrctl` (`sudo apt install wlrctl` on the Pi, plus the current `deploy/pi/labwc-rc.xml`: an older copy hides the viewer from `wlrctl` with `skipTaskbar`), matched by the window's exact app id so the Ring browser is never touched; each move is checked, and a window that will not move closes instead. Without `wlrctl` or `pw-dump`, apps close at the idle time as before (`src/viewer-window.ts`). A recipe link or a YouTube pick never goes behind Mantel. A recipe opened from a meal while music plays leaves the music playing behind it (see the link viewer above); the Playing sheet's volume and Pause, and the doorbell's dip, still reach the music while the recipe is up, and music that falls silent behind the recipe closes after the same 10 minutes. Playing behind Mantel is not yet verified on the Pi (the windows' app ids, a paused player's stream state, wlrctl's focus restoring a minimised window). Both players need Widevine; if one says the browser is not supported or will not play, add `"chromebook": true` to its entry, as for Prime Video. Spotify signs in on `accounts.spotify.com` (covered by `spotify.com`); use email and password, since its Google/Apple/Facebook buttons go to hosts not listed. Pandora streams in the US only. A music app's page may start the next song by itself once it has been tapped; every other page in the viewer needs a tap each time it plays sound, so a recipe's ads stay quiet. Under that stricter rule Pandora stopped after one song (David, 2026-12-22; `scripts/music-next-song-chrome.mjs`). Seen on the Pi 2026-12-07: both signed in and played without the Chromebook setting (Spotify Liked Songs, a Pandora station), sound from the monitor.

**Full screen** (David, 2026-12-24). A video on an Apps web app (YouTube, Plex, Prime Video, YouTube TV) can go full screen with the site's own full screen button. That covers Mantel's own bar, so the guard draws the same bar over the video: the app's name, − level +, **Exit full screen** and **Close**. It shows for 4 seconds, and again on every touch. A ring, a timer's alarm and the idle time act as they do on the window. The limits: only the `web` entries' hosts, only the page at the top of the window (a meal's video link stays without it), and if the bar can't be reached by a finger on some site, full screen ends at once. The guard also adds itself to a page that loaded before it did. The bar runs in the extension's own world, where the page can't press or replace it, and asks the screen service at `POST /viewer/bar`, a route that answers only the guard's own origin (`guardOrigin` in `src/viewer-guard.ts`) and can do three things: say what is open and how loud, set the volume, close the viewer. The Mantel page picks the new level up within a second and saves it. `scripts/viewer-guard-chrome.mjs` checks this in Chromium with the real screen service and a stand-in page; covering the screen, dropping behind Mantel and coming back to the same place were seen under labwc 0.7.1 on a PC with this repo's window rule. Not yet seen: on the Pi, or on YouTube's real page.

**Volume** (David, 2026-12-20). Mantel has its own volume control, 10% to 100% in steps of 10 (never 0, so the doorbell can't be silenced by accident; default 100%, the old behaviour). It is a Mantel setting (`volume`, saved on the Pi, so it survives a reboot). Where it shows: a − level + control in the bar of everything that plays (David, 2026-12-24; music apps only before that): every app, YouTube picks and a meal's video link, never a recipe or a doc, and over a full-screen video too; a **Playing** sheet when the rail's Apps reads Playing (volume, Pause/Play, Open the app, All apps); and a **Volume** row on the phone's House page, which acts at once (the Worker keeps the ask, the Pi asks for it every 10 seconds, so Mantel changes within about 15 seconds). By default the control sets **all** of Mantel's sound (the Pi's master output, `wpctl set-volume @DEFAULT_AUDIO_SINK@`): music, videos, timer beeps and the doorbell (David's choice). `MANTEL_VOLUME_SCOPE=music` on the screen service limits it to the music app's own streams instead. The screen service checks the level every 10 seconds and sets it back if it has moved, so a new HDMI output that WirePlumber starts at 1.0 (`deploy/pi/wireplumber-mantel-volume.conf`, 2026-12-12) comes back down to the family's level. The doorbell's brief dip of a music app (above) still works on top of it. Pause/Play uses MPRIS over D-Bus (`dbus-send` to the viewer's own Chromium only, never the Ring window). Not yet verified on the Pi: `wpctl` from the screen service, the MPRIS names. For more loudness than the monitor gives, `deploy/pi/mantel-loudness.sh on` puts a compressor, makeup gain and a limiter in front of the default output as a WirePlumber 0.5 smart filter (its own PipeWire filter-chain process, `mantel-loudness.service`, with the `swh-plugins` LADSPA plugins), which lifts quiet sound such as film dialogue without clipping; HDMI stays the default and PipeWire is never restarted. `off` removes it. Steps and tuning: `docs/runbook.md`, "Mantel is too quiet".

**Full YouTube** (David, 2026-12-03, reversing his 12-02 choice of picks only): a `web` entry `{ "title": "YouTube", "url": "https://www.youtube.com/", "hosts": ["youtube.com", "accounts.google.com", "accounts.youtube.com"] }`. The tile opens the YouTube home page signed in to the household's Google account (the same viewer profile as YouTube TV, so one sign-in may cover both): feed, subscriptions, Shorts, recommendations and comments, with no limit on what can be watched. Search needs typing, which Mantel cannot do in the viewer window (its keyboard types only into Mantel's own page); browsing by touch works. Because the viewer has one profile and one guard, listing `youtube.com` here also lets a meal's video link wander from the player page to the full site. Ads play as on any browser; the viewer's ad blocker helps, unreliably. Not verified on the Pi: that Google's sign-in stays on the listed hosts.

**YouTube picks** (optional, the 12-02 design): a tile for each channel, playlist or video named in a file on the Pi, `/etc/mantel/apps.json`, never in the repo (`deploy/pi/apps.example.json`):
```json
{ "web": [
  { "title": "Plex", "url": "https://app.plex.tv/desktop/", "hosts": ["plex.tv"] }
], "youtube": [
  { "title": "A cooking channel", "channel": "UC…" },
  { "title": "A workout playlist", "playlist": "PL…" },
  { "title": "One video", "video": "…" }
] }
```
Each `youtube` entry has a title (cut to 40 characters, two lines on a tile at Large text) and exactly one of `channel` (the id starting `UC`, from the channel's page: Share, Copy channel ID), `playlist` (the `list=` part of a playlist's address) or `video` (the 11 characters after `v=`). A tile opens in the viewer window (above), in Mantel's own player page (`public/player.html`): a video alone, or a playlist one video after another with the player's own next and previous; a channel plays its uploads (its `UU…` playlist, which YouTube makes for every channel). Picks alone have no search, feed, Shorts or comments. At most 60 picks; the grid never scrolls, and more than fit turn pages with the same bar as Photos (arrows, a swipe or the arrow keys). A bad entry is dropped and logged (`apps: …`), the rest load; no file means "No apps on Mantel yet."

The page is told titles and kinds only. A tile asks the screen service for `{ "youtube": n }`, its place in the list, and the service, which reads the same file, finds the id; so Mantel's own page can never ask for something not on the list. The guard lets the player page load with one video or one playlist id and nothing else. YouTube's ads inside the player cannot be promised away (the ad blocker above helps, unreliably). Not verified: that `embed/videoseries` plays a channel's `UU…` uploads on the Pi (the sandbox cannot reach YouTube).

To turn it on, on the Pi: write the file in the shape above with your own picks (the deploy copies only `dist` and `public`, so the example is not on the Pi), then:
```sh
sudo mkdir -p /etc/mantel
sudo nano /etc/mantel/apps.json
sudo chmod 644 /etc/mantel/apps.json
echo 'MANTEL_APPS=/etc/mantel/apps.json' | sudo tee -a /etc/mantel-screensaver.env
sudo systemctl restart mantel-screensaver.service
```
Then uncomment the `MANTEL_APPS` line in `~/.config/systemd/user/mantel-screen.service` and run `systemctl --user daemon-reload && systemctl --user restart mantel-screen.service`. A change to the file takes both restarts; Mantel reads the list each time Apps opens.

### Daily word (Apps)
A five-letter word a day on Mantel (David, 2026-12-12/13), the same word for everyone. Apps > **Daily word** opens it one step in; a filled **Close** at the top right, the way every other app closes (David, 2026-12-13), or Escape, goes back to Apps. Tap your name (the calendar's people, or Guest) and you get one game a day with six guesses, typed on the screen's own letter pad (a real keyboard works too). Each guess comes back marked: an accent tile with a bar is the right letter in the right place, a white tile with an accent ring and a dot is in the word somewhere else, grey is not in the word; the pad shows each letter's best mark. A word not in the list is refused and stays typed. The streak board beside the pad shows the family streak (days in a row that anyone solved it) and each person's result today, streak and best; Guest plays without a streak. A game being played holds off the screensaver for at least 5 minutes after the last touch, then Mantel goes back as usual and forgets who was playing.

The Pi server keeps the games and picks the day's word from Mantel's own date (a fixed shuffle of the answer list, every word once before any repeats), so it needs no network; the page gets the word only when that person's game is over (`src/word-game.ts`, routes `GET /api/word?player=` and `POST /api/word/guess`, same-origin JSON only). Games are kept in `word-games.json` beside the settings file (mode 600, 400 days); names live only there. The word lists (`src/word-lists.ts`): any five-letter word in the Letterpress word list (CC0) is accepted as a guess, except a short blocked list; the 2,100 answers are the most frequent of them in spoken American English (SUBTLEX-US counts), with plurals, past tenses and rude, slang, archaic and foreign words taken out by hand. Checked in Chrome at 1920x1080 at all three text sizes by `scripts/word-wiring.mjs`; touch at the screen is not yet seen.

### Lightkeeper (Apps)
Mantel's own arcade game (the games thread, David 2026-12-14; named Lightkeeper by David the same day), an original take on defending a town from the sky. Apps > **Lightkeeper** opens it one step in, with the same filled **Close** at the top right as the other apps (Escape works too). Tap your name (the calendar's people, or Guest), then **Play**. Comets fall on six houses either side of a lighthouse; a tap on the sky opens a shield of light there for under a second, and a comet that flies into it bursts. Its burst is a small shield of its own, so one well-placed shield can catch a cluster (25 points a comet, 50 for one caught by a burst). Each shield uses one of ten lights from the tower, shown top right; they fill back up on their own, about one a second. A wave ends when its comets are gone, with a bonus for each house still lit and each light left; every third wave puts one dark house back. From wave 3 some comets split in three on the way down, from wave 5 some are quick. The game ends when every house is dark; the card then shows the score, the wave reached and the family's best scores (Guest's games are not kept).

How it runs: the rules and the drawing are `public/sky-game.mjs` (no DOM, tested in Node); the page keeps one canvas and runs it at about 30 frames a second only while a game is being played and seen. It stops drawing when the page is hidden, Mantel sleeps or shows photos, or a ring, a timer's alarm, the Timers sheet or the viewer is on top, and the game then waits as Paused for a tap. Best scores are kept by the Pi server (`src/arcade-scores.ts`, `GET /api/arcade?game=sky`, `POST /api/arcade/score`, same-origin JSON only) in `arcade-scores.json` beside the settings file (mode 600); a score is whatever the page sends, as Mantel is the family's own screen. A game holds off the screensaver for at least 5 minutes after the last touch, like Daily word; leaving it ends the game without a score. No sound yet. In the code it is still `sky` (`public/sky-game.mjs`, the score key `sky`), so scores kept before the rename carry on. Checked in Node (`tests/sky-game.test.ts`, mutation-checked) and in Chrome at 1920x1080 at all three text sizes with real touch input (`scripts/sky-wiring.mjs`); touch on Mantel's own screen and the frame rate on the Pi are not yet seen.

### Duck Dash (Apps)
Mantel's second arcade game (the games thread, David 2026-12-14; named Duck Dash by David, first built as "Hop home"), an original lane-crossing game. Apps > **Duck Dash** opens it one step in, with the filled **Close** at the top right (Escape works too). Tap your name (the calendar's people, or Guest), then **Play**. A duckling starts in the meadow at the bottom and has to reach the nest across the top: over a five-lane street (cars, vans, bikes and a bus), along a footpath, then over a creek by hopping onto drifting logs. Tap above, below or beside the duckling to hop that way (the arrow keys work too). A vehicle, the water, riding a log off the edge, or the trip's 30 seconds running out costs one of three lives. Points: 10 for each new row reached, 100 for each duckling home plus 5 a second left, and 250 times the level when five ducklings are home; the next level is quicker (a tenth faster each level, up to double), with busier streets from level 3 and shorter logs from level 2. The game ends when the last life goes; the card then shows the score, the level reached and the family's best scores (Guest's games are not kept).

How it runs: the same plumbing as Lightkeeper. The rules and the drawing are `public/hop-game.mjs` (no DOM, tested in Node, `tests/hop-game.test.ts`, mutation-checked); the page keeps one canvas, runs it at about 30 frames a second only while a game is played and seen, and pauses it (until a tap) whenever the game is hidden or covered. Best scores are on the Pi's arcade board under the key `hop` (the level is kept as its "wave"). The holiday corner scenes step aside for both games' canvases. No sound yet. Checked in Chrome at 1920x1080 at all three text sizes with real touch input (`scripts/hop-wiring.mjs`); touch on Mantel's own screen and the frame rate on the Pi are not yet seen.

### Chess (Apps)
A 3D chess board for two people at the screen, or one person against the computer (David, 2026-12-20). Apps > **Chess** opens it over the whole main area with the filled **Close** at the top right; the rail stays. The menu has **New game**, **Continue** (the last game still being played), **Saved games**, **Players** and **Settings**.

- **Players** are Mantel's people (Skylight's names and colours, read from Mantel each time and never copied into the repo) plus guests added on the chess Players screen (up to 24, typed with the on-screen keys; renamed and deleted there), and a plain **Guest** that is always there. Each can have a preferred colour, which New game uses when they play the computer.
- **New game**: Two players (pick White and Black) or Against the computer (who is playing, which colour, and Easy, Medium or Hard). **Load a position** takes a FEN or a PGN game, typed or pasted, as the start.
- **Playing**: tap a piece, then a square; or drag it. The piece's legal squares show as dots (rings for captures); the last move, the picked piece and a king in check are marked on the board. Every rule is chess.js's: castling, en passant, promotion (a sheet asks which piece), check, checkmate, stalemate, insufficient material, threefold repetition and the fifty-move rule (the last two end the game at once rather than waiting for a claim). Moves animate in about 200 ms (Settings: Instant, Fast, Normal, Slow); taken pieces go to a row on the table along the taker's own edge, and the side panel shows them with the material lead.
- **Round the board**: both players with whose move it is, Check, and the computer's "Thinking"; the moves as numbered pairs (SAN), paged; |‹ ‹ › ›| or a tap on a move looks back at that position (no moves can be made until back at now); Undo and Redo (against the computer they step back to your move); Flip board; View from above or Standard view (a drag off the board also turns the view); Save (save under a name); Export (PGN and FEN, with Copy); Offer draw; Resign; Settings; New game. Resign and Delete ask first; New game leaves the game being played saved, to Continue later.
- **The computer** is Stockfish 19 (lite, single-threaded WebAssembly, `public/chess/vendor`), run in a Web Worker so the board stays smooth. Easy: Stockfish's weakest skill, a 3-ply search and four candidate lines, and about one move in four a lesser candidate on purpose (never one that walks into a mate it can see). Medium: skill 8, depth 10, up to 0.8 s. Hard: full strength, 2.5 s a move. It waits at least about a second before moving, so it does not snap back. It takes a draw only when it is not clearly better (more readily on Easy). `scripts/chess-strength.mjs` plays the levels against each other.
- **Saving**: every move is saved at once, before it animates, to `chess.json` beside the settings file on the Pi (mode 600, written whole through a temporary file), with the guests, colour preferences, settings and the last New game choices. It is not in the browser's storage, so rebuilding the kiosk's profile loses nothing. At most 100 games; a full list says so instead of dropping one. Saved games pages five at a time with Continue/Open, Rename and Delete.
- **Settings**: sound, move speed, board (maple and walnut, or rosewood), pieces (boxwood and ebony, or ivory and rosewood), which way the board faces (White, the player against the computer, or each turn), standard or top view, the default level, whether New game starts with the last players, and Graphics (Best, or Faster for a slow GPU: no soft shadows, lower resolution; applies next time Chess opens).
- **Sounds** are made in the page (Web Audio, wooden knocks and short tones), at the screen's volume, with an Off switch.

How it runs: chess is its own page, `public/chess/` (plain ES modules, no build step): `game.mjs` (the game over chess.js: undo/redo, looking back, captures, endings, PGN/FEN, the saved form), `engine.mjs` (UCI, the levels), `scene.mjs`, `pieces.mjs` and `textures.mjs` (Three.js r187: lathed and carved Staunton pieces, a procedural wood board with A-H and 1-8, soft shadows and reflections; it draws only while something moves), `ui.mjs` (the panels and sheets as escaped HTML), `sound.mjs` and `main.mjs`. Mantel shows it in a frame (`placeChess` in `public/panel.mjs`) and sends it the people, the text size and the volume; the page sends back a touch every 2 s while used (touches in a frame never reach Mantel), and Close. Left alone, Mantel goes back to the calendar after 20 minutes (the game is already saved). The Pi server serves the page and its vendored files from fixed lists, and keeps the saves (`src/chess-store.ts`; `GET /api/chess`, `GET /api/chess/game?id=`, `POST /api/chess` with op save, rename, delete, guests, prefs or settings, same-origin JSON only, every field checked and refused rather than trimmed). The libraries are vendored by `scripts/chess-vendor.mjs` from npm at pinned versions with their sha512 checked (`--check` compares the copies); licences are beside them (`public/chess/vendor/README.md`: Three.js MIT, chess.js BSD-2-Clause, Stockfish GPL-3.0, shipped unmodified as its own program with its licence and source link). Tests: `tests/chess-game.test.ts`, `chess-engine.test.ts` (the real engine in a child process), `chess-store.test.ts`, `chess-ui.test.ts`, mutation-checked. `scripts/chess-wiring.mjs` plays it by touch in Chrome (39 checks). Not yet seen: the Pi 5's GPU drawing it (Graphics: Faster is there for that), and touch at the screen.

### Family trivia (Apps and phones)
A trivia game for everyone in the room (2026-12-13): questions on Mantel, answers from phones. Apps > **Trivia** opens it one step in, with the same **Close** at the top right as Daily word. Pick a category (Everything, Science, Geography, History, Sports, Movies & TV, Music, Games, Animals, Books & Art) and 10 or 20 questions, then **New Game**: Mantel shows a code to scan, which opens `/app/trivia` on the phone site (Cloudflare Access, family only; also under More). A phone joins as the person it picked once (the same pick as Polls), and **Start** opens the first question. Each question has 20 seconds and four answers, lettered A to D in four colours (the phone's buttons match); Mantel shows who has answered, then the right answer, who picked what and the scores. A right answer earns 50 to 100 points, more the sooner it came. A question ends early once everyone has answered. After the last one Mantel names the winner; the wins board on the setup screen keeps count. **End Game** asks first. During a game Mantel holds off the screensaver for up to 15 minutes since the last touch, because nobody touches it while answering.

How it runs: the game lives in the Worker's family room (`worker/trivia.ts` rules, `worker/family-room.ts` keys `trivia:*`), so phones and Mantel see one game. The Pi reads it through `src/trivia.ts` (`GET /app/room?parts=trivia`) about once a second, and only while the Trivia screen is open and showing; a ring or a timer's alarm on top pauses the reads. Mantel's buttons go to `POST /app/room/trivia` with the display's token only; phones answer only as a signed-in person (`worker/trivia-page.ts`, no script: the page follows the game with a meta refresh that never reloads while a question waits for that phone's answer). Nobody reads the right answer while its question is open. An answer names its question, so a stale page never answers the next one, and counts once. Questions (`worker/trivia-bank.ts`, generated) are a snapshot of the Open Trivia Database (opentdb.com) under CC BY-SA 4.0: multiple choice, easy and medium, with Politics, Celebrities and Anime left out and questions that date ("currently", recent years) dropped; recently asked questions are picked last. **Extra questions (optional):** a household can keep a larger question set of its own in a private R2 bucket bound as `TRIVIA_EXTRA` (in `wrangler.local.jsonc` only; see `wrangler.example.jsonc`). Layout: `trivia/index.json` = `{"v": 1, "credit": "a short credit line", "chunks": {"science": 3, ...}}` and `trivia/<category>-<n>.json` arrays of `{id, c, q, r, w}` with ids starting with `x` (`worker/trivia-extra.ts`). New Game reads the index and chunk 0 of the category (keep the best questions there), and one random later chunk only when fewer than 60 of chunk 0's questions are still unasked; Everything reads two categories. Each question is checked as it is read (lengths, four different answers, no hidden characters) and bad ones are skipped; an unbound, missing or broken bucket means the built-in bank alone. While a game uses any extra question, Mantel adds the bucket's credit line under the setup screen's credit. Checked with a fake bucket (`tests/trivia-extra.test.ts`) and in workerd with a real local R2 binding. Checked in workerd (`tests/trivia-worker.test.ts`) and in Chrome at all three text sizes (`scripts/trivia-wiring.mjs`, with the game faked); touch at the screen and real phones are not yet seen.

### Doorbell: a Ring popup (optional)
When someone presses a Ring doorbell, Mantel shows "Someone's at the door" with the doorbell's name, the time and
one frame from its live view, over whatever is on screen, lighting a dark screen at any hour. It closes on Close or
after two minutes, with a "ding-dong" chime from the monitor's speakers (made in the page, no sound file; Settings >
General > Doorbell sound turns only the chime off). Rings only, never motion. Settings > General > Doorbell turns it off; Settings > General > Status
says whether it is working. Setup: docs/runbook.md, "Doorbell: set up" and "Doorbell: ring alerts".

- **Where rings come from** (2026-12-07): ring.com's own browser alerts. Ring stopped delivering push alerts to
  ring-client-api's sign-up (tested with its push library fixed), but still delivers them to a real ring.com browser
  sign-up. So `mantel-ring-alerts` (`src/ring-alerts-cli.ts`, `deploy/pi/mantel-ring-alerts.service`, a desktop-user
  service) keeps a Chromium app window signed in to ring.com open, minimised by `deploy/pi/labwc-rc.xml`, and reads the
  alerts Chromium hands to the desktop's notification service (D-Bus `Notify`, via `dbus-monitor`). Only Chromium's
  "Ding Alert" from account.ring.com counts. Each ring is posted to the doorbell service on 127.0.0.1; it checks in
  every minute, and Status says "Not getting rings" when it goes quiet. The ring.com sign-in lives in that browser
  profile on the Pi only. If ring.com changes the alert's wording, rings stop (Status still says Working): the
  service's journal shows no "a ring from ring.com" line for a real ring.
- A separate service, `mantel-ring` (`src/ring-cli.ts`, `deploy/pi/mantel-ring.service`), under its own user, so Mantel's server never sees the Ring token. It uses [ring-client-api](https://github.com/dgreif/ring) 14.3.0, pinned in
  `ring/package-lock.json` and installed on the Pi with no install scripts. Ring has no public API; this library is
  reverse-engineered and can break when Ring changes things. Its push library, `@eneris/push-receiver`, is lifted from
  4.3.0 to 4.4.0 with an npm override (`ring/package.json`): 4.3.0 cannot decrypt Ring's alerts since FCM added a
  second part to the `crypto-key` header in 2026. The library's own log, silent by default, goes to the journal with
  anything token-like cut out.
- The token is kept in `/var/lib/mantel-ring/token` (mode 600), written whole and renamed into place each time Ring
  rotates it. It is never logged or sent anywhere but Ring.
- The picture is one frame from live view (`ffmpeg` on the Pi turns it into a JPEG), because a battery doorbell without
  Ring Protect has no picture of the ring itself. A picture older than the ring is never shown. Pictures are kept in
  memory only, the latest ring's, for ten minutes.
- The service answers only on 127.0.0.1:8790, only to Mantel's own page, and only reads (`GET /ding`, `GET /ding/<id>.jpg`),
  except `POST /alert` and `POST /alive` from the ring-alerts service, which are refused when they carry an Origin
  (every page sends one). A program on the Pi could fake a ring; it could only open the popup and take one picture.
  Two reports within 30 s are one ring.

## With no internet

What the screen does when the Pi's network is up but nothing past the router answers (the Worker, Skylight, the
weather), as the code is today (2026-12-17):

- **Calendar**: the last good week stays, marked with its time, for up to six hours (see The panel).
- **Slideshow**: keeps playing from the Pi's own copy of the photos.
- **Weather**: a reading older than three hours is dropped, so the weather hides.
- **Daily word, Lightkeeper, Duck Dash and Chess**: run wholly on the Pi (the day's word comes from Mantel's own date;
  scores are kept in files on the Pi), so they carry on as normal.
- **Dad jokes**: the hand-picked list ships with Mantel (`public/jokes/jokes.json`), so they keep their turn on the
  corner card.
- **Quotes**: the last set that arrived stays, even yesterday's, and the Worker is asked again every 15 minutes.
- **Today in history**: with no live lines for the day, the card falls back to the bundled, hand-read snapshot
  (`public/history/on-this-day.json`).
- **Countdowns**: the last list read stays, and the page counts it down on Mantel's own clock and time zone.
- **House guide**: the last guide read stays, and a babysitter's or house-sitter's part still ends on time by Mantel's
  own clock. A copy is kept on the Pi (`house-guide.json` beside the screen settings, readable by the service's user
  only), so it is there after a restart too. Ticks and the guest Wi-Fi code need the internet.
- **Polls**: the last copy stays on screen, but a vote is refused (votes go to the Worker).
- **Trivia**: stops. The game lives in the Worker's family room; after 15 seconds without a read Mantel shows the
  trouble.
- **Texts, House, the doorbell and the apps** stop, and the viewer says "No internet".
- **Changes** to events and meals are refused, never queued to send later.

The kept copies of quotes, history, countdowns and polls are held in the Pi server's memory, so a restart while
offline clears them (history then shows the snapshot; quotes, countdowns and polls show nothing until a read works).

## Wi-Fi on Mantel

Settings > General > **Wi-Fi** changes the network Mantel is on (David, 2026-11-29; built 2026-12-02). It is for a
new router or password, not first-time setup: Mantel must already be on a network to be set up at all.

- **The line** reads the network Mantel is on ("Not on Wi-Fi", or "Joining..." while a join runs) and opens a sheet.
- **The sheet** lists the networks nearby from a fresh scan, strongest first, six a page (‹ Page 1 of 2 ›), each with
  "Saved", "Password" or "Open" and its signal in words. The one in use and 802.1X ("work sign-in") networks cannot be picked;
  hidden networks are not listed. Look again scans again. Names are read in UTF-8 (`nmcli` runs with
  `LC_ALL=C.UTF-8`, 2026-12-03): in the plain C locale glib turned a phone hotspot's curly apostrophe into "?", so Mantel asked to join a name that does not exist.
- **A secured network** opens a password step with the on-screen keyboard. It shows dots unless **Show** is On, and has a
  **#+=** page with every symbol a WPA password may hold. Join is off until the password is 8 to 63 characters (or 64
  hex digits). An open network joins at once.
- **A saved network** (the Pi has a profile for it; David, 2026-12-03: "why isn't the password saved") joins at once
  with no password step: the server brings up that profile (`nmcli connection up uuid …`), so its saved password and
  settings, such as a pinned access point, are kept. The newest profile wins when several share a name; a profile's
  network name is read from the profile, not its name. If the router turns it away, Try again asks for the password
  and joins the usual way. The profile is never deleted by a failed saved join.
- **Joining** shows no Close and says it can take up to 3 minutes. Then either "Mantel is on X now." with Done, or
  why it failed and where Mantel is now, with Try again (the password stays typed, to fix it). NetworkManager says
  "secrets were required" both for a wrong password and when the access point never lets Mantel in, so the screen
  says "Mantel couldn't join X. The password may be wrong, or Mantel can't connect to that network." (seen at the
  screen 2026-12-02). Where it is: "Mantel is back on Y.", "Mantel is still getting back on Y." (the old network is
  not up yet), or, when Mantel refused before trying (an old list, a busy join), "Nothing changed. Mantel is still
  on Y." A list over 10 minutes old asks for Look again ("This list is out of date.").
- **Fallback:** the server asks NetworkManager to join and waits up to 60 s. If that fails, or Mantel lands on
  another network, it deletes the profile this join made (a profile saved before is kept), asks for the old one, and
  keeps checking every 3 s for up to 90 s until a Wi-Fi profile is fully up: at the screen the first ask timed out and
  NetworkManager's own retry had the old network back 20 s later. So a typo does not strand Mantel. A new network
  that joins but has no internet counts as joined.
- **Reconnect watchdog (2026-12-02):** once a minute the server reads the Wi-Fi device's state. After 2 minutes
  `disconnected` (not while connecting, never during a join) it asks NetworkManager to bring up the Wi-Fi profile used
  last that is set to connect by itself, then waits 2 more minutes before asking again, and logs
  `wifi: off Wi-Fi for 2 minutes; asking to rejoin the last network`. Why: at the screen the router turned the Pi away a
  few times in a row, NetworkManager recorded that as "no secrets" and stopped retrying, and Mantel stayed off Wi-Fi
  for 35 minutes. On only with `MANTEL_WIFI=on` (it uses the same polkit rule).
  **No address (2026-12-04):** the watchdog also reads the kernel's addresses for the Wi-Fi device. When NetworkManager
  says `connected` but the device has had no IPv4 address for 2 minutes, it brings the profile that is up (else the
  last one) up again, which starts a fresh DHCP lease, waits 2 more minutes before asking again, and logs
  `wifi: on Wi-Fi with no address for 2 minutes; asking to rejoin the network`. Why: the Pi's address expired exactly
  24 hours after boot although NetworkManager had logged two renewals; Wi-Fi stayed joined, so the disconnect check
  never fired and Mantel sat off the network for 20 minutes until a power cycle.
- **HDMI hold (2026-12-14):** a small root service (`deploy/pi/mantel-hdmi-hold.sh`, `.service`; installed by hand, see
  docs/runbook.md, "The wall flashes blue in sleep") that marks the monitor's HDMI port as always connected at each boot.
  Why: the monitor dropped off HDMI 8 seconds after the screen went off and came back as a new, lit screen, so Mantel
  flashed all night. After moving the cable, restart the Pi.
- **CPU log (2026-12-12):** a separate service (`deploy/pi/mantel-cpu-log.sh`, `.service`; installed by hand, see
  docs/runbook.md, "Is the Pi busy? The CPU log") that writes one line every 30 s: CPU busy share, load, temperature,
  throttle flags, wayvnc's share and the busiest processes, Chromium named by type and profile. It acts on nothing.
  Why: video in the viewer is software-decoded on the Pi 5 (no H.264 hardware decode), and a Pi Connect screen share
  looks choppy even when Mantel is smooth; the log tells the two apart after the fact.
- **Throughput watchdog (2026-12-08):** a separate root timer (`deploy/pi/mantel-wifi-throughput.sh`, `.service`,
  `.timer`; installed by hand, see docs/runbook.md, "Slow Wi-Fi: the throughput watchdog"), on whether or not
  `MANTEL_WIFI` is. It runs every minute. Every 15 minutes it downloads 2 MB from Cloudflare's speed test (about 190 MB
  a day); over 4 s, a failed or a short download is slow. In between it only pings the router. A slow download or a
  silent router is then judged: router answers but 1.1.1.1 does not = the internet is down, nothing done; router silent
  too = the Pi's own link is dead (2026-12-13: still joined, nothing got through, ssh from the Mac timed out); both
  answer = the slow-download stall. Unless the internet is down, 3 more probes 1 minute apart must be bad too (about
  3 minutes; it was 9 until 2026-12-13, sized for 2026-12-08 collapses that turned out to be Pi Connect screen sharing),
  and the fault is judged again. Then it reloads the Wi-Fi device's driver (`modprobe -r` its holders such as `brcmfmac_cyw`, then the
  driver, then loads both), waits up to 2 minutes for NetworkManager to rejoin and probes up to 3 times a minute apart;
  still slow, or still off Wi-Fi, it reboots. Caps: 3 reloads and 1 reboot a
  day (a reload that left the Pi off Wi-Fi may always reboot). It watches whichever Wi-Fi device is connected, so a USB
  adapter is covered; `WT_MODE=watch` only logs, `WT_MODE=off` stops it. Why: the built-in chip stalled three times in
  two days, mostly during long streaming in the Apps viewer, while still joined and answering ping, so the reconnect
  watchdog never fired; a reboot fixed it each time. Whether a driver reload alone fixes the stall is not known yet:
  the log will say.
- **No duplicate-address check (2026-12-05):** `deploy/pi/networkmanager-mantel.conf` (installed by hand, see
  docs/runbook.md) turns off NetworkManager's IPv4 duplicate-address detection. It reported a conflict with no real
  device behind it and deleted the Pi's route for the home network, so replies to the Mac went through the router and
  about 1 `ssh pi` in 25 was reset.
- **The password** goes from the page to the server in the join's body and from there to `nmcli` on its standard
  input (`--ask`), never on its command line (any user on the Pi could read that in the process list). It is never
  logged, stored by Mantel or sent back; NetworkManager keeps it in its profile. Network names are not logged either.
- **Permission:** the server runs as `mantel` with `NoNewPrivileges`. A polkit rule, `deploy/pi/50-mantel-wifi.rules`,
  lets only that user scan (`wifi.scan`), join (`network-control`) and save or delete a profile
  (`settings.modify.system`). David chose this over a root helper (2026-12-02): NetworkManager keeps the old profile,
  so the fallback needs no separate process. Trade-off: that user may change any saved network profile.
- **Routes (127.0.0.1 only):** `GET /api/wifi` (`{available, current, busy}`), `GET /api/wifi/networks` (a fresh scan:
  `{ok, networks: [{ssid, signal, secure, enterprise, current, saved}]}`), and `POST /api/wifi/join` with `{ ssid, password }`
  (same origin, JSON, at most 1 KB): `{ok: true, current}` or `{ok: false, reason, back, tried, previous}` (`tried`: NetworkManager
  was asked; `back`: the network it is on after the undo, or null; `previous`: the one before). A join is only for a
  network in the last scan (10 minutes, else `stale`), one at a time (`busy` meanwhile).
- **ssh and Pi Connect drop during a switch**, and come back only if Mantel lands on a network the Mac can reach.
  After a drop on 2026-12-02 Pi Connect stayed signed in but "Subscribed to events: no" until
  `systemctl --user restart rpi-connect` (run over ssh as the Pi's login user); Mantel's service cannot restart it.

Turning it on and the first test at the screen: [docs/runbook.md](docs/runbook.md), "Change the Wi-Fi from the wall".

## Kiosk (Raspberry Pi OS)

On an x86 PC (Debian 13 with labwc, beside Windows), the same code and deploy work; what differs is in
`docs/linux-pc.md`.

Checked on a Raspberry Pi 5 (Debian 13, labwc desktop) on 2026-11-14: a reboot with nobody touching the Pi came up
showing the slideshow on the monitor. Photos only; video is not tested there.

1. **The server, as a service** (`deploy/pi/mantel-screensaver.service`, runs as the `mantel` user, restarts on
   failure). Copy it to `/etc/systemd/system/`, then `sudo systemctl daemon-reload` and
   `sudo systemctl enable --now mantel-screensaver.service`. It reads `SCREENSAVER_MEDIA_DIR=/var/lib/mantel/photos`,
   the photo job's cache (see `docs/photo-job.md`). The page re-reads the photo list every 10 minutes, so a new photo
   shows up within about 10 minutes of the cache changing.
2. **The browser**, full screen (`deploy/pi/mantel-kiosk.sh`, installed as `~/bin/mantel-kiosk.sh` and made
   executable). The command is `chromium`; Debian 13 has no `chromium-browser`. `--password-store=basic` and a
   separate `--user-data-dir` keep the desktop's password keyring from popping up over the slideshow.
3. **Start it at login** without touching the desktop's own autostart: copy `deploy/pi/mantel-kiosk.desktop` to
   `~/.config/autostart/` and put the desktop user in the `Exec` path. Raspberry Pi OS's labwc runs that folder
   through `lxsession-xdg-autostart`. Do not create `~/.config/labwc/autostart`: it can replace the system file that
   starts the panel and wallpaper. The Pi must log in by itself (`sudo raspi-config nonint get_autologin` prints `0`).

An optional desktop icon that starts it by hand is `deploy/pi/mantel-kiosk-icon.desktop` (see `docs/runbook.md`).

To undo: delete the `.desktop` file and reboot. To leave the kiosk while it runs: Alt+F4, or `pkill chromium` over SSH.

For video, add `--autoplay-policy=no-user-gesture-required`. Disable screen blanking in the OS, or the panel may sleep
regardless of the slideshow; that was not checked on this Pi.

## Measuring Mantel

Whether Mantel is smooth and stays within memory, measured on the Pi itself against lines set before
measuring: swipe frames at least 95% on time (a frame is late past 25 ms, one and a half frame times at
60 Hz, since frame times wobble around 16.7 ms); the 95th percentile of tap to screen under 100 ms; no
freeze over 200 ms; over 24 hours, free memory never under 150 MB, Chromium's memory growing under 5 MB
an hour, and no out-of-memory kills. From the Mac, inside the repo, after `npm run deploy:pi`:

```
npm run measure -- on          # flags "on" and "port", installs the kiosk script, reboots the Pi
npm run measure -- drive 3     # three scripted runs; every write from the wall is refused meanwhile
npm run measure -- port-off    # closes the debugging port (reboots); the page keeps recording
npm run measure -- memory 24   # samples memory every second for 24 hours
npm run measure -- status      # what is on, and the last memory sample
npm run measure -- fetch       # copies the results to measure-results/ (git-ignored); asks for the Pi's sudo password
npm run measure -- report      # pass or fail per line
npm run measure -- off         # everything off; reboots if the port was open
```

`fetch` also checks the kernel log for out-of-memory kills (the Pi writes the file itself, so the sudo
prompt stays on your terminal and never lands in a result) and saves the kiosk service's start times. The
report ignores long frames in the minute after a start, since Chromium's first page load after a boot is
slow and says nothing about Mantel in use, and it prints "not checked" and fails the kill line when the
kill check did not run.

- **Flags.** Three files in `/var/lib/mantel-screensaver/measure/`, created and removed only with sudo; the
  page can read them, never set them. `on`: the page (`public/measure.mjs`) records the gaps between frames
  while a swipe, tap or key is answered, the browser's own tap-to-screen times (Event Timing) and freezes
  (long animation frames), and posts them every ten seconds; the server (`src/measure.ts`) keeps numbers
  and fixed names only, never text from the page, in `page-<date>.jsonl`, capped at 50 MB. `drive`: every
  write route on the Pi answers 503 before anything is sent, so a scripted run can never change Skylight.
  `port`: the kiosk script starts Chromium with `--remote-debugging-port=9222`, which Chromium binds to
  127.0.0.1 only. The server finds the folder through `MANTEL_MEASURE_DIR`, set by a systemd drop-in that
  `on` adds and `off` removes; unset, measuring is off for good.
- **The driver** (`src/measure-drive.ts`) runs on the Mac, because the Pi's Node (Debian 13 ships 20) has no
  built-in WebSocket. `drive` opens an ssh tunnel that listens only on the Mac's own address
  (127.0.0.1:19222) to the Pi's 127.0.0.1:9222, and closes it after. The page times itself, so where the
  driver runs does not change the numbers. The driver refuses to start unless the Pi reports both `on`
  and `drive`, clicks only selectors on a fixed list (rail, week arrows and Today, day cards, the meals
  line, meals on the Meals screen, Close), and checks each element's data for a write before clicking.
  One run: 8 weeks forward and 8 back, each day's sheet, the meal sheet, the Meals screen, Photos.
- **Memory** (`src/measure-memory.ts`) is Chromium's summed Pss from `/proc/<pid>/smaps_rollup`, plus
  `MemAvailable` and swap in use, every second. It runs as the kiosk's user, the only one who can read
  Chromium's processes; `procs` in the CSV shows how many it found.
- **The report** (`src/measure-report.ts`) judges the memory trend only over the full 24 hours: a straight
  line through a few seconds only extrapolates noise.
- **Checked:** unit and route tests against fakes; and once, the real server, page and driver with headless
  Chrome and a fake week in the cloud sandbox (not on the Pi): the driver swiped the weeks, opened and
  closed the sheets, the page sent its batches, the sampler read real `/proc`, the report ran. Not yet run
  on the Pi.
- The kiosk script now carries the port rule; `on` installs it as `~/bin/mantel-kiosk.sh` and keeps the old
  one as `~/bin/mantel-kiosk.sh.before-measure`. Without the flag it behaves as before.

## Security notes

- Binds to loopback by default and rejects any request whose `Host` header is not loopback or explicitly allowed, so a web page cannot read your photos through DNS rebinding.
- The browser never sees file paths. Media is addressed by an opaque id. Symlinks inside the media folder are ignored, and the real path is re-checked when a file is served.
- The Pi's local server writes nothing of its own beyond its settings file, its places file and, when phone uploads or USB import are on, `upload-…` and `usb-…` photos and their thumbnails in the photo folder, with a phone photo's full size in `.originals` until the NAS has it (and the USB picker's small copies in its private `/tmp`; it never writes a stick), and removes those same `upload-…`/`usb-…` photos when someone deletes one on Mantel (see "Photos from a phone": a separate listener with its page and one route only). Its event routes pass an add, change or delete on to the Worker, which checks it again (see "Changing the calendar" below).
- No credentials, hosts or personal paths belong in this repo. Use environment variables.
- **Before every push** (2026-12-08, when work moved to this public repository): `.githooks/pre-push` refuses a push that carries the old private repository's history, that gitleaks flags, or that holds a household term (a name, street, town and so on) in an added line, a file name or a commit message, checked commit by commit (`scripts/privacy-check.mjs`). The terms list is never in the repo: `privacy-terms.local.txt` at the repo root (one term per line, ignored by git), or a hashed copy made from it with `node scripts/privacy-check.mjs --make-hashes privacy-terms.local.txt` and named by `MANTEL_PRIVACY_HASHES`, so a machine that only checks never holds the terms. It prints where a hit is, never the term. With no list, an empty list or no gitleaks, the push is blocked. Turn it on once per clone with `git config core.hooksPath .githooks` (the pre-commit secret check comes with it). It matches whole words only: it does not see a term inside a longer word, in pictures or other binary files, a term that is not on the list, or text typed on GitHub (PR titles, descriptions, comments); check those by hand. A pushed commit cannot be taken back, so never push with `--no-verify`.

## Not verified

- Video playback in a real browser (the test browser used here had no video codecs). Photos are verified.
- A touchscreen. Anything on a Raspberry Pi other than the photo path and the kiosk start-up above (screen blanking, a very long run, a power cut).
- Idle handling (showing the screensaver only when the calendar is idle) is not built yet; it arrives with the display app.

## Worker

`worker/` is Mantel's Cloudflare Worker. It has `GET /app/week`, the Skylight sign-in page (`/app/setup/skylight`), the calendar
write routes (`/app/events`) and a small add-event page (`/app/add`). Underneath it are two
Durable Objects:

- `SkylightSession` holds Mantel's own Skylight sign-in and is the only code that talks to Skylight, through the pinned
  [`@davidwoods/skylight-mcp`](https://www.npmjs.com/package/@davidwoods/skylight-mcp) library. Mantel only reads Skylight.
- `GoogleSession` holds Mantel's Google access and is the only code that talks to Google Calendar. Mantel reads and
  writes one Google calendar, the one made for Mantel. See "Google Calendar" below.

### The phone site (`/app/`)

The phone site can have an address of its own on a domain you keep in Cloudflare (2026-12-17): a custom domain on
the Worker, added as a second hostname on the same Access application, so the token and its audience do not change;
the bare address and `/app` open Home. Point the Pi's `MANTEL_WORKER_URL` at it so Mantel's QR codes use it.
The `workers.dev` address keeps working. Steps in [docs/deploy.md](docs/deploy.md), step 7.

The pages a person opens on a phone are one website (David, 2026-12-04): every page under `/app/` shares one frame
(`worker/page-shell.ts`) and one set of design tokens, light and dark (`worker/design-tokens.ts`; contrast is worked out
in `tests/design-tokens.test.ts`). The styles are in `worker/page-style.ts`, and no page has a colour of its own.

- **Home** (`/app/`, `worker/home-page.ts`; 2026-12-22, reversing 2026-12-05's "no home page"): the next event, the rest
  of today, tonight's dinner, notes, open polls, and what is coming up. Every part is read at once with its own time
  limit, and one that fails is named while the rest shows. A part with nothing to say is left out.
- **Navigation:** five tabs on a phone (Home, Calendar, Meals, Photos, Family), with settings behind the person button at
  the top right. On a wide screen a left sidebar groups the pages by subject (David, 2026-12-28): Home, Calendar and Meals;
  Family (Photos, Notes, Polls, Countdowns); House (Lights and heat, House guide); Settings, which holds Notifications and
  Manage. Family's own page has no row there, because the sidebar already lists what is on it. The current
  page is marked `aria-current`. A page one level down has Back at the top left, naming where it goes (2026-12-23). A job
  (adding, changing, deleting) has Cancel there instead and no tabs; Cancel asks before it drops something typed.
- **iPhone patterns** (David, 2026-12-23) come from Apple's Human Interface Guidelines, the same on every page: Add is a
  + at the top right, an on-or-off setting is a switch, a sheet closes with a swipe down, a delete is red words on a light
  tint, and text follows the phone's Text Size. `tests/phone-ios.test.ts` holds them.
- **Calendar** (`/app/calendar`, `worker/calendar-view.ts`): List (two weeks, day by day), Week and Month (a grid with a dot
  for each person, and the picked day under it), and one filter button that
  opens the list of people. The view, the day and the person are in the
  address, the person as a place in Skylight's list and never a name. It turns up to a year either way.
  Tonight's dinner opens that meal. An event, a meal or the add form opened from here or from Home remembers the page it
  was opened from (`worker/came-from.ts`, in the address): Back returns there, and View Calendar opens the same view and day.
- **Family** (`/app/family`): the house, the house guide, notes, polls and countdowns, and trivia while a game is on. Games
  that play only on Mantel are not listed (David, 2026-12-23).
- **Settings** (`/app/more`, the old More address): the name this phone uses, Notifications, Calendars, Who can text
  Mantel, Manage, and Sign Out (Cloudflare Access's own address; Mantel has no session of its own).
- **Settings save on the tap** (David, 2026-12-24: "that action of toggle on is the save as well"): an on/off setting is a
  switch, and a pick-one setting is a list with a tick on the current choice. Neither has a Save button. A form you type in
  still has one, and a change to Skylight still shows a preview first. `tapSwitch` and `pickList` in `worker/page-shell.ts`.
- **Buttons:** one filled button per view, the rest outlined. Only the navigation is pinned; other actions sit under what they
  act on.
- **What needs attention** shows at the top of Home when a Manage check fails, waiting at most 2.5 seconds for the
  checks. Calendar and Meals run them only when their own read fails, to say why.
- **Going back is quick** (David, 2026-12-31): Home, Calendar and Meals keep Skylight's last events and meals for up to a
  minute (`worker/kept-answers.ts`, in the session object's memory, never stored), so a page opened again doesn't wait for
  Skylight. Any change made through Mantel, on a phone or in the kitchen, clears it, and a failed read is never kept. The
  cost: a change made in the Skylight app can show up to a minute late on these pages. The first page opened, a view not
  opened in the last minute, and the first page after a change wait as before. Changing, deleting, Ask Mantel, the kitchen
  and Manage's checks always read live. With changes going to Google (`WRITE_BACKEND`), nothing is kept.
- **A window left open brings itself up to date** (David, 2027-01-01): Home, Calendar and Meals look again when you come
  back to them after a minute away, and every ten minutes while they are on screen, so the day and "in 30 minutes" stay
  true. The page changes in place: no flash, and the scroll stays. It waits while a sheet is open or words are typed.
- **The last day of a repeating all-day event:** Skylight leaves it out when asked from that very day (New Year's Day
  2027). The library (1.38.1) asks from the day before and drops what had ended, for every screen.
- **Ask Mantel** (`/app/ask`): a field on Home that answers questions about the calendar, meals and countdowns. See
  [Ask Mantel](#ask-mantel-2026-12-23).
- **Scripts:** every page works with none. `/app/shell.js` (`worker/shell-script.ts`) rests a form's buttons once it is
  sent and registers the service worker. With no connection it doesn't send the form: the words stay and a line says
  nothing was sent (nothing is kept to send later). The add and change forms add `/app/where.js`, and Notifications its own.
  A page that follows something (Trivia, a note on its way, Mantel's volume) adds `/app/follow.js`
  (`worker/follow-script.ts`): it updates in place, keeps the focus, says when it may be out of date and rests in the
  background; with scripts off it reloads on a timer. All
  come from this Worker and the CSP allows nothing inline. The settings pages, where keys are typed, run no script.
  A tapped link answers at once: its tab is marked, a line runs along the top when the page takes over 0.3 seconds, and a
  second tap on the same link within 8 seconds doesn't start the wait over.
- **No dead ends:** the Home Screen app has no address bar and no Back, so a person's browser never gets bare text. No
  sign-in gives a page with a Sign In button (still a 401), an address that isn't there a page with Go Home, and a page
  that breaks says so and, after a save, to look before trying again (`worker/plain-page.ts`, `worker/index.ts`; the log
  gets the kind of error only). Scripts and Mantel get JSON or the short text as before.
- **Adding photos, checked in Chrome** by `node --no-warnings scripts/phone-photos-chrome.mjs` (not part of `npm test`).
- **Checked at iPhone sizes** in Chrome by `node scripts/phone-sizes-chrome.mjs` (not part of `npm test`): every page at
  320, 375, 390, 402 and 430 wide, light and dark, with large text, then Cancel, the sheets, offline, Skylight failing, dead ends, the keyboard and Tab. It is
  Chrome acting as a phone; Text Size, safe areas, the real keyboard, sign-in and notifications need a real iPhone.

**On the Home Screen** (2026-12-22): every page links a web app manifest (`/app/manifest.webmanifest`,
`worker/web-app.ts`), so Add to Home Screen gives a Mantel icon that opens full screen on Home
([steps](docs/setup.md#8-the-phone-site)). Everything stays behind Access, the manifest included, so its link sends the
Access cookie (`crossorigin="use-credentials"`) and the icons travel inside the page and the manifest as `data:`
images: an iPhone fetches an icon file without the cookie and would get the sign-in page. The CSP allows `data:`
images and the site's own manifest, nothing more. The one service worker shows notifications (below)
and, when a page can't be fetched at all, a "No connection" page that is part of the worker file. It keeps no family
page, so there is never a stale calendar, and it never touches a change being sent. The icon is
drawn by `scripts/make-app-icon.mjs`. A Home Screen app has no reload button: tapping the current tab reloads it.

**Notifications** (`/app/notifications`, in Settings; 2026-12-22): each phone turns them on for itself and picks from an
event in 30 minutes, a new note on Mantel, a poll vote, and the Smart Life plan ending (off at first, like the rest). Each is a switch and its tap saves: the first one asks the phone for permission and sends
one notification, "Notifications are on", and the last one off turns the phone off. If the first can't be sent, the switch
goes back off and says so (David, 2026-12-24, in place of Turn On, Save, Turn Off and Send Test). On an iPhone they work only in the Home Screen app (iOS
16.4 or later). It is standard Web Push, sent by the Worker itself with no push company in between
(`worker/web-push.ts`: RFC 8291 encryption and VAPID on WebCrypto).
- **`PushBox`** (`worker/push-box.ts`, binding `PUSH`, migration `v6`): one Durable Object with Mantel's push key pair,
  made there on first use and never returned, and the phones that turned notifications on. A phone's push address can
  send to that phone, so no route or log line has it. It sends to Apple, Google, Mozilla and Microsoft push services only.
- **Event reminders** run on that object's alarm, only while a phone wants them: it reads today and tomorrow every 10
  minutes, wakes when an event is 30 minutes off, and reads again first, so a moved or deleted event stays quiet. An
  event reminds once, known by title and start, never by id. All-day events have no reminder. An event added late
  reminds at the next read with the real minutes. If Skylight can't be read, the last good read is used.
- **Notes and votes** go to every phone that wants them except the person's own, once that phone has picked its name in
  Polls. A vote for the same choice again is silent; the last vote says who won.
- **Smart Life plan ending:** once per end date, at 9 AM two weeks before the date saved in Manage. The wake is
  `HomeSession`'s own alarm, moved whenever a new date is saved.
- A push does not pass through Access: someone taken off the family list keeps getting them until their device is
  removed on this page ([family access](docs/family-access.md)).

**Manage, status and settings** (`/app/setup`, from the 2026-12-04 design review; called Set up until 2026-12-07, the address kept) checks each connection when the page opens
and says Working, Having trouble (amber, 2026-12-09), Needs attention or Not set up for: Mantel (from its own health
report: once a minute the Pi sends `POST /app/wall-health` with how its calls to the Worker went in the last five
minutes, timed on the Pi to the last byte; a call over 5 s or some failures is Having trouble, most calls failing or no
report for 3 minutes is Needs attention; a Mantel on older software falls back to when it last called, quiet for 15
minutes), Skylight (signed in *and* a real read of today's calendar, timed,
8 s limit), where changes go (the write backend), Nest and Smart Life (with Tuya's free-plan end date), and, when the
optional `version_metadata` binding is in the config, which Worker build is live (small grey text at the bottom).
The status is a display only: no row opens anything; **Refresh** reloads. Sign-ins and keys sit in tabs under it
(David, 2026-12-05): **Home** (Nest and Smart Life keys, Connect Nest, Tuya's plan date), **Skylight** (the sign-in)
and **Photos** (the cloud copy). The tabs are radio inputs and CSS, so they need no script, and all are drawn in the
one load. The family's own settings are pages of their own since 2026-12-22, opened from Settings, with no status, keys
or sign-ins on them and none of the connection checks: **Calendars** (`?tab=calendars`: New events go to, the default
calendar for Mantel's add forms, where **No calendar** means the event is kept in Skylight only and is not copied to
Google; then the subscribed calendars) and **Who can send texts** (`?tab=texts`). `?tab=` also opens a Manage tab; the old addresses (`/app/setup/skylight`, `/app/setup/new-events`, `/app/setup/home`,
`/app/calendar-links`, `/app/texts/people`) redirect a signed-in person there, and the pages a form leads to
are unchanged. Manage is for a signed-in person only; the display's service token gets 403. Mantel's last call is
stored at most once a minute in the session Durable Object, as a time only.

The **Lights and heat** page (`/app/house`, David 2026-12-04; called House until 2026-12-28) shows the thermostats and lights Mantel's House screen shows,
with the same words and rules: a set point (− 68° +) and Inside on each thermostat card, Mode, Eco and the fan behind
**More**, and each light or plug with a switch. One tap changes a device, with no preview.
Each tap is a form post (`/app/house/thermostat`, `/app/house/switch`) answered by a redirect back to that
device on the page, so a reload never repeats it; a refused change comes back as one fixed sentence on the device it is
about, and a tap that got no answer says it may or may not have changed. Mantel's volume is last on the page. Taps need a signed-in person and this
Worker's own Origin; the display's token keeps using the JSON routes under `/app/home`.

The **Calendar** page (`/app/calendar`, 2026-12-04) lists the next 14 days of events with **Add an event** and **Subscribe to a calendar** (from a link)
in the heading. Events from a linked or other read-only calendar are plain rows
that say where they come from, with no chevron and nothing to open; events that have ended are dimmed. Tapping an event opens it with **Change**, then **Delete**, then Back.
Change opens the event's form (title, place, day, times, all day, who) and sends only the fields that changed; a
repeating event asks "Which ones?" (this one or all) with nothing picked, so the person always chooses. Delete
on a repeating event asks which ones (only this day, this day and later, all); a one-off goes straight to the confirm.
Both are a preview, then a commit through the library's write API, on the Skylight backend only. The event's id, date
and version travel only in the page's own form posts, never in an address, and the commit re-reads the day and refuses
an event that changed in the meantime. Only a signed-in person can change or delete; the display's token cannot.

The **Meals** page (`/app/meal-plan`, 2026-12-04; `/app/meals` stays the JSON route Mantel reads) shows
two weeks at a time, tonight's dinner first and whole, with arrows to earlier and later weeks (a year each way,
`?date=`) and **Add Meal**; a day ahead with nothing says "Nothing planned" with **Plan**, which opens
Add with that day and Dinner filled in (only a valid date and one of the four kinds are taken from the address). The
kind shows only when it isn't Dinner. A meal opens with its instructions and note as plain text, a button for
each https link in them that names the site it opens (three at most, in the phone's own browser), then **Change**, **Delete**, Back. Change covers the name, kind, who, the instructions (a recipe link, steps), and for a one-off the day;
Add covers the name, day, kind, who, instructions, and Every week (a switch)
until an end date at most a year after the first day (Mantel's fuller repeat form stays on Mantel). A repeating
meal asks which ones (only this day, this day and later, all) with nothing picked. Every write is a preview, then a
commit through the library's meal writes, Skylight backend only, signed-in person only; the meal's id, date and version
travel only in the page's own form posts.

An open meal also has **Like** and **Dislike** (David, 2026-12-24). Each person has one rating, saved on the tap under the
name picked on their phone (it asks once, as for polls); tapping it again takes it back. The list shows the counts, and
the open meal says who, there and on Mantel, where ratings are only shown. A rating belongs to the meal's name, not to one
day: every "Tacos" shares it, whatever the letter case, and a renamed meal starts without one. Ratings are kept in the
family room (`worker/meal-ratings.ts`), never in Skylight.

**Add Photo** on an open meal puts a photo of the dish there (David, 2026-12-24): on the meal only, never in Photos or the
slideshow. The phone draws it again at 1200 on its longest side and sends just that, so nothing larger, and no place or
time, leaves the phone. A meal holds six, newest first, by its name like the ratings; Mantel shows the newest on the open
meal. Tap a photo for **Remove Photo**, which asks first (**Yes, Remove**) and takes it off the meal; its stored copy stays, because the
Worker never deletes from this bucket. The pictures are under `meals/` in the photo backup's private R2 bucket
(`worker/meal-photos.ts`), count toward the same stop below the free 10 GB, and stop with the same switch on Manage.
There is no copy on the NAS. Without that bucket a meal has no photos.

The **Photos** page (`/app/photos`, 2026-12-23) works from anywhere: a signed-in person sees the photos the family added,
newest first, and adds more. The page's own script draws each picked photo again at the screen's size (1920 on its longest
side) with a small copy, which leaves its place and camera details on the phone; the Worker takes out any that are left,
and keeps both in the private R2 bucket of the photo backup (docs/photo-job.md). Mantel asks for new ones once a minute
and downloads them (`src/phone-photos.ts`), and the page says "On its way" until Mantel says it has one. The same file
sent twice is one photo. NAS photos stay at home and are not on this page. There is no Delete on the phone: a photo
deleted on Mantel leaves the page and never comes back, and its stored copy stays. It needs the backup bucket, and
adding stops while the backup is turned off on Manage, and before the bucket reaches R2's free 10 GB.

With a NAS, the phone then sends the full-size photo too (2026-12-23). It waits in the bucket until Mantel has carried it
to the NAS's photo folder and read it back whole, and is then deleted from the bucket. If only that part fails, the photo
is still added and the page says so, with **Try Again**. A full-size photo keeps its date and place, because it is the
family's own original. Setup: docs/photo-job.md, "Full-size photos".

Without a bucket, Family's **Photos** link opens the Pi's own upload page instead (see "Photos from a phone"), which works on
the home Wi-Fi only and sends nothing through Cloudflare. Set `PHOTOS_UPLOAD_URL` in `wrangler.local.jsonc` to that page's address
(for example `http://192.168.1.50:8789/`). Only plain http to a private address or a `.local` name is accepted;
anything else, or unset, hides the link.

### `GET /app/week?from=YYYY-MM-DD&to=YYYY-MM-DD`

Everything the display needs for one redraw. `from` defaults to today (in `SKYLIGHT_TIMEZONE`) and `to` to six days later; the
range may cover at most 14 days. The response has `generatedAt`, `today`, `range`, `sources`, and four sections: `profiles`,
`events`, `meals`, and `chores` (today only). Each section is `{"status": "ok", "items": [...]}` or `{"status": "unavailable"}`, so one
failed read does not blank the screen. `events` can also be `{"status": "partial", "items": [...]}`: Google's events were read and
Skylight's were not, and Mantel says some events could not be read.

A meal item is `{dates, title, category, recurring, description, note, profiles, repeat}`: `description` and `note` are the text typed in
Skylight (null when empty, unredacted, may contain links), `profiles` the names it is for, `repeat` how it repeats (library 1.28.0):
null for a one-off or a day edited on its own; `{every, interval, weekdays?, monthlyOn?, until}` for a rule; `{every: "other"}`
for a rule the library cannot describe. The Pi keeps `repeat` only whole (a malformed rule is null, never part of one). Meal ids,
profile ids and versions are not sent.

| Status | Body | Meaning |
|---|---|---|
| 200 | the week | At least one section was read |
| 400 | `bad_range` | Dates missing, impossible, reversed or more than 14 days |
| 401 | `access_required` | No valid Cloudflare Access token |
| 502 | `skylight_unavailable` | Every Skylight read failed and Google could not be read either |
| 503 | `signed_out` | No working Skylight sign-in, and Google could not be read either |
| 503 | `access_not_configured` / `not_configured` | Worker settings are missing; nothing is served |

- `sources` is `{"skylight": ..., "google": ...}`, each `ok`, `signed_out`, `unavailable` or `not_configured`.
- Events come from two places. The shared Google calendar is read from Google; those events have `"editable": true`.
  Everything else comes through Skylight with `"editable": false`. Skylight also syncs the shared calendar, so its copy of an
  event is left out when Google returned one with the same title and time. If Google cannot be read, Skylight's list is
  shown as it is. If Skylight is signed out but Google can be read, the shared calendar is still shown.
- Each event has `tags`: its people, then its labels, each `{label, color, person}`. The Worker matches colours by category id (two labels can share a name) and passes a colour only if it is six-digit hex; the ids themselves are not returned. An event on the shared Google calendar carries the tags of Skylight's dropped copy.
- No record ids are returned. Event ids change when an event's time is edited, so use `seriesId` to group a repeating event.
- Titles and locations are whatever the family typed. They arrive as JSON strings; escape them, never insert them as HTML.
- Responses are `no-store`. The display keeps its own last good copy.

### Access

Every `/app/*` request must carry a Cloudflare Access token (`Cf-Access-Jwt-Assertion`). Access puts it there for a signed-in
person and for a service token alike. The Worker checks the signature, issuer, audience and expiry itself, so a wrong or missing
Access policy does not open the data. With `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` unset, every `/app/*` request is refused.

```sh
npm run worker:build   # wrangler dry-run build, nothing is deployed
npm test               # builds with wrangler and runs the Worker in workerd against a fake Skylight
```

Why the Skylight client lives inside the object: Skylight's refresh tokens work once. If each request built its own client,
two requests could both send the old refresh token and one would sign Mantel out. One object means one client and one refresh.

- The library is pinned to an exact version (it is experimental; minor versions may break). A test fails on a range.
- Only `createSkylight` from the package root is imported. `nodejs_compat` is required.
- The object has no `fetch` handler and no method that returns a credential. Errors leave it as a name and a code only.
- One object per household, keyed by frame id. With no valid `SKYLIGHT_FRAME_ID` the Worker cannot reach it at all.
- Mantel needs its own Skylight sign-in. Never copy a credential from another app: the first one to refresh breaks the other.
- Sign-in is `/app/setup/skylight`, behind Access: start a sign-in, sign in at Skylight, paste the address Skylight ends on into a password field (POST body only). It uses the library's `/setup` entry (skylight-mcp, pinned at exactly 1.39.0). Every POST needs a same-origin `Origin` header. Messages are fixed text; nothing pasted or received is echoed, and no response contains a token.
- Tests fake Skylight (Miniflare `outboundService`); no real token, frame id or network is used. `tests/fixtures/` is a
  test-only Worker and is never deployed.

### Google Calendar

By default (`WRITE_BACKEND` unset or `google`) Mantel does not write to Skylight. New events are written to a Google calendar made for Mantel, as a Google service account
that the calendar is shared with at "Make changes and see all event details". Skylight picks the events up through its own Google sync once
that calendar is linked in Skylight.

- Access is a service account key, not a sign-in. The key file is one Wrangler secret (`GOOGLE_SERVICE_ACCOUNT_KEY`).
  Mantel signs a short request with the private key, trades it for an access token that lasts about an hour, and keeps only
  that token in the object's storage. There is no sign-in page, no consent screen and no refresh token.
- Writes go to one calendar only, set by `GOOGLE_CALENDAR_ID`. No method takes a calendar, and nothing lists calendars.
  `GOOGLE_READ_CALENDARS` names more calendars to read, used only while Mantel runs without Skylight (below).
- One scope only: `https://www.googleapis.com/auth/calendar.events`.
- Two hosts only, fixed in code: `oauth2.googleapis.com` for the token and `www.googleapis.com` for the calendar. The
  signed request goes only to the first and the access token only to the second. The key file's own `token_uri` is
  ignored. Redirects are not followed.
- Every write is two methods with the same arguments: a preview that changes nothing and returns what would happen, or
  why it would be refused, and a commit that runs every check again, writes, and reads back. Create, edit and delete.
- An event with the same title and the same time as one already on the calendar is refused (`duplicate`). An edit is
  not a duplicate of itself.
- An edit or delete names the event's id and the `version` it was shown (Google's last-changed stamp). If the event
  changed since, it is refused (`stale`) and nothing is written.
- Recurring events can be read but not edited or deleted (`recurring_not_supported`): one change could hit a whole series.
- Commits run one at a time, so two taps cannot both pass the duplicate or version check.
- At most 20 commits in any ten minutes (`rate_limited`), counted in the object's storage.
- Fail closed: a key that cannot be used, or that Google rejects, reports signed out. After Google rejects the key,
  Mantel waits a minute before asking again. It never falls back to another credential.
- Checked against real Google: reading (the key, the share and the token exchange work). Not yet checked against real
  Google: any write, what Google returns when reading a deleted event (Mantel treats 404, 410 and a cancelled event as
  gone), and how quickly Skylight shows an edit or a delete made by the service account.

### Writing to Skylight (`WRITE_BACKEND=skylight`)

With `WRITE_BACKEND` set to `skylight`, a create goes to Skylight through the library's published write API
(`@davidwoods/skylight-mcp`, pinned at exactly 1.39.0) instead of Google. Skylight has no official API and its terms
restrict automated access, so this is an accepted risk, not a supported feature. The Google path stays in the code as the
fallback: set the variable back to `google` (or remove it) and redeploy.

- Unset or `google` means Google. `skylight` means Skylight. Any other value refuses every write (`not_configured`) and
  writes to neither.
- **Which calendar an event goes to is chosen on the add form (David, 2026-11-23).** Mantel's Add and the phone's
  `/app/add` offer every calendar the library marks writable (today Google calendars the account can edit), plus
  "No calendar" (Skylight's own calendar, not synced to Google; it stays in Skylight only). The list is read fresh from
  Skylight each time a form opens, so a calendar added in Skylight appears by itself and read-only feeds never do.
  Each calendar is named as Skylight names it (the Worker passes `labels: "as-is"` to the library, 1.29.0; David,
  2026-11-24), so a personal Google calendar shows as its owner's address on Mantel, the phone page and the setup
  page, all behind Access. Names are display text only: two calendars may share one, and everything is keyed on the id.
  Only the Worker knows a calendar's id: the forms get opaque keys (an HMAC of the id, with a secret kept in the
  session object), and a commit resolves the key against a fresh read. A key that matches no writable calendar now is
  refused (`unknown_calendar`, 409), a missing one is refused (`calendar_required`, 400); nothing is ever mapped to
  another calendar. Every preview names the calendar; edits and deletes act on the event's own calendar. The Google
  backend gets no picker.
- **The default calendar** is chosen on the setup page (`/app/setup/skylight`, behind Access) and held in the session
  object. The forms always open on it, never on the last pick; a pick on a form is for that one event and never changes
  the default. With no default (a new install) or a default that is gone from Skylight, nothing is chosen, a note says
  to pick one and to set a new default on the setup page, and there is no Preview or "Add it" until a pick. There is no
  fallback. `SKYLIGHT_WRITE_CALENDAR` is retired: if the session object has no default and the setting is still a
  writable calendar, it is carried over once; then remove it from your config.
- Every write is a preview then a commit, as on Google. The commit re-checks everything, writes, and reads the day back;
  it succeeds only when the event shows as asked. `not_confirmed` and `outcome_unknown` mean "check the calendar before
  trying again": Mantel never retries a write that may have happened.
- A commit that fails with any error Mantel has no code for (for example the library's read-back failing after the
  write landed, or the session call itself failing) is reported as `502 outcome_unknown`, never as "unavailable" or
  "nothing changed", for events and meals alike; nothing of the error passes on. Since library 1.27.1 the library itself
  says `read_failed` when a read fails before anything is written (shown as "unavailable": nothing changed),
  `not_confirmed` when a write was accepted but its read-back failed, and, when a write gets no usable answer, reads back by
  itself: a write that landed resolves as a normal success, one not seen is `outcome_unknown`. A commit whose answer is
  ok but unreadable is `outcome_unknown` on the Pi too. On the Pi, a commit whose answer is lost
  or unreadable is `outcome_unknown` too. Previews keep "unavailable": a preview writes nothing. Cost: a rare refusal
  with a code the Pi does not know also says "check before trying again".
- People are chosen by the name Skylight shows for them, never by id. An unknown name (`unknown_person`), two people
  sharing a name (`ambiguous_person`) or a label that is not a person is refused before anything is written.
- Same title and same start on the same day is refused (`duplicate`), at preview and again at commit. That check reads the
  day first; if the read fails, nothing is sent and the answer is `503 read_failed`, as for the library's own reads (a lost
  sign-in there stays signed out). Before 2026-11-20 this read failure surfaced as `HTTP_ERROR`, and on a commit as
  `outcome_unknown`, though nothing had been sent.
  Skylight leaves out the last day of a repeating all-day event when asked from that very day, so the library (1.38.1)
  asks from the day before, for this check and for finding an event to change or delete. The same title on the day
  before is still allowed.
- Commits run one at a time and are limited to 20 in ten minutes (`rate_limited`), counted in the Skylight object's own
  storage, separately from Google's counter.
- Edit and delete go to Skylight through the library's `update` and `delete` (1.24.0). `GET /app/events` reads Skylight
  under this backend, so a screen edits what it shows. Each item carries `id`, `date` (the day it falls on in
  `SKYLIGHT_TIMEZONE`), `version`, `title`, `start`, `end`, `allDay`, `location`, `profiles` (names), `recurring` and
  `editable` (false for a feed's event or one Skylight marks not editable). Ids change after edits: a screen holds
  `id`, `date` and `version` only while its sheet is open and never stores them.
- An edit is `{ "action": "update", "ref": { id, date, version }, "scope"?, "changes": { title?, start?, end?, allDay?,
  location?, people? } }`; a delete is `{ "action": "delete", "ref": {...}, "scope"? }`. Times are wall-clock
  (`YYYY-MM-DDTHH:MM`) or a date for all day. `people` is names; `[]` clears them. Notes and labels are not offered.
- **A create may repeat (2026-11-28; several weekdays since library 1.32.0, 2026-12-06):** `"repeat": { "every":
  "day"|"week"|"month"|"year", "interval": 1-99, "weekdays"?: ["SU".."SA"] (weekly only, Sunday first, the start's
  weekday among them), "monthlyOn"?: "date"|"weekday" (monthly only), "until"?: "YYYY-MM-DD" }`. Without `weekdays` a
  weekly series repeats on the start's weekday; never a count. The list's items carry `repeat` (the library's
  `EventDto.repeat`: the rule's parts, `{ "every": "other" }`, or `null`) so a sheet can name the days. The Worker checks the shape only (anything else is `400 invalid_repeat`, and a
  malformed repeat is never dropped into a one-off); the library checks the rule and works out every date. The Pi also
  holds Mantel's end rules: daily and weekly need an end at most a year after the first day, monthly may have none,
  yearly has none. The preview adds `repeat: { first (up to five dates), last (a date, or null for no end), skipped
  (months "YYYY-MM" or years "YYYY" with no such day) }`, dates only, never the library's words; a one-off's is `null`.
  On the Google backend any repeat is refused (`400 repeat_unsupported`) and nothing is written.
- A repeating event needs a `scope` the person chose: `one` or `all` for an edit, `one`, `future` or `all` for a delete.
  Without one the answer is `409 scope_required`; a scope on a one-off is `409 scope_not_allowed`. On a series only the
  title, people and time of day can change. An edit made from an old screen is `409 stale`; a gone event is `404 not_found`.
- Edits and deletes share the create's queue and its 20-in-ten-minutes limit. `not_confirmed` and `outcome_unknown` mean
  "read the calendar before trying again", as for a create.
- The display's service token may create, edit and delete on this backend (David's yes, 2026-11-17, no PIN). On the
  Google backend it stays create-only. Mantel's day sheet is how it does so (see "The panel"). The audit line gains the backend:
  `{"mantel":"calendar-write","action":...,"backend":"skylight","outcome":...,"user":...}`.
- `/app/add` shows a person picker (names from Skylight, escaped) and  Mantel's add sheet shows the same. On the
  Google backend people are not saved; the display's preview says so.
- Checked against a fake Skylight in workerd, mutation-checked. Creates have been checked against real Skylight once
  (2026-11-17). Edit and delete have not: the fake's series behaviour (what `one` and `all` do to ids) is read from the
  library's code, not seen. The first real edit and delete are made by David, on a test event he chooses.

### Changing meals (`WRITE_BACKEND=skylight`)

Meals live only in Skylight, so meal writes need `WRITE_BACKEND=skylight`; unset, `google` or anything else refuses every
meal write (`503 not_configured`) and sends nothing. A person may add, edit and delete meals; so may the display's
service token (David, 2026-11-19 and 2026-11-20). Writes go through the library's meal writes (`meals.previewCreate`,
`create`, `previewUpdate`, `update`, `previewDelete`, `delete`; since 1.27.0; repeat rules since 1.28.0; calendar names as Skylight has them since 1.29.0, pinned at 1.32.0; several weekdays on a weekly event since 1.32.0).

- `GET /app/meals?from=YYYY-MM-DD&to=YYYY-MM-DD` (at most 14 days; `to` defaults to `from`): each meal on each day with
  `id`, `date`, `version`, `title`, `category`, `recurring`, `detached`, `description`, `note` and `profiles` (names).
  No profile, category or recipe ids. A screen holds `id`, `date` and `version` only while its sheet is open.
- `POST /app/meals/preview` and `POST /app/meals/commit`: JSON, at most 32 KB, `Origin` equal to the Worker's own. An edit
  is `{ "action": "update", "ref": { id, date, version }, "scope"?, "changes": { title?, category?, description?, people? } }`, with
  the category and people by name (`unknown_meal_category`, `ambiguous_category`, `unknown_person` otherwise; ids are
  never accepted). `description` is the instructions (David, 2026-12-24), up to 5,000 characters; `""` clears them.
  Anything else in `changes` (a note, a new day) is never written. A delete is
  `{ "action": "delete", "ref": {...}, "scope"? }`. An add is `{ "action": "create", "title", "date", "category",
  "people"?, "repeat"? }`: kind and people by name; instructions and a note are not taken (they stay in the Skylight app).
  `repeat` is `"weekly"` (every week on that weekday, no end) or a rule as Skylight's own form sets it:
  `{ every: "day"|"week"|"month"|"year", interval?: 1-99, weekdays?: ["MO", ...] (weeks), monthlyOn?: "date"|"weekday"
  (months), until?: "YYYY-MM-DD" | null }`. Ends are dates only, as in Skylight's form; a count of times is refused
  (David, 2026-11-20), so Mantel never works out repeat dates itself. Anything else is `400 invalid_repeat`. The preview
  returns `repeat` as it will be stored, `occurrences` (`{first: up to five dates, last}`, from the library) and
  `notices` (`skips_months` with the month numbers in which the rule has no day, such as a 31st or a 5th weekday).
  Mantel refuses a duplicate (`409 duplicate`: the same name and kind already on that day, ignoring case and spaces),
  because the library does not de-duplicate; the commit runs the check again in the write queue, so two taps add once.
  Mantel's form sends only rules with an end date after the first day and at most a year after it; the Pi refuses
  anything else (`invalid_repeat`) and no longer accepts `"weekly"`.
- A repeating meal needs a `scope` the person chose: `one`, `future` or `all` (`409 scope_required` without one). A
  one-off, or a day already edited on its own (`detached`), takes none (`409 scope_not_allowed`). Ids change: `one` makes
  that day its own meal under a new id; `future` gives the later days a new id; `all` keeps it.
- The commit re-checks, writes and reads back. `stale` means the meal changed since it was read; `not_confirmed` and
  `outcome_unknown` mean "read the meals before trying again". Meal commits share the event writes' queue and their
  20-in-ten-minutes limit; a refused edit does not count.
- Each commit logs one line: `{"mantel":"meal-write","action":...,"outcome":...,"user":...}`. Never a title, a name or a date.
- Checked against a fake Skylight in workerd (its series behaviour follows the library's code, not an observation) and
  mutation-checked. Run against real Skylight: one one-off add (with one person) and one one-off delete, from Mantel
  (2026-11-20). Not yet: an edit, a change of people on an edit, any repeating meal.

### Running without Skylight (off by default)

Skylight has no official API, so it can break without warning. Manage, Skylight tab, **Run without Skylight** is a
switch for that day. It is off until a signed-in person turns it on, and nothing turns it on by itself.

| | Switch off | Switch on |
|---|---|---|
| Events | Skylight | Google Calendar: the Mantel calendar, plus any in `GOOGLE_READ_CALENDARS` (read only) |
| Meals | Skylight | Mantel's own store in the Durable Object, starting from the last copy of Skylight's, with the same repeats and scopes |
| People and meal kinds | Skylight | The last good Skylight read, kept in the Durable Object |
| Lists, chores, subscribed calendars | Skylight | Not shown |

- It needs `WRITE_BACKEND` set to `skylight`, the Google key, and every named calendar shared with the service account.
  Turning it on reads every calendar first and refuses if one can't be read. Turning it off always works.
- One unreadable calendar later fails the whole read, so a calendar is never silently missing.
- Repeating events show but can only be added or changed in Google Calendar.
- **The meal copy.** While Skylight works, the Durable Object reads the last week and the next eight weeks of meals once
  an hour on its own alarm and keeps them (`worker/meal-copy.ts`). It is in Cloudflare, so it needs neither the Pi nor an
  open phone. It is not shown until the switch is on. A failed read, or an empty answer when the copy has meals, keeps
  the last copy. So if every meal really is removed in Skylight, the old copy stays until its days pass.
- Nothing is written back. Meals added while the switch is on stay in Mantel, and the next time it is turned on they are
  kept beside the newer copy.
- The names of people on an event are kept on the Google event as private properties (ids only), because Google has no
  field for them. Events added in Google Calendar itself show with no person.
- Tested against fakes only. Real Google writes through this path, and a real outage, are untested.

### A household with no Skylight

`SKYLIGHT_FRAME_ID` set to `none` (what `npm run setup` writes) runs Mantel on the same parts as the switch above, always:
events in Google Calendar, meals in the Durable Object, people from `HOUSEHOLD_PEOPLE` (`worker/household.ts`). There is
no switch and no Skylight sign-in on any page. Any other value that isn't digits still counts as not set up, so a typing
mistake is never taken for a choice. `/app/week` answers `sources.skylight: "not_configured"`.

Moving to Skylight later: put the frame ID in place of `none`, set `WRITE_BACKEND` to `skylight` and sign in. Meals kept in
Mantel are not copied over.

### Changing the calendar

Under the default backend only the Mantel Google calendar can be changed (see the Skylight section above for the other). A person signed in through Access can add, edit and delete. A service
token can read but gets `403 person_required` on every write, with one exception: the token whose Client ID is set as
`DISPLAY_CLIENT_ID` (Mantel display) may **add** an event, through the same preview then commit, rate limit and audit
line, recorded as `display`. On this backend it still gets `403` on edit and delete (on Skylight it may edit and delete). Unset, malformed or not matching, no token can
write. A create may give wall-clock fields (`date`, `startTime`, `endTime`, `allDay`) instead of `start` and `end`; the
Worker converts them in the household timezone. Every POST needs an `Origin` equal to the Worker's own.

- `GET /app/events?from=YYYY-MM-DD&to=YYYY-MM-DD`: the Mantel calendar's events with `googleEventId`, `version` and
  `editable` (false for recurring events). `from` defaults to today, `to` to 13 days later, at most 31 days.
- `POST /app/events/preview` and `POST /app/events/commit`: JSON (`Content-Type: application/json`, at most 4 KB), with
  `action` `create`, `update` or `delete`. Create: `title`, `start`, `end`, optional `allDay`, `location`. Update: the
  same plus `eventId` and `version`. Delete: `eventId` and `version`. Answers `{ ok, data }` or `{ ok: false, error: { code } }`
  with 400 (bad input), 403, 404, 409 (`stale`, `duplicate`, `recurring_not_supported`), 429 (`rate_limited`) or 503.
- `/app/add`: a page to add one event. Fill the form, Preview (changes nothing), then Add it. Back
  goes back to the form. On the Skylight backend it has Mantel's repeat choices (2026-12-06): a Repeats switch, Every
  1 to 99 Days, Weeks, Months or Years (weekly on any of seven day chips, the first day's always added since the page has no
  script to lock it, 2026-12-06; monthly on the same date or the same weekday), and Repeats until (opens two months on, at most a year after the first day; monthly may have No End;
  yearly never has an end). CSS shows only what applies, no script. The preview shows the rule in Mantel's words and
  the library's own first dates, last date and skipped months, never dates Mantel worked out; with no dates, no Add. Times are wall-clock times in `SKYLIGHT_TIMEZONE`. It looks like Mantel's add form: Mantel's
  font, colours, field names and order, people and calendars as chips, All day as a switch, one main button at the
  bottom; date and time use the phone's own pickers. Edit and delete have no page; they are on Mantel.
- `GET /app/font/400.woff2` and `/app/font/700.woff2`: Mantel's font (Atkinson Hyperlegible, SIL OFL) for that page,
  behind Access like every `/app` route. `worker/font.ts` holds it, generated from `public/fonts` by
  `node scripts/make-worker-font.mjs`; a test fails if the two differ.
- `/app/add/find` and `POST /app/places`: address search for Where (below).
- `/app/calendar-links`: subscribed calendars ("subscribe" wording, David 2026-12-05), added from a link (a school, team or holiday calendar), on Skylight through
  skylight-mcp's feed calls (1.30.0 and later), so they show on Mantel and in Skylight. No script, so the Subscribe
  and Unsubscribe pages each carry a one-use ticket from the Durable Object: a double tap writes once, and both taps
  get the first answer (a ticket holds no link and lapses after 30 minutes; an out-of-date page sends nothing).
  A link the library refuses before sending (1.33.0 `addressReason`: spaces, pasted twice, a user name or password in
  it, a home-network address such as localhost, `.local`, a one-word name or a private IP) gets its own plain words;
  a reason Mantel has no words for gets the general line, never the library's message. One list of every calendar,
  one line each: link calendars first (name, site (host only), whose it is), each opening its own page with Who is
  it for and Unsubscribe; Google calendars after, read-only ("change it in the Skylight app"), since the library does not
  yet change people on an account calendar. Below it, Subscribe to a calendar: paste the link into a text field shown as typed
  (David, 2026-12-12; autofill, autocorrect and password managers off) ("Where's the link?" opens one line each for TeamSnap, Cozi, iPhone and school sites), pick
  people (optional), Preview (changes nothing, sends the link nowhere), then Subscribe. The same link in another form (`webcal://` for `https://`) is recognised as already there.
  Unsubscribe asks first. A signed-in person only (not the display's token); `WRITE_BACKEND=skylight` only. The link is a
  secret: it travels only in POST bodies, from the form to the preview page's hidden field and back, and goes to
  Skylight only in the add call's body; it is never in an address, a log line, an error or storage. Each commit logs
  `{"mantel":"calendar-link-write","action":...,"outcome":...,"user":...}`.
- Each commit logs one line: `{"mantel":"calendar-write","action":...,"outcome":...,"user":...}`, where `user` is the
  Access user id. Never a title, location, time or email. See it with `npx wrangler tail -c wrangler.local.jsonc`.

### Who can sign in

One Zero Trust email list, **Family**, decides who gets past Access. Add or remove people from
the Mac with `npm run family -- add|remove <email>` (preview, confirm, read-back; remove also
ends their sessions). Setup and token permissions: [docs/family-access.md](docs/family-access.md).

Setting the key (once, from the downloaded file, which never goes in the repo or in a chat):

```
npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_KEY -c wrangler.local.jsonc < path/to/your-key-file.json
```

Full order of steps (deploy, secret, Access, first read-only test): [docs/deploy.md](docs/deploy.md). Recurring tasks (deploy, add or remove a person, Skylight signed out, key and token renewal): [docs/runbook.md](docs/runbook.md).

Settings go in `wrangler.local.jsonc` (gitignored), never in `wrangler.jsonc`. Copy `wrangler.example.jsonc`; it is a full
config because Wrangler does not merge files, and a test keeps it in step with `wrangler.jsonc`:

| Variable | Meaning |
|---|---|
| `SKYLIGHT_FRAME_ID` | Household id, digits only; or `none` for a household with no Skylight |
| `HOUSEHOLD_PEOPLE` | Only with `none`: the family's names, `Name;Name`, at most 10. Renaming someone drops them from events already added for them |
| `SKYLIGHT_TIMEZONE` | IANA zone, for example `America/Los_Angeles` |
| `ACCESS_TEAM_DOMAIN` | Your Access team host, for example `your-team.cloudflareaccess.com` |
| `ACCESS_AUD` | The Access application's audience tag |
| `GOOGLE_CALENDAR_ID` | The Mantel calendar's id, placeholder `your_calendar_id` |
| `GOOGLE_READ_CALENDARS` | Optional. More calendar ids to read while running without Skylight, separated by commas. Each must be shared with the service account |
| `WRITE_BACKEND` | `google` (default) or `skylight`; anything else refuses every write. With no Skylight it must be `google` |
| `SKYLIGHT_WRITE_CALENDAR` | Retired. Read once, only to carry an old install's choice over as the default calendar (see above); remove it afterwards. New installs leave it unset and pick the default on the setup page. Placeholder `your_skylight_calendar_id` |

### Home (Settings, Display)

One town, picked on Mantel, that everything needing a location follows: the weather, the weather alerts and the
lean of address search. Settings, Display, **Town** opens a sheet: type the town, **Search** (Open-Meteo's free
geocoding, no key, asked by the Pi), pick it from up to 5, then **Save**. Nothing changes before Save; the weather
is read again for the new town at once. Until a town is picked the Pi's `WEATHER_LAT` and `WEATHER_LON` stand in.
With neither, the Weather screen says "Pick your town to see the weather." with a **Pick your town** button that
opens the same sheet, instead of "Reading the weather..." forever (2026-12-14); `/api/weather` carries `placed`
(true or false, never the point) so the page can tell the two apart.

- Kept as `home: { name, lat, lon }` in the settings file, coordinates to 2 decimals (about 1 km): a town, never
  a house. `null` means the Pi's own point.
- Weather readings belong to a point: after a move nothing old shows, and a read still out for the old town is
  dropped.
- Each address search from Mantel sends the town's point; the Worker leans results within 15 km of it, puts the nearest first, and keeps
  it, so searches from the phone page lean the same way. Only the display's token can set it; `PLACES_BIAS` is the
  fallback when Mantel has never sent one.

### Home control: thermostats and lights (optional)

Two Nest thermostats and the Smart Life (Tuya) lights and plugs on Mantel's **House** screen (David, 2026-12-02,
Phase 1). The Worker talks to Google's Smart Device Management API and Tuya's official cloud API; the Pi holds no
vendor key. Set up on `/app/setup/home` (behind Access): the Google web client's ID and secret and the Device
Access project ID, then **Connect Nest** (Google's own consent page, back to `/app/setup/home/nest/done`); Tuya's
Access ID and secret (saved only after Tuya gives a token for them); and the day Tuya's free plan ends. Steps in
`docs/runbook.md`, "Home control: set up".

- **Tuya's free plan is a trial you extend by hand.** IoT Core's free tier ends on its date unless you apply to
  extend it (Tuya site: Cloud, Cloud Services, IoT Core, My Subscriptions, Extend Trial Period; 6 months at a time),
  and Tuya reviews each request before it applies. Apply weeks before the end date, not at the end; steps in the
  runbook, "Extending Tuya's free plan". Mantel sends a notification two weeks before the saved date and warns in
  yellow, on Manage and Mantel's House screen, from one week before (David, 2026-12-23). Red is only for a plan that
  has ended and stopped the lights.

- **Keys:** typed on the setup page into password fields, POST bodies only, and kept only in the `HomeSession`
  Durable Object. Never in the repo, a Wrangler var or a log line; no route returns one. The screens see opaque
  keys and names, never a Google device name or a Tuya device id.
- **The screen** (layout 2026-12-02, polished 2026-12-03): each thermostat card has its name and what it is doing
  (Heating in warm amber with a flame, Cooling with a snowflake, or quiet words: Idle, Off, Eco, Offline), the set
  point as the biggest number with − and + either side (two in Heat · Cool), and "Inside 70° · Humidity 41%" under
  it. Mode, Eco (Off, On; only where Google offers Eco) and Run the fan (15 min, 30 min, 1 hour, or "On until
  10:52 PM" with Stop; only where Google lists a fan) sit behind **More**, one card at a time; closed, one line says
  how they stand ("Heat · Eco on · Fan until 8:27 AM"). While Eco is on the set point gives way to "Eco" and Eco's
  own range, which is set only in the Google Home app. Each light or plug is one big tile (icon, name and
  state stacked) that takes the screen's lower half and shrinks when a card's More is open: a tap anywhere switches
  it, warm when on; offline ones go last. Tuya's socket and power-strip types (`cz`, `pc`) get a plug icon unless
  their name says light or lamp ("Outdoor lights" on an outdoor plug keeps the bulb); everything else a bulb.
- **Routes:** `GET /app/home` (both, as Mantel shows them), `POST /app/home/thermostat` (`{key, mode}`,
  `{key, heat?, cool?}` in the thermostat's own scale, `{key, eco: true|false}`, or `{key, fan: 0|15|30|60}` where 0
  stops the fan timer) and `POST /app/home/switch` (`{key, on}`). Writes need a
  signed-in person or the display's service token, this Worker's Origin and JSON. The Pi passes them on from
  `/api/control`, `/api/control/thermostat` and `/api/control/switch`.
- **One tap, no preview** (David, 2026-12-02): a switch, a set point, Eco or a fan timer applies at once, and is
  sent at once; taps on + made while one is out go as one follow-up change. Refused: a set point while Eco is on
  or the thermostat is off, Eco on while the thermostat is off, a fan timer where there is no fan, an offline
  device, Heat · Cool closer than 1.5 °C. Google's own refusals (FAILED_PRECONDITION) are told apart by the command
  sent: "Eco is on" for a set point, "off" for Eco, "no fan" for the fan. At most 30 changes in ten minutes.
- **How often:** both services are read at most once every 50 seconds whoever asks; Mantel reads only while
  House is open (once a minute), plus once every 30 minutes to know whether to show the rail button. Tuya's free
  plan allows about 26,000 calls a month, so the Worker stops at 800 Tuya calls a day (UTC) and shows the lights as
  busy until the next day. Nest's Sandbox allows 5 lists a minute.
- **Fail closed:** not set up shows nothing (no rail button); a refused refresh shows signed out and forgets the
  Nest connection; a failed read shows that sentence and Try again, never the last values. Tuya's own plan
  answers get their own words instead of "Couldn't reach the lights" (2026-12-14): 28841002 (the cloud plan has
  expired) says the free plan has ended and to renew it on the Tuya site; 28841004 (the plan's calls are used up)
  says so. Both codes come from other projects' reports; neither has been seen on this screen.
- **Hosts, fixed in code:** `nestservices.google.com` (the consent link), `oauth2.googleapis.com`,
  `smartdevicemanagement.googleapis.com`, `openapi.tuyaus.com` (Tuya's Western America data centre).
- **Google's 7-day limit:** a Google app in Testing loses its sign-in every 7 days. Use a Personal-mode client
  (no limit) or a published app; see the runbook.

### Address search for Where (optional)

"Find address" on the phone page and on Mantel's add sheet lists up to 5 addresses for what was typed in
Where; picking one fills Where. On the phone's add and change forms, `/app/where.js` suggests the same addresses as
you type (2026-12-06): after a 600 ms pause and 3 letters, one `POST /app/places` per pause, suggestions put in as
text, Find address removed once the script runs (it stays for a phone that runs no script). Nothing is written until Preview and Add it, as before. The Worker asks Google Places
Autocomplete (New), and only that API: no Place Details, so the free monthly allowance is the only cost line.

- `PLACES_API_KEY`: a Wrangler secret, never a line in a file: `npx wrangler secret put PLACES_API_KEY -c wrangler.local.jsonc`
  (paste the key at the prompt). Restrict the key in Google Cloud to Places API (New). Without it, search says it
  isn't set up: the phone page shows no Find button and Mantel hides Find after the first try.
- `PLACES_DAILY_LIMIT` (optional, default 250): searches per day, counted in the Durable Object by the household's
  date. At the cap a search is refused before Google is asked. Set Google's own quota as a backstop: in the
  Cloud console, Places API (New), Quotas, "AutocompletePlacesRequest per day" a little above this (300) and
  "per minute" to about 30; the other Places methods can go to 0, since Mantel calls only Autocomplete.
- `PLACES_BIAS` (optional): `lat,lon` the search leans toward (15 km, nearest first; a bias, not a fence) until Mantel has sent
  its Home. It is a home location: put it only in `wrangler.local.jsonc`, rounded to two decimals, never in the repo.
- **Type-ahead on Mantel** (not the phone page): while Where is typed, a list of at most 3 drops down under it.
  Up to 2 are the family's own places, matched at once on the Pi with no network; the rest are Google's, asked
  600 ms after the last key once 3 letters are typed, one request per pause. Google's answers are never cached
  (their terms); only the answer for what is typed now is shown. A pick fills Where; a tap elsewhere closes it.
  The own places are every event location Mantel has read (text only, the days it was used on, at most
  300), kept in `places.json` beside the settings file (mode 600), served by the Pi's `GET /api/places/mine`.
- `POST /app/places`: JSON `{ "input": "..." }`, 3 to 100 characters, from a person or the display. Answers
  `{ status: "ok", suggestions: [...] }` or `{ status }` with 400 (`invalid_query`), 429 (`over_limit`) or 503
  (`not_configured`, `unavailable`). What was typed goes in POST bodies only and is never logged; the key goes to
  Google in a header and is never returned.

### Texts to Mantel (optional, Worker part)

A family member texts the household's Google Voice number; Google Voice emails the text to its Gmail; a Gmail
filter forwards it to Mantel's mailbox on the household's own domain; Cloudflare Email Routing hands it to this
Worker's `email` handler. Setup steps, with placeholders: [docs/texts.md](docs/texts.md).

- `TEXTS_MAILBOX`, `TEXTS_FORWARDER`, `TEXTS_SENDERS` (in `wrangler.local.jsonc` only; personal): Mantel's address,
  the forwarding Gmail address, and who may send to start with (`+15555550100=Mom;+15555550101=Alex`, the name is
  what the screen shows). Mailbox or forwarder missing or malformed: every email is dropped.
- **Who may text, from a phone** (`/app/texts/people`, a signed-in person only, not the display's token; David
  2026-12-04): a list of names, each opening a page where a tap on a name saves it (2026-12-24) and Remove asks first. Add is a form under the list. Each comes back to the list saying what changed. Nothing is pinned to the bottom of the screen. The list lives
  in `TextsBox`; until the first save it is `TEXTS_SENDERS`, after that `TEXTS_SENDERS` is ignored. A change decides
  the very next text, with no deploy. Each save carries the list the page showed and saves nothing if the
  list changed meanwhile. Numbers stay in POST bodies and on the no-store page: never in an address or a log line
  (the audit line is action, outcome, writer). At most 20 people. The name is picked from Skylight's people
  (chips on Add, a list with a tick on the person's page; never typed, David 2026-12-05), so each person's notes take their colour.
  A name saved earlier that is not one of Skylight's people stays, marked "(not in Skylight)", until changed. When
  Skylight's people cannot be read, no one can be added or renamed. One row per person: someone already listed is not
  offered again, and Skylight's "Family" and "Special Occasion" profiles (no phone; David 2026-12-05) are left out
  here. A row's Save shows only once its name is changed.
- An email is kept only if it is to Mantel's address, its envelope is the forwarding Gmail (`+caf_=` tag allowed),
  its From is a `txt.voice.google.com` address whose second part (after the household's Voice number) is a number on the list, no Authentication-Results header
  shows `dmarc=fail`, and words remain once Google's footer is removed. Everything else is dropped with no reply or
  bounce. Emails over 256 KB are not read. One log line per email: the outcome code only.
- The words are plain text, at most 300 characters, control and direction-changing characters removed. They are
  untrusted: every screen escapes them and keeps links as text.
- `TextsBox` (its own Durable Object, apart from every credential) keeps the 20 newest notes for 48 hours and takes
  at most 40 a day.
- `GET /app/texts` (a signed-in person or the display's service token): `{ status: "ok", notes: [{ id, at, from, text }] }`
  newest first, the last 36 hours; `{ status: "not_configured", notes: [] }` when the settings are missing.
- **Writing one on the phone** (`/app/notes`, 2026-12-22; Family, Write a note; a signed-in person only, not the
  display's token): at most 300 characters, under the name this phone picked, into the same box and daily cap. It needs
  the same settings as texts. The page then says what is known: "Waiting for Mantel" (it reloads itself every 5
  seconds), "Mantel has it" once the display's own `GET /app/texts` has returned that note, or after 90 seconds that
  the screen hasn't picked it up and why that may be. It never says anyone has read it. The same words from the same
  person within two minutes are one note, so a double tap or a retry sends nothing twice. The log line is the outcome
  only.

**On Mantel:** the Pi's server asks `GET /app/texts` every 30 seconds with the display's service token (no Skylight
call) and gives the page a cleaned copy at `GET /api/texts`. Today's texts (Mantel's clock) show newest first,
over the slideshow five down the top left, then five down the top right, then "+N more" (tighter when a side holds
four or five), large for a text's first 10 minutes and small after, with no controls (a touch there only wakes Mantel); and on the panel on the Calendar page only, while today is on screen (David, 2026-12-04): on this week's Week
view and this month's Month view as loose sticky notes laid over today, off-centre and hanging over the days beside
it, so the day still shows round them (newest first, four then "+N more"). A finger or the mouse drags a note
anywhere on the calendar (Week and Month keep their own places, until Mantel reloads), and its small x removes it.
Another week or month, and every other page, show no texts. The notes show the sender's name, not the time, and
each sender has their own paper colour: a pale version of their Skylight colour when the name matches a person on the
calendar, otherwise one of six sticky-note colours chosen from the name; the ink is at least 7:1 on every one. The x (`POST /api/texts/dismiss`, this page only, JSON) hides it on this screen; the dismissed ids are
kept in `texts-dismissed.json` beside the settings file (mode 600). A text never lights a dark screen; it shows on
wake. Settings > General > Texts Off stops the reads and shows nothing. A failed read keeps what is shown.
Each text is a sticky note (David, 2026-12-04): a folded corner, a slight tilt, the words in a bundled
handwriting face (Caveat 600, SIL OFL 1.1, licence in `public/fonts/OFL-caveat.txt`) and the name in Mantel's font. Emoji show in colour (the Pi's `fonts-noto-color-emoji`), and a typed "<3" becomes a heart.
`scripts/texts-wiring.mjs` checks the cards in Chrome at 1920x1080 at every text size.

### Family polls (Worker part, 2026-12-12)

Anyone signed in on a phone asks the family a question with two to six choices; each person votes from their own
phone and Mantel shows the results. Nothing is written to Skylight: Skylight's people are only read, so a vote
carries the person's name and colour.

- **The family room** (`worker/family-room.ts`, binding `ROOM`, class `FamilyRoom`, migration `v5`): one Durable
  Object, apart from every credential, for what the family does together. It holds who is who (each phone's Cloudflare
  Access user id and the Skylight person picked on it, once) and the polls; trivia will join it under its own keys.
  Names, family-typed words and times only. Each method runs with no await inside, so two taps at the same moment are
  applied one after the other.
- **Rules:** a question up to 80 characters, two to six different choices up to 40 each; closes tonight at 9 PM,
  tomorrow at 9 PM or in 3 days at 9 PM (the household's time zone), or sooner, as soon as everyone has voted
  ("everyone" is Skylight's people when the poll was asked, Family and Special Occasion left out). One vote per
  person; voting again changes it. Votes are kept by name, on the honour system: Mantel cannot tell who is tapping, and
  a phone's name is picked, not proven.
  Anyone may Close Now or Delete (Delete asks first). At most 5 open polls and 20 kept; a closed poll is kept 3 days.
  A tie names every winner.
- **Voting is on phones and Mantel** (David, 2026-12-23; before that the screen only). `POST /app/polls/vote` takes the
  poll and the choice and votes as the person that phone picked, whatever name is sent. `POST /app/room/vote` (the
  display's service token only; a signed-in phone gets 403) takes `{ id, choice, name }` with `name` one of the poll's
  people. Both end in the same method, so a person has one vote wherever it is cast.
- **Phone pages** (`worker/polls-page.ts`, a signed-in person only, never the display's token, no script):
  `GET /app/polls` (first visit: "Who are you?", picked from Skylight's people), `/app/polls/new`, and POSTs `name`,
  `add`, `vote`, `close`, `delete` and `delete/commit`. Each POST must carry this Worker's own Origin; a done POST answers 303
  back to the list. The phone shows totals and who picked what, and "N of M votes", with Vote by each choice and "Your vote" on the one picked. The audit
  line is the action, the outcome and the writer; never the words.
- **`GET /app/room?parts=polls`** (a signed-in person or the display's service token): one Durable Object call,
  `{ status: "ok", polls: [{ id, question, by, at, open, closesAt, closedAt, choices: [{ text, votes, who }], voted, max, names, winners }] }`.
  Unknown parts are ignored.

**On Mantel:** the Pi's server reads `/app/room` every 30 seconds with the display's token (`src/room.ts`, cleaned
field by field like texts), and the page reads `GET /api/room` every 15 seconds. Each open poll is a note beside the
texts: on this week's or month's Calendar over today, sharing the four-then-"+N more" count, and over the slideshow.
The note shows the question, a bar per choice and "3 of 5 voted"; a closed poll shows "Winner: X" (or "Tie: ...") for
the rest of the day it closed. A tap on the note opens the poll's sheet: each choice with who picked it and a Vote
button. Vote asks "Who is voting?" with a button per person (`POST /api/room/vote`, same-origin, which the server
checks against the poll's names before it calls the Worker). While the sheet is open the page asks
`/api/room?fresh=1` every 2 seconds and the server reads the Worker at most once every 2 seconds. The note's x
(`POST /api/room/dismiss`) hides it on this screen only, kept in `room-dismissed.json` beside the settings file
(mode 600). Apps has a Polls tile while Family polls is on: it opens a sheet with a code to the phones' Polls page
(`GET /api/room/qr`, made from the Worker's address on the Pi, never in the repo), so anyone can add a poll. While an open poll is hidden, a yellow Poll chip shows on today's tile (week or month); it brings the hidden polls
back (`POST /api/room/restore`) and opens the newest. Settings > Calendar > Family polls Off stops the reads and
shows nothing.

### Family countdowns (2026-12-17)

Anyone signed in on a phone adds a countdown ("Christmas", "Trip to the lake") and Mantel counts down to it. Only what
the family types in counts down, and the birthdays it gave (below); holidays never do by themselves. Nothing is written
to Skylight.

- **Stored** in the family room (`worker/family-room.ts`, the same `ROOM` Durable Object as polls and trivia) under one
  key, `countdowns`. No new binding or secret. Rules in `worker/countdowns.ts`: a name up to 30 characters, a day from
  today to two years ahead (the household's time zone), a look and Days or Sleeps (the same number, the nights until
  the day). The look is one of 32 in a dropdown grouped Holidays, Family, School, Outings and Other
  (`worker/countdown-looks.ts`, 2026-12-17; no free emoji): it gives the icon, the colour of the day and the reveal's
  effect (snow, fireworks or confetti), and Plain never celebrates. Optional: a time on the day ("HH:MM"; without one
  the count is to the day's start) and up to 3 milestones (a name up to 24 characters and a day before the countdown's
  own; 2026-12-18; a row with no name is left out, so clearing the name or tapping Remove, then Save, takes one off; one whose day has
  passed stays and does not stop other changes). The time has a Remove too: an iPhone cannot empty a date or time field, so every
  one that may be left blank gets one (`optionalField` in `worker/page-shell.ts`). The room also keeps the day each was added, for Mantel's path. At most 12. A countdown stays
  through its own day and is gone the day after.
- **Phone page** (`worker/countdowns-page.ts`, a signed-in person only): `GET /app/countdowns` lists each countdown
  with its days or sleeps left and the next milestone; a row opens `GET /app/countdowns/change?id=`, with every field,
  the time and milestones, Save, and Delete (which asks first). `GET /app/countdowns/add` is the add form, opened by
  the + at the top right. The routes that write are `POST /app/countdowns/add`, `/save`, `/delete` and `/delete/commit`, same-origin,
  answered by a redirect to the list. The audit line never carries the name or the date.
- **Birthdays** (2026-12-27; `worker/birthdays.ts`, `worker/birthdays-page.ts`): `/app/countdowns/birthdays` lists the
  people on the calendar and anyone else added by name with the + (`/add`; at most 60 in all), or by telling Ask Mantel, which
  fills in the form and saves nothing (`fill_birthday` in `worker/ask-words.ts`), each with a month and a day, given once and never a year. From the 1st of that month through
  the day, "Alex's birthday" counts down by itself, every year, wherever countdowns show. It is worked out at each read
  and never stored; the months and days are kept in the room under `birthdays`. February 29 is the 28th in a year without
  one. A Birthday countdown the family typed for the same day with that person's name in it stands alone. Birthdays do not
  count against the 12. The kitchen side is unchanged: it reads them as ordinary countdowns.
- **`GET /app/room?parts=countdowns`** (a signed-in person or the display's token): `{ status, countdowns: [{ id, name, date, look, unit }] }`, nearest first.

**On Mantel:** the Pi reads them every 5 minutes (`src/countdowns.ts`, cleaned field by field) and the page asks
`GET /api/countdowns` every minute. The nearest shows as one chip beside today's date on Week and Month ("🎂 3 days
+2"), after the Poll chip when there is one and shortened there ("🎂 3"). It is filled in the look's colour every day
(2026-12-17: a white chip read as hidden) and names the countdown when it fits ("🎄 Christmas · 8 days"). The chip never makes today's header wrap:
it is measured on the real layout and left off when even the short form does not fit (Week at Large text with a poll
waiting). In the last day it turns amber and ticks hours and minutes ("✈️ 14 h 20 m"; a Sleeps countdown says "1
sleep!"). On the day it names the occasion ("🎄 Christmas!") in the look's colour and today's tile border takes that
colour. A tap opens the Countdowns sheet (the "path" design, 2026-12-18), in the nearest one's colour with its big
icon and name, and closes only by Close. It shows the detail that matters for how far off it is: months (60 days or
more), days, hours and minutes in the last day, minutes and seconds in the last hour (flip tiles), then the day itself.
Under it a path of stepping stones runs from the day it was added to its day, the ones behind filled and the next one
glowing, milestones as bigger stones (a stone a day up to 30 days, else a week a stone); Christmas in December is an
advent row of 24 doors, one opening each morning. The rest are listed below. Adding and changing is done in the
phone app. Days are calendar days in Mantel's zone, the same number as the chip. Over the
slideshow they take a turn on the corner card with history, jokes and quotes: "Counting down", up to four in days, the
nearest with a thin progress bar once a day of the wait has passed. On the day, the first time Mantel is awake between 6 AM and 8 PM, a full-screen
reveal shows once per countdown ("It's Christmas!" with snow, confetti for the others; silent; a tap or 10 seconds
closes it; never for Plain). Under it the Countdowns sheet opens by itself from 6 AM, over the slideshow too, and stays
until Close (2027-01-01); the slideshow waits, sleep hours still turn the screen off, and a reload brings it back.
`scripts/countdown-day-wiring.mjs` checks this in Chrome. Settings > Calendar > Countdowns Off stops the reads and shows none of it. The demo screen
has four made-up countdowns (`DEMO_DATE=2026-12-24` shows Christmas Eve, `2026-12-25` the day and its reveal).

### House guide (2026-12-27)

The one page a family leaves for a babysitter or a house-sitter: who to call, the instructions, and what needs doing and
when; and the guest Wi-Fi. Anyone signed in on a phone types it; nothing is looked up, and nothing goes to Skylight.

- **Kept in the family room** (`FamilyRoom`), four keys: the page, today's ticks, who is here, the guest Wi-Fi. No new
  binding or secret. Rules in `worker/guide.ts`:
  - **Contacts** and **Instructions**: a box of text each, typed or pasted, up to 12,000 characters, with bold, headings
    and links (below).
  - **To do**: up to 40 tasks of one line, up to 80 characters: every day, days of the week, or one day (gone the day
    after). A time is optional. Several lines typed at once are several tasks. The form shows the days to tap and a time;
    a single date is behind **Only on one date**. With no day picked, a line says its own: "Trash out on Thursday", "Feed
    the dog every day at 7:30 AM", "Thursday: trash out", or "Thursday" on a line above its tasks (`worker/guide-when.ts`,
    the same for the phone and the Google Doc). One that says nothing is for every day.
  - **Ticks** are for one day; tomorrow the list starts clear.
- **The first guide's entries** (2026-12-26, a form for each) are read as this page until it is first changed: one with a
  day is a task, and its instructions go under its name in Instructions; the rest go there whole, or into Contacts if
  they had the phone icon. The first change stores the page and drops the old entries, so the Worker from before can't
  show a guide after that.
- **Who's here**, set from a phone anywhere. In one block, **Sitter**: a switch, **Here now**, ends by itself at 6 the next morning. For a
  longer stay, **Staying longer** takes a first and a last day, and starts and ends by itself (David, 2026-12-28; before,
  Babysitter and House-sitter were two). Turning the switch off ends a stay under way; days still to come are kept.
- **Phone page** (`worker/guide-page.ts`, a signed-in person only): Contacts, Instructions and To do are in one block, **Guide**,
  split by lines, each with its own Edit or Add (David, 2026-12-28). `GET /app/guide`, `/edit?box=contacts` or `notes`, `/add`, `/change?id=`,
  `/stay`, `/wifi` and `/doc`. A task ticked off today says so, with the time. The writes are same-origin POSTs; a delete asks first.
- **Bold, headings and links** (David, 2026-12-27; `worker/guide-text.ts`): kept and sent as plain text with two marks,
  `**bold**` and a line that starts with `# `. The phone's boxes show them as they will look, with a **Bold** and a
  **Heading** button (`worker/guide-edit-script.ts`, `/app/guide-edit.js`), so nobody has to type a mark; with scripts off
  the marks show. A page pasted from Google Docs or a website keeps its bold, headings, lists and links and nothing else:
  pasted HTML is read, never put on the page. An https address, or one that starts with `www.`, is a link by itself. Text
  over the limit is said while typing and is not sent.
- **`GET /app/room?parts=guide`** (a signed-in person or the display's token): the page, today's ticks, who is here, and
  whether a guest Wi-Fi is set. Never its name or password.
- **`POST /app/room/guide`** (the display's token only): tick a task off, or take the tick back. Refused for any day but
  today and for a task that isn't due.
- **`GET /app/room/wifi`** (the display's token only): the network's name and the text of its code. The password is in
  that text, so a signed-in phone is refused, and the phone page never shows it again once saved.

**On Mantel:** the Pi reads the guide every minute (`src/guide.ts`) and the page asks `GET /api/guide` every 30 seconds.
While a sitter is here, one line on Calendar, **House instructions and contacts**, shows today's tasks; what doesn't fit
is counted, done and past ones first. A tap opens the page in two halves: contacts and instructions on the left; the guest
Wi-Fi's code to scan (read each time the page is opened), today's tasks, each with a box to tick, among the day's calendar
events, and tasks for other days on the right. A half too long for the sheet scrolls by itself, by a swipe or its bar, so
the tasks are in view beside long instructions. A link is a button that opens the page, or a Google Doc to read, in the
viewer, by the same list of sites as a meal's links; a site that isn't on it yet has **Add site** beside it, which asks
first. An opened page needs the internet; the guide itself doesn't. A tick needs the internet too; one that doesn't save
says so and goes back. Nothing about a guest is on
Calendar: once a guest Wi-Fi is saved, its code is always on **House**, beside the lights (David, 2026-12-28), read while
House is open and forgotten when it is left. House is in the side bar only when a thermostat or a light is set up; the
code is also in the House guide on Apps.
The **House guide** tile on Apps always opens the page. The Pi turns the Wi-Fi text into a picture and drops it. **Anyone
who can touch Mantel can read the page, scan the code and join, so use the router's guest network, and leave alarm codes out.**

**A Google Doc of it** (David, 2026-12-27; optional; `worker/guide-doc.ts`): a copy a sitter can open from a link, one
that is still there if Mantel isn't, and a second place to edit the guide. The family makes a blank Doc, shares it with
Mantel's Google service account as an Editor, and pastes its link on the phone (setup in
[docs/setup.md](docs/setup.md#the-house-guide-as-a-google-doc)).

- The Doc always has four headings: **Contacts**, **Instructions**, **To do** and **Guest Wi-Fi QR code**.
- **Phone to Doc:** about 5 seconds after a change to the guide, the family room's alarm writes the page in one batch, all
  or nothing. **Doc to phone:** the alarm looks at the Doc every 2 minutes and takes what changed. Mantel never writes to the
  Doc because somebody typed there, so the page doesn't move under them.
- **Both at once:** each side is compared with what the two last agreed on. Tasks are merged one by one. A box that both
  changed keeps the phone's words; the Doc's are in its version history (File, Version history).
- **Only a blank Doc, or one that starts with the guide's title, is ever read or written**, so a wrong link can't wipe a
  document or fill the guide; and only at the revision Mantel just read, so nobody's typing is overwritten. An emptied Doc
  is filled again. One with more in it than the guide holds is left alone, and the phone page says so.
- **Read back:** headings, bold, links, lists (as bullets), and a table's rows as lines. Pictures, colours and other
  styles are not, and go from Contacts, Instructions and To do at the phone's next change.
- **Guest Wi-Fi in the Doc:** Mantel never puts the network's name or password there. A picture of the code that the family
  pastes under that heading is left alone, with everything after it. Anyone who can open the Doc can then join. Mantel
  can't add the picture itself: Google fetches one only from an address open to anyone.
- **Anyone who can edit the Doc can change what Mantel shows**, so a sitter gets it as a Viewer.
- Its token has the `documents` scope alone and is kept apart from the calendar's, so neither can do the other's work and
  trouble with one never stops the other. The scope reaches every Doc shared with the service account: share only this one.
- The day's ticks are never in it.
- An outage is tried again after 1, 5, 15 and then every 60 minutes. Anything a person has to fix is said on the phone page.
- Checked in workerd against a stand-in for Google Docs (`tests/helpers/google-doc.ts`), not yet against the real one.

`scripts/guide-wiring.mjs` checks the line, the page, the scrolling, the ticks and the code in Chrome, in both orientations
at all three text sizes, and `scripts/guide-edit-chrome.mjs` types and pastes into the phone's boxes. Not verified: a real phone scanning the code, a real iPhone, and the Pi.

### Ask Mantel (2026-12-23)

A person types a question ("Which evenings is everyone free next week?") and Claude Sonnet 5.6 answers from the family's
events, meals, countdowns and birthdays. It changes nothing itself. Told a birthday ("Grandma's birthday
is June 9"), something to count down to ("Count down to Hawaii on March 14"), or a new event ("Dentist for Alex Tuesday at 3:30"), it fills in that form under its answer, and
the person's own tap saves it (David, 2026-12-27). Since 2026-12-28 the same goes for a note ("Leave a note that dinner is at 6"), a poll ("Ask everyone
pizza or tacos"), a change to a countdown ("Move Hawaii to March 20"),
a house guide task ("Add trash out on Thursday to the house guide") and a meal, new or already planned ("Change tonight's dinner to tacos"). An event or a meal goes through its page's own Preview first;
a different dish takes the old one's recipe off, a recipe link in the question goes in, and the person picks which ones of a repeating meal.
An event already there can be changed ("Move the dentist to 4": it stays as long as it was), and an event or a planned meal removed ("Remove tonight's dinner"): the
answer shows which one, with a **Delete** button, and nothing goes until that is tapped. An event from another calendar, or the days of one that runs over several, can't be changed there. One form a question. Off until the Worker has a key,
`npx wrangler secret put ANTHROPIC_API_KEY -c wrangler.local.jsonc`; without one no page shows it.

- **How it works** (`worker/ask.ts`): the Worker sends the question to `api.anthropic.com` with four lookups
  (`find_events`, `find_meals`, `list_countdowns`, `list_birthdays`) and eleven forms (`fill_birthday`, `fill_countdown`, `fill_countdown_change`, `fill_event`, `fill_event_change`, `fill_meal`, `fill_meal_change`, `fill_note`, `fill_poll`, `fill_remove`, `fill_task`; `worker/ask-words.ts`), does each lookup itself and sends back only the
  fields listed there. Mantel builds the links under an answer; anything Claude writes is shown as plain text.
- **What is sent:** the question, the asking person's name and Skylight's people, today's date and time, and for what it
  looks up: an event's title, time, people and place; a meal's name, day, kind and, when asked for, its recipe; a
  countdown's or birthday's name and day. Never the house guide, saved notes, polls or votes, a countdown's milestones, photos, the house, ids, keys or sign-ins. Email addresses are taken out and links
  are cut to the site's name. The first visit says this before anything can be sent.
- **What is kept:** no question and no answer, in storage or the log. The family room keeps who may ask, who has read
  what is sent, and the counts and cost (`ask:*`).
- **Who** (`/app/ask/people`, from Settings): nobody until someone is chosen. After that only the chosen can ask or
  change the list, and it can't be emptied. Anthropic has extra rules for under-18s, so it starts with adults.
- **Limits** (`worker/ask-limits.ts`): 20 questions a person and 40 a household a day, 5 calls to Claude a question, and $40 a
  month. The dearest a question can cost is set aside before it starts and replaced by the real cost, so two phones at
  once can't pass the limit. Set a lower-level stop too: a workspace spend limit in the Claude Console.
- **When it can't answer** (busy, too slow, refused, a bad key, no credit) the page says which, and the rest of Mantel
  works as usual. Claude's own error text is never shown or logged. A refusal is not passed to another model.
- **Checked** in workerd against a stand-in for Claude (`tests/ask-worker.test.ts`, `tests/ask-limits.test.ts`) and at iPhone
  sizes in Chrome. The demo phone has it on with the same stand-in. How good the answers are is checked by hand with
  `node --experimental-strip-types --no-warnings scripts/ask-check.mjs`: 40 questions with known answers, asked of real Claude
  about the made-up household. It asks for a key unseen, costs under $2 and stops there. On 2026-12-23: 32 of 32 right,
  under a cent a question, 2.3 seconds as a rule. The questions about birthdays and filled-in forms, added 2026-12-27 and 12-28, have not been run yet.

### Speak (2026-12-28)

On a kitchen screen with a mic, **Add event** has a **Speak** button. Tap it and say "Dentist for Alex on Tuesday at 3": the
form is filled in, and Preview and Add it are as always. It adds new events only, and answers no questions.

- **How it works:** the page opens the mic on the tap (`public/speak.mjs`) and closes it on Done, on Back, 1.8 seconds after
  the last word, or after 15 seconds. The Pi or PC hands the sound to the Worker (`worker/speak.ts`), Whisper on Cloudflare's
  Workers AI turns it into text, and Claude turns the text into an event, checked by the same rules as Ask Mantel's.
- **What is sent:** the sound and the family's first names to Cloudflare; the text, those names and the date to Claude. Nothing
  from the calendar. The sound and the text are not stored or logged by Mantel; the log has seconds, cost and a code.
- **Who:** anyone in the kitchen, children too, which is why it only fills in a form. Whoever has Ask Mantel can turn it off
  under Settings, Ask Mantel (`/app/ask/people`). It has 20 uses a day, out of the household's 40, and the same $40 a month.
- **Needs:** Ask Mantel's key, the `AI` binding ([runbook](docs/runbook.md#speak-set-up)) and a mic the browser may use
  ([Linux PC](docs/linux-pc.md)). Without any one of them there is no button; a Raspberry Pi has no mic.
- **Checked** in workerd against stand-ins (`tests/speak-worker.test.ts`), and in Chrome with a made-up mic
  (`scripts/speak-chrome.mjs`). Not verified: a real mic in a real kitchen, and how well names and noise come through.

`GOOGLE_SERVICE_ACCOUNT_KEY` is a Wrangler secret (command above), never a line in a file. With the calendar id, the key
or the timezone missing or malformed, the Worker cannot reach `GoogleSession` at all and the week is Skylight only.

## Licence

MIT, see `LICENSE`. The bundled font, Atkinson Hyperlegible, is under the SIL Open Font License 1.1 (`public/fonts/OFL.txt`). The Today in history lines (`public/history/on-this-day.json`) are from Wikipedia under CC BY-SA 4.0, see `public/history/NOTICE.txt`. Daily word's guess list is the Letterpress word list (CC0 1.0); its answers are ranked by SUBTLEX-US counts from the npm package subtlex-word-frequencies (ISC), whose notice is in `docs/word-lists-notice.txt`. Family trivia's questions (`worker/trivia-bank.ts`) are from the Open Trivia Database under CC BY-SA 4.0, see `docs/trivia-questions-notice.txt`.
