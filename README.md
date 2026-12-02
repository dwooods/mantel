# Mantel

> **Unofficial. Not affiliated with, endorsed by or supported by Skylight.** Mantel reads and writes a Skylight account through [`@davidwoods/skylight-mcp`](https://www.npmjs.com/package/@davidwoods/skylight-mcp), a reverse-engineered client for Skylight's private, undocumented API. It can stop working without notice whenever Skylight changes that API.
>
> **Terms risk.** Skylight's terms of service bar access other than through its publicly supported interfaces (section 5.4) and let Skylight end the service without cause (section 16). Using Mantel with your account may break those terms, and the risk is yours. Mantel does not disguise its traffic and keeps its calls to Skylight few.
>
> **A reference, not a product.** It was built for one family's wall. Meal times, meal names and some behaviour are still hard-coded, and there is no installer and no support. Read it and borrow from it, but expect to change things to use it yourself.

Mantel is a family calendar and photo display. This package is the display itself, built to run on a Raspberry Pi kiosk: a main panel (week calendar with dinners, meals, a photo grid, settings) and a photo slideshow that takes over when nobody is using it. It serves a folder of photos on localhost. The calendar comes from Mantel's own Worker (`worker/`), read with a Cloudflare Access service token; the Pi never holds a Skylight or Google credential.

Part of a larger plan (calendar, meals and recipes, events) tracked in the build log.

## Run it

Needs Node 22.12 or newer (the Worker build tool, wrangler, requires it).

```sh
npm install
npm run build
SCREENSAVER_MEDIA_DIR=/path/to/media npm start
# open http://127.0.0.1:8787
```

## Settings

Two kinds. What a person changes on the screen (Settings in the left rail) is kept in a small file on the Pi. What only the owner sets, such as folders, the weather location and the calendar credential, is environment variables, so nothing personal is ever committed.

### On the screen

| Setting | Default | Meaning |
|---|---|---|
| Screensaver: weather, time and date, upcoming events | all on | What shows in the corner over the slideshow |
| Screensaver: meals | on | Today's meals still ahead, under the upcoming events; only the kinds shown on the calendar |
| Meal times | Breakfast 10:00 AM, Lunch 2:00 PM, Snack 5:00 PM, Dinner 8:00 PM | When each kind leaves the screensaver; quarter-hour steps |
| Screensaver: start after | 5 minutes | With no touch, the slideshow starts |
| Sleep | on, 8:00 PM to 7:00 AM | The screen turns off (backlight off) once nobody has touched it for the idle time; a touch wakes it until it is idle again. Needs the screen service on the Pi; without it the screen goes black with the backlight on |
| Show the calendar: schedule | Weekdays 6:30 to 8:30 AM and 4:00 to 7:00 PM; weekends 7:30 to 10:00 AM and 5:00 to 7:00 PM | When the calendar shows by itself; the slideshow runs at other times |
| Slideshow: order, position, blur, seconds | shuffle, fit, on, 10 | Oldest first or shuffled; fit or fill the screen |
| Calendar: week starts on, dim past events, shade weekends | Sunday, on, off | Display choices |
| Meals on the calendar | dinner only | Which of breakfast, lunch, dinner and snack show on the day tiles |
| Meals view filter | all four | Which kinds the Meals view lists. Each kind has a fixed colour |
| Text size | medium | Small, medium or large, for the panel and the corner |
| Holiday themes | on | By date, on Calendar and Meals: three emoji in the side rail's empty middle and a pale tint behind the cards, for Thanksgiving, Christmas, New Year, Valentine's, St. Patrick's, Easter, July 4th and Halloween (each for a few days up to its date), plus a drawn border along the bottom edge (a vine, garland or bunting) and a small drawn scene in the bottom corners (both corners in Month; the right one only in Week and on Meals, over the Next week box's empty bottom). The scenes are 8.5em wide (2026-12-01, was 15.5em) so in Month they take about a third of the corner day at most, below its number. They sit under any sheet. After each draw the page hides a scene that would cover a card for that draw, as on a full Next week box at Large. `scripts/header-wiring.mjs` checks this in Chrome. The rail emoji are drawn by the Pi's Noto Color Emoji font (`fonts-noto-color-emoji`); the border and scenes are original drawings made by `scripts/holiday-art.py` into `public/themes/` |

The Settings screen has five tabs: Screensaver, Calendar, Meals, Slideshow and Display (Sleep, Text size, Holiday themes and Status; Status says in plain words how the calendar is ("Up to date, read at 7:06 AM", 2026-12-01) with a **Check now** button beside it, which asks the Pi for a fresh read, at most once in 30 seconds however often it is tapped). It always opens on Screensaver, and leaving Settings and coming back does too. Every on/off setting is a pair of Off and On buttons, and the tabs, Text size and Week / Month are one joined control with the choice filled in (2026-12-01, one look for every "pick one"); lists to pick from (people, meal kinds, Meals' Show) are chips. `scripts/settings-wiring.mjs` runs the real page in jsdom against a fake Pi to check the tabs and the controls inside them are wired (not part of `npm test`; it needs `npm i --no-save jsdom`; esbuild comes with vite).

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
| `WEATHER_LAT` / `WEATHER_LON` | off | Where to read the weather for until a Home is picked on the wall (decimal degrees, both or neither). Two decimals is enough |

## The panel

The page opens on the panel: a left rail (Calendar, Meals, Weather, Photos, Settings), a header with the date, time and weather, and one view.

- **Calendar:** one week at a time, starting Sunday, Monday or Today (a rolling week: today and the next six days, set in Settings), plus a tile for the week after. On a Sunday or Monday week, once every day in the top row is over, that row shrinks to fit its compact rows (up to 42% of the height) and the days still to come get the rest. Swipe left or right (a mouse drag works over Raspberry Pi Connect), press the arrow keys, or use the ‹ › buttons above the week to move, from four weeks back to 52 forward (a year; David, 2026-11-21; was eight); tapping the week's dates opens a month calendar (David, 2026-11-21) where a tap on any day in that range jumps to its week (the week on screen is shaded, today outlined, days outside the range greyed, Close or a second tap on the dates shuts it); **Today** returns to this week, and so does leaving the panel alone. This week and next come from the five-minute reading; any other week is read from the Worker when you move to it (`GET /api/week/at?offset=N` on the Pi) and kept for five minutes, or until a change is made from the wall; the page forgets weeks older than that as it reads new ones, so a year of browsing does not pile up in memory. Each event is a card with its title, time range and the people's initials, filled with the person's colour and split when there are several (people and calendar labels alike, as on Skylight: a feed event with a person is two colours, a holiday is its label's colour); events on Mantel's own Google calendar take the colour Skylight gives its copy (the calendar's label) once Skylight has synced it, and a fixed colour until then. All-day events come first, then the meals switched on for the calendar, then the timed events. A full day says "+N more". Today hides what is already over first, earliest first, and says so: "+2 earlier" at the top when only those are hidden, "+1 earlier · +3 more" at the bottom when later ones are hidden too (2026-12-01; before, the earlier ones were counted in "+N more", which read as later ones).
- **Look (design review, 2026-11-18, scored against the Project's design rubric):** one bundled font, Atkinson Hyperlegible (SIL OFL 1.1, licence in `public/fonts/OFL.txt`), served by the Pi so the screen shows the designed face. At Medium on a 1080p screen event titles are about 24px, times 20px and initials 18px; five rows a day at Medium. A card is filled with its first person's colour; a second colour (another person, or a label such as a school) is a stripe on the left edge, never half the card. Today stands out: a stronger tint, a thicker outline and the date in the accent (the same marker as the month view's; the "Today" tag went 2026-12-01, one marker is enough), and today's dinner in full ink. A day with no events says "Nothing planned", the words Meals uses. A thick red line with the time on it (in the household's zone, redrawn on the minute so it matches the header clock) marks the first event still to come; when nothing is left today, the same line and time sit under the day's events, above the dinner. Each day has three bands: all-day events as thin strips under the date (two at most, then "+N all day"), timed events in the middle (the only band that grows, and the only one "+N more" counts), and the meals switched on for the calendar pinned at the bottom, on at most two lines, each meal marked by a small drawn icon in its kind's colour (a cup for breakfast, a burger for lunch, an apple for a snack, a knife and fork for dinner; each carries its name for a screen reader): today shows the next meal by the household's clock (breakfast until 10:00, lunch until 2:00, snack until 4:30) and then dinner; every other day shows dinner, or its first planned meal when no dinner is planned. When more meals are planned than show (on today, counting only those still to come), "+N meals" ends the top meal line (so dinner keeps the whole width); tapping a day's meals opens a meal sheet over the calendar: one meal shows its details at once (name, kind with its icon, the day, how it repeats in words ("Every Monday and Thursday, until Feb 23, 2027", or just "Repeats" for a rule the library cannot describe), "For" and the people it is for, then its Instructions and Note as typed in Skylight); several are listed in the day's order and a tap opens one, with Back to the list and Close to the calendar. Instructions and Note are text a person wrote: escaped, shown with their line breaks, capped at 5,000 characters, and a link in them stays plain text (never tappable, so the kiosk cannot be sent to another site); a long recipe scrolls inside the sheet. Once the sheet is open, the day's meals are read fresh from the Worker (`GET /api/meals/day` on the Pi); when that read names the meal once, Edit and Delete appear. Edit changes the name (on-screen keyboard), the kind (four chips with their icons) and who it is for; a repeating meal first asks which days (Only this day, This day and every later one, Every day), then a preview shows what changes before Save. Delete on a repeating meal asks which days too, then confirms with what will go. Instructions, notes and moving a meal to another day are not offered from the wall. A meal with instructions or a note opens in a wide sheet so the text fits without scrolling. On the Meals screen, tapping a meal opens the same sheet at that meal's details (Back shows the day's meals). "+ Add" in the header on the Meals screen (the same button, in the same place, as the calendar's "+ Add", 2026-11-24), and "Add a meal" on the meal sheet, open a form: the name (on-screen keyboard), the day (− and + move one day; tapping the day opens a month to pick any day from today on, 2026-11-22), the kind, who it is for, and how it repeats. Repeats is one line beside the name, in the same place whether or not the keyboard is up, reading as the rule in words ("Every Tuesday, until Jan 24, 2027 ›" or "Doesn't repeat ›"); tapping it opens a Repeats step of its own with Back, in Skylight's order and words (2026-11-24): Repeats Off or On (On starts weekly), Every 1 to 99 with Day, Week, Month or Year, On (weekdays for weeks, with the first day's weekday fixed on; the date or the nth weekday for months), Repeats until, and the rule in words at the bottom. Daily and weekly must end: the end starts 2 months after the first day and can be moved up to a year after it, from its own calendar step inside Repeats. Monthly may have an end or "No end"; yearly has no end. There is no count of times (David, 2026-11-20/21 and 2026-11-24). Back from Repeats returns to the form as it was, keyboard included. The keyboard shows while the name is being typed; tapping anything else on the form puts it away. Day and Kind share a row. The form and Preview fit a 1080p screen at every text size with up to 12 people, without scrolling (2026-11-22; at Large it was 126 px over, so Preview was below the screen): when a sheet would be taller than the screen its keyboard gives up height first (keys from 2.7em down to 2.1em, 2026-11-25), and the add-event form gets the same. `scripts/sheet-fit.mjs` checks this in Chrome (not part of `npm test`; it needs `puppeteer-core` and Chrome, see the file). A preview shows what will be added before Add: for a repeat, the rule in words, the library's first five dates and last date, and, when the rule skips months, "In the first year, no meal in ..." (the library only looks at the first year). Events that are over shrink to one line on a lighter fill (title and time, no badges), in dark text that keeps 4.5:1 contrast; a past day is marked by its quieter name, not by fading the whole card (fading stacked and took past rows under 4.5:1). After drawing, the page measures each day: if its cards do not fit, the last ones are hidden behind "+N more", so no card is ever cut in half; a day with no meal shown has room for more events. Today is not cut by a row count at all: the page measures it (margins included, so the card under the now line is no longer cut at the bottom) and hides what is over before anything still to come. The week bar is in the header: ‹, the dates as a short range ("Nov 15 – 21", "Nov 29 – Dec 5", a button that opens the month calendar) and › as one joined control, then Today when away from this week. The bar sits in the same place on Calendar (Week and Month), Meals and Photos, and does not move when Today appears: the chips' slot keeps its width where a screen has no chips, the arrows and label keep one width whatever the label says, and the bar keeps room for Today (2026-12-01). At Large text there is no room for that, so there Today pushes the bar left and a month's name shortens ("Jan 2027", never cut) while it shows. `scripts/header-wiring.mjs` measures all of this, and today's list on a busy day, in Chrome (not part of `npm test`). **Week or Month** (2026-11-27): two chips left of the bar switch the calendar between the week and the calendar month, as Skylight's Week and Month; the choice is a setting (`calendar.view`) and stays when the wall is left alone, which only brings it back to this week or this month. The month is drawn in whole weeks (Monday first when the week starts on Monday, Sunday otherwise): all-day events are bars across the days they cover, in at most two rows; each day lists its meals (the kinds shown on the calendar) and then its timed events with their start, one line each, and a day that does not fit ends with "+N more". A tap on a day, bars included, opens that day's sheet. The bar names the month; ‹ and › step a month, and Today comes back. The month reads the weeks it shows from the Pi's `/api/week/at` (each reading covers two weeks, so three or four readings a month) and reads them again every 15 minutes while someone has touched the screen in the last 15 minutes, every hour otherwise, and never while the wall is dark; a touch on a month left alone reads its older weeks at once. This week and next always come from the wall's own 5-minute reading, so a change made in Skylight shows there as on the week. It goes to this month and the next twelve; not to last month, because the Pi reads at most four weeks back; this month's first row can reach five weeks back on the last days of a month, and those days are shaded as not read rather than shown empty. `scripts/month-wiring.mjs` checks the wiring in jsdom (not part of `npm test`). The Meals screen has the same week bar, in the same place in the header (2026-11-24): its two weeks are headed "This week", "Next week", "Last week" or the dates, a tapped meal opens on that week's meal, and leaving the screen comes back to this week; `scripts/meals-week-wiring.mjs` checks the wiring in jsdom (not part of `npm test`). Every button shares one shape (0.7em corners), light for secondary and filled for the one main action, and every touch target is at least 48px at Medium on 1080p, and the calendar has no scrollbar. On a day with room, an event's whole title shows on up to two lines; a day that would not fit them drops back to one line each before any card is hidden, and the week-after tile is always one line. Tapping an event card opens that event directly when the day's list names it once and it can be edited; otherwise the day's list opens.
- **Adding an event:** **+ Add** in the header (a filled button, the header's one main action) opens a sheet with the title and an optional place side by side, then the date, All day (Off or On), start and end, who it is for, the calendar (its notes run together as one short paragraph) and a keyboard built into the page (a real keyboard works too). The form fits a 1080p screen at every text size with up to 12 people and every calendar note (2026-11-25; at Large it was up to 180 px over): the keys give up height first, down to 52 px at Large, never under the 48 px touch target. Touching the date opens a month to pick from; touching a time opens a number pad to type it (8 0 5 for 8:05, AM or PM), so times are not limited to quarter hours. **Repeats** (2026-11-28, Skylight backend only) is one line beside "For", reading as the rule in words ("Every Tuesday, until Mar 2, 2027 ›" or "Doesn't repeat ›"); tapping it opens the meal form's Repeats step, with the event's own rules (library 1.29.0): a weekly repeat is on the event's own day only (the step says so and that more days need another event), daily and weekly end on a date at most a year after the first day (2 months by default), monthly may have no end, yearly has none, and there is never a count. Moving the event's day keeps the rule fitting it. The edit form has no Repeats: the library cannot change a repeat. A row of its own did not fit at Large text, so Repeats shares the people's row (David chose it, 2026-11-28). **Preview** asks the Worker what it would add and shows exactly that, and for a repeat the rule, the library's first five dates, its last date (or "No end") and, when a month or a year has no such day, which ones are skipped; a repeating preview without the library's dates has no Add it. **Add it** adds it to the calendar chosen. The Pi's server sends a closed set of fields and hands back either the event or one of a fixed list of reasons, never text the Worker or Google wrote.
- **Changing or deleting an event** (Skylight backend only): touching a day opens that day's sheet, read fresh from the Worker. Touch an event (rows that can be changed carry a **›**), then **Edit** (the same form, filled in) or **Delete**. A repeating event first asks which ones: only this one or every one for a change; only this one, this and every later one, or every one for a delete. Nothing is chosen for you. A change is previewed as was and now, then **Save**; a delete names the event and what it reaches, then **Delete**. Every sheet follows one rule: **Back** goes one step back and keeps what was typed, **Close** goes out to the calendar and changes nothing, and there is at most one main action. Neither the wall nor `/app/add` says where an event is saved or which service holds it. That includes Google: every calendar Mantel can change here is Google-backed, so an edit or delete reaches everyone that Google calendar is shared with, and the screen does not say so (David's call, 2026-11-18, to keep plumbing off the wall). Only the fields you changed are sent. The event's id, date and version stay in the page's memory while the sheet is open and never go into the page's HTML. An event changed elsewhere since the sheet opened is refused (`stale`) and nothing is changed. On the Google backend every event shows as not changeable. The Pi's routes are `GET /api/events/day?date=`, `POST /api/events/edit/preview|commit` and `POST /api/events/delete/preview|commit`, with the add route's guards (same Origin, JSON, 2 KB), and they hand back a fixed set of fields or reasons, never text the Worker or Skylight wrote.
- **Meals:** this week and next, each meal an outlined card in its kind's colour (breakfast, lunch, dinner, snack), with a filter to hide a kind.
- **Photos:** a grid of small copies (made by the photo job). Touching one starts the slideshow from that photo and holds it 20 seconds before playing on (David, 2026-11-29). A slideshow started from Photos follows the order Photos shows, whatever the Order setting: a swipe goes to the next or previous photo there, from the last round to the first and from the first back to the last, and left alone it plays on in that order. The wall's own slideshow (nobody touched a photo) keeps the Order setting. In any slideshow, the one started from Photos and the one the wall shows when left alone, a sideways swipe (80 px or more, mostly across; right to left is next, as on the calendar) shows the next or previous photo and holds it 20 seconds; the slideshow keeps the last 50 photos shown, so a swipe back goes through what was on screen, and playing on goes forward through them before taking new ones. A tap leaves: back to Photos when the slideshow was started there, else to the calendar. Starting from a touched photo lets the last picture go first, so the slideshow opens on dark and the chosen photo fades in, never the one left from last time. The arrow keys swipe too. A touch is decided when the finger lifts, so a swipe never wakes the panel; the dark screen's first touch still only wakes it. The slideshow sets `touch-action: none` and its pictures cannot be dragged, or the browser cancels the touch mid-swipe (found in Chrome, not in jsdom). The grid is newest first, grouped by age (David, 2026-11-30, "Automatic by age", no setting): the last 14 days get a heading per day ("Today", "Yesterday", "Sat, Nov 28"), older photos in the current month a heading per week ("Week of Nov 8", the week starting on the calendar's week start and never before the 1st), and every earlier month one heading with all its photos under it ("October 2026"); "Date unknown" for a photo with no date; the day is the photo file's date in the household's time zone (a NAS photo carries the NAS file's date, which may be the day it was copied rather than taken). There is no note line above the grid (David, 2026-11-30), and each tile tells a screen reader where its photo came from. The grid never scrolls: it shows what fits, measured from the real layout (columns, tile height and the room under the header, so any text size works), and a page bar in the header, in the place of the calendar's week bar, turns pages ("‹ Page 2 of 5 ›", only when there is more than one page): the arrows, a sideways swipe (left is older photos) and the arrow keys all turn it. A day that does not fit carries on at the top of the next page under "(continued)"; a heading is never alone at the foot of a page. The page starts at 1 whenever Photos is opened, and the grid is measured again when the layout settles (the first draw can come before the font; found in Chrome, the page count said 7 where it was 5). `/api/media` gives each item a `source` (`nas`, `upload` or `usb`, from the reserved top-level name prefixes) and `at` (the file's date in ms), never a name or path; the server lists oldest first and the page turns it round. Adding photos is the header's **+ Add** (the same button, in the same place, as the calendar's and Meals'; David, 2026-11-29). It shows only while the Pi has a way to add: with one way (phone uploads) it opens that sheet at once; with two (the Pi's `/api/upload/info` also says `usb`, true when `MANTEL_USB_ROOT` is set) it opens an "Add photos" step with **From a phone** and **From a USB stick**, and the phone sheet then has Back (Escape is Back there). The phone sheet is a sheet with a QR code of the upload page's address, the address in words, and the Wi-Fi network to join by name (read from NetworkManager with `nmcli … --rescan no`, kept a minute, never logged or stored; "the home Wi-Fi" when it cannot be read). The page asks the Pi whether uploads are on each time Photos opens, so turning them on or off needs no reload; the sheet reads the address each time it opens, and closing it re-reads the photo list so new photos show at once. **Deleting a photo (David, 2026-11-30):** a finger held still (0.6 s, moving less than 12 px) on a photo opened from Photos asks "Delete this photo?" with **Cancel** and **Delete**; there is no bar or button on the photo, and a tap leaves as it always did. The question is the same for every photo, whatever its source; it says the photo's day and that it is removed from the wall. While it is open the slideshow stops advancing, Cancel holds the photo 20 seconds again, and Delete shows the next photo (or goes back to Photos, with "Deleted.", when it was the last). A finger that moves 80 px or more is a swipe; one that drifts between 12 and 80 px ends as a tap and leaves. The long press works only on a photo opened from Photos, not in the wall's own slideshow, and the lift after it is never a tap; the browser's own long-press menu is blocked in the slideshow. The route is `POST /api/photos/delete` with `{ "id" }` on 127.0.0.1 only (same origin, JSON, 16-hex id; not on the upload listener): the server looks the id up, resolves the real path under the media root and removes an image and its small copy (409 for a video, 404 for an unknown id). A phone upload or USB import (a top-level `upload-…` or `usb-…` file) is removed for good. A NAS photo would be copied straight back by the hourly photo job, so its name (the cached copy's path, `IMG_0001.HEIC.jpg`) is first added to `.hidden-photos.json` in the photo folder, which the job skips and prunes (see [docs/photo-job.md](docs/photo-job.md)); if that list cannot be written the photo is left alone. The photo job then also writes the photo to `delete-requests.txt` in a small share the Pi may write to (`PHOTO_REQUESTS_DIR`, only if the share holds the marker `.mantel-requests`), and a script on the NAS (`deploy/nas/mantel-delete-requests.sh`, run just before the hourly copy) permanently deletes the original: image files only, inside the Mantel folder only, only if its modification time still matches the one the Pi wrote, at most 20 a run, every decision logged. Once the original is gone the hidden name is dropped, so the same photo can be added again and show up. Steps and timing are in [docs/photo-job.md](docs/photo-job.md). It needs the photo folder writable for the service, which phone uploads already require (`ReadWritePaths`). The backup copy of a phone upload or USB import (below) is not touched, so a delete on the wall leaves it on the NAS. Once an hour the photo job copies the top-level `upload-…` and `usb-…` files to a `mantel-backup` share on the NAS (`PHOTO_BACKUP_DIR`, only if the share holds the marker `.mantel-backup`; add-only, it never deletes or overwrites there; steps and how to restore are in [docs/photo-job.md](docs/photo-job.md), "Backing up uploads").
- **Settings:** the table above in five tabs, plus read-only status.

The Pi's server reads the Worker's `/app/week` every five minutes with the service token and hands the page a cleaned copy at `/api/week`. **While the wall is dark (its Sleep hours, Settings > Display) the timer reads nothing, retries included** (David, 2026-11-23; about 11 of 24 hours with the default 8 PM to 7 AM, so nearly half the calls): it checks the clock every minute and reads again two minutes before the screen wakes, so the morning's first screen is fresh. A touch that wakes the wall inside sleep hours asks `POST /api/week/wake` (same Origin) for one read, which happens only if the last read began more than three minutes ago; reads that follow a change from the wall, and weeks opened on demand, are not paused. The Pi's sleep check (`readsPaused` in `src/settings.ts`) is a copy of the page's `asleep`; a test runs both over every minute of the day. The page hands over: this week and next, only known fields, text length-capped, colours six-digit hex or nothing. The token goes out only in two request headers, to the one configured https host, and redirects are not followed (a redirect means Access refused the token). The page escapes every title, location, meal name, meal instruction and note; they are family-typed or come from a calendar feed.

When the calendar cannot be read the panel says why (not set up, signed out, access refused, cannot be reached) and keeps showing the last good week, marked with its time, for up to six hours. It never falls back to another credential.

**After a deploy.** `npm run deploy:pi` ends with a read-only smoke check on the Pi (version, week, calendar list; see `docs/runbook.md`); a failure fails the deploy. The Pi's server serves a short fingerprint of the page's own files at `/api/version`. The page checks it every minute and reloads itself when it changes, so a `deploy:pi` shows on the wall without a hand reload; it waits while a sheet is open or the screen was touched in the last 30 seconds. The header keeps the date, time and weather on one line; on a narrow screen the week range is what shortens.

**Starting up.** Until the Pi's server has finished its first read it reports `starting`, and the panel says "Starting up…" in the calendar's place with no red banner. A "cannot be reached" (the Worker, or the Pi's own server while it restarts or the page reloads) is also shown as starting for its first minute; after a minute of failing the panel says so. Signed out and access refused show at once, since waiting will not change them. While the reading is not right the page asks again every 5 seconds, and the Pi's server retries the Worker after 10, 20, 40 and then every 60 seconds until it has a week. The same short retries follow any failed read later on, while the last good week stays shown, so a brief network drop clears in seconds rather than at the next five-minute read (2026-11-22).

**Read failures in the journal.** The Pi's server writes one line when a read of the Worker fails, for example `week: this week read failed (unavailable, http 502)` or `week: +2 read failed (unavailable, TimeoutError)`, and one line when reads work again (`week: this week read ok again after 3 failed`). The same failure is not repeated on every retry. A line holds only which week, the state and the HTTP status or the error's name: never the Worker address, the token, an error message or anything from the reply. To see them on the Pi: `journalctl -u mantel-screensaver --since today --no-pager | grep 'week:'`. A read whose connection fails outright is tried once more at once and logged as `week: a read could not connect (TypeError EAI_AGAIN; links up: wlan0); trying once more`: the code is Node's reason (`EAI_AGAIN` a DNS timeout, `UND_ERR_CONNECT_TIMEOUT` no answer to the connection in 10 s) and `links up` names the Pi's network links that were up at that moment (`none` means the Pi itself was off Wi-Fi; `wlan0` means it was on Wi-Fi and the router or internet did not answer). Names only, never an address. The server waits for the network at boot (`network-online.target`, wanted, not required), so it still starts without Wi-Fi.

**Panel, slideshow or sleep.** During sleep hours the screen is off unless someone touched it within the idle time; sleep wins over a scheduled calendar time. **Sleep** at the bottom of the side rail (under Settings; Skylight's "Enter Sleep Mode Now", David, 2026-11-27) turns the screen off at any hour; it stays off until someone touches it, and a scheduled calendar time does not end it. The calendar keeps being read every five minutes while it is off this way (David's choice; only sleep hours pause reads). **Off means off** (2026-11-27): a small service in the desktop session, `mantel-screen` (`src/screen.ts`, `deploy/pi/mantel-screen.service`), powers the HDMI output down with `wlopm` so the monitor goes to standby with its backlight off (the monitor shows its own blue "No signal" for a few seconds first), and turns it on at any touch, read from the touchscreen itself since the browser sees nothing while the screen is off. It answers only on 127.0.0.1:8788 and only to the wall page's origin. Every switch is read back and tried once more through the opposite state when the two disagree (on the Pi, `wlopm` once reported off for a lit screen and refused to switch). **Connect holds the screen** (2026-12-01): while someone watches through Raspberry Pi Connect's screen sharing, its `wayvnc` holds the screen's power control; `wlopm` then lists the lit screen as "off" and cannot switch it, until about a minute after the viewer leaves. Nothing on the Pi tells that from a real off (`wlr-randr` says "enabled" both ways), so failed switches are bounded instead. **A switch that does not take is not hammered** (2026-12-01): retried every 5 seconds for 83 minutes, the off-and-on toggling ended with the page's renderer dead and the wall white. Now a failed switch is not tried again for a minute (a repeat ask only reads), a retry is the switch alone (only the first try goes through the opposite state), a touch still tries at once, and the page waits a minute before re-sending a request that failed (Sleep always sends). The page asks about the screen every second while dark and every five seconds otherwise; if it stops asking for two minutes with the screen off (the page is gone), the service turns the screen on. Every off carries the wake count the page has seen, so an off already on its way cannot undo a touch; touches in the 1.5 seconds after an off are the finger lifting off Sleep and are ignored. **A dead page restarts the browser** (2026-12-01): the same service notices when the page stops asking (its renderer died and Chromium showed white for hours) and, once `MANTEL_KIOSK_RESTART` is set, runs `deploy/pi/mantel-kiosk-restart.sh` after two minutes of silence, then waits 10 minutes, doubling to an hour, before another try (`src/kiosk-watchdog.ts`; setup in `docs/runbook.md`, "The wall is white"). Without the service the page behaves as before (a black page). `scripts/screen-wiring.mjs` checks the page's side in jsdom (not part of `npm test`). Setup: `docs/runbook.md`, "Screen off at night". Otherwise, inside a scheduled time the calendar shows. Outside one, the slideshow starts after the idle time. Any touch, click or key brings the panel back; that first touch only wakes it and does not press what is under the finger. Photos chosen from the grid play until a touch or until the next scheduled time starts. If the panel's script fails to load, the slideshow starts by itself. While the screen is dark the slideshow lets its photos go (the full-size picture and its blurred copy), so they are not held in memory all night; waking to the slideshow loads the next photo. A page that loads during sleep hours (after a deploy at night, or the nightly reload) starts dark rather than lighting the room for the idle time. Once a night, the first time the screen is dark after 3:00 AM by the display's clock, the page reloads itself, as a guard against memory growing over days in a browser that never closes; never while a sheet is open, and not at all if sleep is off (David, 2026-11-21).

Checked in headless Chromium against a fake week (behaviour checks with touch emulation) and by unit tests. On the real Pi (2026-11-15) the calendar, settings file, thumbnails and reboot were seen working with the real service token. **Adding an event has only run against fakes: not on the Pi and not against the real Worker. Nothing has run on a touch screen.** Changing and deleting an event ran in jsdom against a faked Pi server (day sheet, edit preview and save, scope chooser, delete confirm, Escape), not in a real browser, not on the Pi and not against the real Worker or Skylight.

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

**The Weather screen, second version** (David, 2026-11-28, "do it" to the plan for an 8 to 9 design score). Top to bottom: a **National Weather Service alert strip** when one is in force (amber; red for Severe or Extreme), **today's card** tinted by the weather now (sun, cloud, fog, rain, snow, storm, night; text stays dark, every line at least 5.9:1) with the summary sentence large and **what to wear and take** as words, never buttons (warm coat under 45°, jacket under 58°, light layer under 66° by the coldest of now's feels-like and the hours to 9 PM; umbrella from the first hour at 50% or "maybe" from 30%; sunscreen from UV 6; wind from 25 mph; poor air over 100), **the hours** in 8 bigger columns (now and the next 3 hours, then every 2 hours up to 11 PM, never the small hours; late in the evening the rest are tomorrow from 7 AM, marked "Tomorrow"; a tapped day 7 AM to 9 PM every 2 hours) with a bar per hour for the chance of rain (the row is left out on a dry day) and sunrise and sunset in the heading, **the seven days** as outlined cards (a hint on today says they can be tapped), then **your week in the weather** (each timed event from now through the forecast's last day, with the weather at its starting hour; titles escaped; wet ones in bold; rows that do not fit are hidden by the page and counted in "+N more") beside four details (chance of rain, wind, UV, feels like). Alerts come from `api.weather.gov/alerts/active?point=` (US only), with a `User-Agent` naming Mantel as the NWS asks, the point rounded to 4 decimals, no redirects, and only each alert's name, severity and end kept; a failed read keeps the last list for up to three hours, and an alert drops at its own end.

Dimming is a software filter. It does not switch the panel off; do that at the OS or panel level if you want the backlight down.

## Supported media

JPEG, PNG, WebP, MP4/M4V, WebM. Not supported: HEIC (iPhone originals) and MOV/HEVC, because Chromium on a Pi will not decode them reliably. Convert on sync (below).

## Getting photos onto the Pi

Keep the photos on a NAS and let the Pi keep a resized local copy, so the screensaver keeps working when the NAS or network is down. `npm run photos:sync` (run hourly by a systemd timer) mirrors a mounted, read-only NAS folder into the folder the screensaver serves: images only, HEIC converted to JPEG, longest side 1920 px, rotation applied, metadata removed, photos deleted on the NAS removed, and nothing deleted when the NAS is off or the listing looks wrong. The job deletes only what it made: files at the top of the folder named `upload-…` or `usb-…` (phone uploads and USB imports, added later) are never touched. Setup, the timer and the first real checks are in [docs/photo-job.md](docs/photo-job.md).

| Variable | Default | Meaning |
|---|---|---|
| `PHOTO_SOURCE_DIR` | required | The mounted NAS folder (read only) |
| `PHOTO_CACHE_DIR` | required | The folder the screensaver serves (`SCREENSAVER_MEDIA_DIR`) |
| `PHOTO_MAX_EDGE` | `1920` | Longest side in pixels (640-4096) |
| `PHOTO_QUALITY` | `85` | JPEG quality (40-95) |
| `PHOTO_CONVERT_BIN` | `convert` | ImageMagick command (`magick` on ImageMagick 7) |

Needs ImageMagick with a HEIC decoder. Running on a real Pi 5 since 2026-11-14.

### Photos from a phone (optional, home network only)

Anyone on the home Wi-Fi can add photos from a phone (David, 2026-11-29: no PIN, no sign-in). With `MANTEL_UPLOAD_PORT` set (8789 here), the Pi's server opens a second listener on every network address at that port, beside its own on 127.0.0.1. It serves the upload page (`public/upload.html`) at `/` and takes photos at `POST /upload`, and answers 404 to everything else: none of the wall's settings, calendar, media or other `/api/*` routes are reachable on it. Photos never pass through Cloudflare, and it never works away from home. The Photos screen's **+ Add > From a phone** shows a QR code of `http://<the Pi's address>:<port>`, drawn on the Pi by Mantel's own encoder (`src/qr.ts`; the Pi has no npm packages).

- **On the phone:** in the wall's own font (the listener serves the two Atkinson Hyperlegible files at `/font-400.woff2` and `/font-700.woff2`, nothing else from the folder). Choose photos (the phone's own picker, several at once), the chosen photos as small previews, **Upload N photos**, "Uploading 4 of 12…" with each preview dimmed while it is sent, then a tick or a cross on each, "Added 12 photos to the wall." in large type, and **Add more photos** (it opens the picker again). Before anything is chosen the button is a quiet outline. A lost connection stops the rest without marking them failed. Small print says anyone on the Wi-Fi can add photos and why the browser calls the page "Not Secure". At most 50 photos at a time and 30 MB a photo; one photo per request, so a slow phone never holds a big request open.
- **What goes in:** images only, judged by their first bytes (JPEG, PNG, HEIC/HEIF), never by name or the type the phone gives; the decoder is named from those bytes. Each photo is converted like a NAS photo (longest side 1920 px, rotation applied once, metadata including location removed), with a thumbnail, written to hidden temporary names and then renamed `upload-<date>-<time>-<random>.jpg` at the top of the photo folder, which the hourly photo job never deletes. Nothing half-written is ever visible, and temporary files are removed on every path.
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

Photos can be copied in from a USB stick at the wall (David, 2026-11-29, option A). Nothing pops up when a stick goes in: **+ Add > From a USB stick** (or **+ Add** alone when phone uploads are off) opens a picker.

- **The picker:** a sheet with the stick's photos newest first, twelve small copies a page (6 by 2), a page bar with arrows (the arrow keys turn it too), and one chip per stick, by the name the system mounted it under, when more than one is in. A tap picks or unpicks a photo (a tick and an outline); **Pick all N** picks every photo on the stick that is not already on the wall, not only the page, and **Clear** unpicks them. A photo already on the wall is dimmed with an **Added** label and the hint counts them ("12 photos on the stick, 4 already on the wall"); a tap on one is refused with "That photo is already on the wall." (David, 2026-12-01). The main button reads **Add N photos**, a quiet "Pick photos" while nothing is picked, then "Adding 3 of 12…". When every photo is in, the sheet closes with "Added 12 photos." and Photos shows them at once. A photo that fails is marked with a cross and stays picked, with one sentence saying what happened; a full disk or a stick taken out stops the rest and says so. With no stick in, the sheet says so and "Waiting for a stick...", and asks the Pi every 2 seconds while it stays open, so a stick put in shows its photos with no tap (nothing pops up when the sheet is closed). An empty stick or a failed read says what to do, with **Look again**. Close (or Escape) stops after the photo in hand; Back returns to the Add photos step when there is one. The wall stays awake while photos are added, and the idle reset closes the sheet.
- **Never writes the stick:** the server reads directory listings and file bytes, nothing else. Sticks are mounted read-only by the system (below); the picker's small copies (320 px) go to the service's private `/tmp`, made one at a time and emptied at each start.
- **No paths reach the page:** a stick is a 16-hex key of its mount point and a photo a 16-hex key of its path on the stick, looked up in the server's last listing. Before a photo is read the server checks the stick is still mounted and that the file's real path is still inside the stick, so a link swapped in after the listing cannot lead out of it.
- **What goes in:** `.jpg`, `.jpeg`, `.png`, `.heic` and `.heif` files are listed (hidden files, macOS `._` copies, `$RECYCLE.BIN`, `System Volume Information` and links are skipped; at most 8 folders deep, 5000 photos and 80 MB a photo). Each is then judged by its first bytes, never by its name, and converted exactly like a phone upload: longest side 1920 px, rotation applied, metadata removed, a thumbnail, temporary names then a rename to `usb-<date>-<time>-<random>.jpg` (the import time) at the top of the photo folder, which the photo job never deletes and backs up to the NAS. Phone uploads and USB imports share one lock, so only one photo is converted at a time whichever way it came, and the 2 GB free-space floor applies to both.
- **Already on the wall:** each import records a fingerprint of the stick's file (a SHA-256 of its size and its first and last 64 KB; not its name or path) against the wall photo it made, in `.usb-imported.json` in the photo folder (hidden, so the grid and the photo job leave it alone; written through a temporary name). An entry counts only while its `usb-…` photo is still in the folder, so deleting the photo on the wall lets it be added again. Listing a stick reads a file for this only when its size matches an entry, so a new stick costs nothing extra. The same file moved or renamed on the stick is still recognised; two different files with the same size, head and tail would be taken as one (not seen in practice for photos). Phone uploads are not checked against it.
- **Routes (127.0.0.1 only, not on the upload listener):** `GET /api/usb/sticks` (`[{key, label}]`), `GET /api/usb/photos?stick=` (`[{id, at, added}]`, or 404 when the stick is gone), `GET /api/usb/thumb?stick=&id=` (a JPEG), and `POST /api/usb/import` with `{ "stick", "id" }` (same origin, JSON): 200 added, 409 already on the wall, 503 busy (the page waits a second and asks again), 507 full, 404 gone, 415 not a photo, 422 unreadable, 500 failed.

**The Pi's mounts (option A, set up 2026-11-29):** the desktop mounts sticks at `/media/<desktop user>/<id>`, read-write and closed to `mantel`. Two files change that: `/etc/udev/rules.d/99-mantel-usb.rules` sets `UDISKS_FILESYSTEM_SHARED=1` for USB filesystems, so they mount at `/media/<id>`, and `/etc/udisks2/mount_options.conf` mounts vfat and exFAT read-only with `nosuid,nodev,noexec`. Copies are in `deploy/pi/` (`99-mantel-usb.rules` and `udisks2-mount_options.conf`); install them with `sudo install -m 644 deploy/pi/99-mantel-usb.rules /etc/udev/rules.d/` and `sudo install -m 644 deploy/pi/udisks2-mount_options.conf /etc/udisks2/mount_options.conf`. Apply them with `sudo udevadm control --reload` and `sudo systemctl restart udisks2`, then replug the stick; `findmnt /media/<id>` should show `ro`. NTFS sticks are not covered. To undo, delete the two files and run the same two commands.

**Turning it on (once, on the Pi):**
```sh
sudo -v
echo 'MANTEL_USB_ROOT=/media' | sudo tee -a /etc/mantel-screensaver.env
sudo systemctl restart mantel-screensaver.service
journalctl -u mantel-screensaver.service -n 5 --no-pager
```
The journal should say `usb: photos from sticks under /media`. To turn it off, remove that line from `/etc/mantel-screensaver.env` and restart the service.

## Kiosk (Raspberry Pi OS)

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

## Measuring the wall

Whether the wall is smooth and stays within memory, measured on the Pi itself against lines set before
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
slow and says nothing about the wall in use, and it prints "not checked" and fails the kill line when the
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
- The Pi's local server writes nothing of its own beyond its settings file, its places file and, when phone uploads or USB import are on, `upload-…` and `usb-…` photos and their thumbnails in the photo folder (and the USB picker's small copies in its private `/tmp`; it never writes a stick), and removes those same `upload-…`/`usb-…` photos when someone deletes one on the wall (see "Photos from a phone": a separate listener with its page and one route only). Its event routes pass an add, change or delete on to the Worker, which checks it again (see "Changing the calendar" below).
- No credentials, hosts or personal paths belong in this repo. Use environment variables.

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

### `GET /app/week?from=YYYY-MM-DD&to=YYYY-MM-DD`

Everything the display needs for one redraw. `from` defaults to today (in `SKYLIGHT_TIMEZONE`) and `to` to six days later; the
range may cover at most 14 days. The response has `generatedAt`, `today`, `range`, `sources`, and four sections: `profiles`,
`events`, `meals`, and `chores` (today only). Each section is `{"status": "ok", "items": [...]}` or `{"status": "unavailable"}`, so one
failed read does not blank the screen.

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

- `sources` is `{"skylight": ..., "google": ...}`, each `ok`, `signed_out`, `unavailable` or (Google only) `not_configured`.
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
- Sign-in is `/app/setup/skylight`, behind Access: start a sign-in, sign in at Skylight, paste the address Skylight ends on into a password field (POST body only). It uses the library's `/setup` entry (skylight-mcp, pinned at exactly 1.29.0). Every POST needs a same-origin `Origin` header. Messages are fixed text; nothing pasted or received is echoed, and no response contains a token.
- Tests fake Skylight (Miniflare `outboundService`); no real token, frame id or network is used. `tests/fixtures/` is a
  test-only Worker and is never deployed.

### Google Calendar

By default (`WRITE_BACKEND` unset or `google`) Mantel does not write to Skylight. New events are written to a Google calendar made for Mantel, as a Google service account
that the calendar is shared with at "Make changes and see all event details". Skylight picks the events up through its own Google sync once
that calendar is linked in Skylight.

- Access is a service account key, not a sign-in. The key file is one Wrangler secret (`GOOGLE_SERVICE_ACCOUNT_KEY`).
  Mantel signs a short request with the private key, trades it for an access token that lasts about an hour, and keeps only
  that token in the object's storage. There is no sign-in page, no consent screen and no refresh token.
- One calendar only, set by `GOOGLE_CALENDAR_ID`. No method takes a calendar, and nothing lists calendars.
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
(`@davidwoods/skylight-mcp`, pinned at exactly 1.29.0) instead of Google. Skylight has no official API and its terms
restrict automated access, so this is an accepted risk, not a supported feature. The Google path stays in the code as the
fallback: set the variable back to `google` (or remove it) and redeploy.

- Unset or `google` means Google. `skylight` means Skylight. Any other value refuses every write (`not_configured`) and
  writes to neither.
- **Which calendar an event goes to is chosen on the add form (David, 2026-11-23).** The wall's Add and the phone's
  `/app/add` offer every calendar the library marks writable (today Google calendars the account can edit), plus
  "No calendar" (Skylight's own calendar, not synced to Google; it stays in Skylight only). The list is read fresh from
  Skylight each time a form opens, so a calendar added in Skylight appears by itself and read-only feeds never do.
  Each calendar is named as Skylight names it (the Worker passes `labels: "as-is"` to the library, 1.29.0; David,
  2026-11-24), so a personal Google calendar shows as its owner's address on the wall, the phone page and the setup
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
- **A create may repeat (2026-11-28, library 1.29.0):** `"repeat": { "every": "day"|"week"|"month"|"year", "interval": 1-99,
  "monthlyOn"?: "date"|"weekday" (monthly only), "until"?: "YYYY-MM-DD" }`. Weekly repeats on the start's weekday only;
  there are no weekdays and never a count. The Worker checks the shape only (anything else is `400 invalid_repeat`, and a
  malformed repeat is never dropped into a one-off); the library checks the rule and works out every date. The Pi also
  holds the wall's end rules: daily and weekly need an end at most a year after the first day, monthly may have none,
  yearly has none. The preview adds `repeat: { first (up to five dates), last (a date, or null for no end), skipped
  (months "YYYY-MM" or years "YYYY" with no such day) }`, dates only, never the library's words; a one-off's is `null`.
  On the Google backend any repeat is refused (`400 repeat_unsupported`) and nothing is written.
- A repeating event needs a `scope` the person chose: `one` or `all` for an edit, `one`, `future` or `all` for a delete.
  Without one the answer is `409 scope_required`; a scope on a one-off is `409 scope_not_allowed`. On a series only the
  title, people and time of day can change. An edit made from an old screen is `409 stale`; a gone event is `404 not_found`.
- Edits and deletes share the create's queue and its 20-in-ten-minutes limit. `not_confirmed` and `outcome_unknown` mean
  "read the calendar before trying again", as for a create.
- The display's service token may create, edit and delete on this backend (David's yes, 2026-11-17, no PIN). On the
  Google backend it stays create-only. The wall's day sheet is how it does so (see "The panel"). The audit line gains the backend:
  `{"mantel":"calendar-write","action":...,"backend":"skylight","outcome":...,"user":...}`.
- `/app/add` shows a person picker (names from Skylight, escaped) and the wall display's add sheet shows the same. On the
  Google backend people are not saved; the display's preview says so.
- Checked against a fake Skylight in workerd, mutation-checked. Creates have been checked against real Skylight once
  (2026-11-17). Edit and delete have not: the fake's series behaviour (what `one` and `all` do to ids) is read from the
  library's code, not seen. The first real edit and delete are made by David, on a test event he chooses.

### Changing meals (`WRITE_BACKEND=skylight`)

Meals live only in Skylight, so meal writes need `WRITE_BACKEND=skylight`; unset, `google` or anything else refuses every
meal write (`503 not_configured`) and sends nothing. A person may add, edit and delete meals; so may the display's
service token (David, 2026-11-19 and 2026-11-20). Writes go through the library's meal writes (`meals.previewCreate`,
`create`, `previewUpdate`, `update`, `previewDelete`, `delete`; since 1.27.0; repeat rules since 1.28.0; calendar names as Skylight has them since 1.29.0, pinned at 1.29.0).

- `GET /app/meals?from=YYYY-MM-DD&to=YYYY-MM-DD` (at most 14 days; `to` defaults to `from`): each meal on each day with
  `id`, `date`, `version`, `title`, `category`, `recurring`, `detached`, `description`, `note` and `profiles` (names).
  No profile, category or recipe ids. A screen holds `id`, `date` and `version` only while its sheet is open.
- `POST /app/meals/preview` and `POST /app/meals/commit`: JSON, at most 4 KB, `Origin` equal to the Worker's own. An edit
  is `{ "action": "update", "ref": { id, date, version }, "scope"?, "changes": { title?, category?, people? } }`, with
  the category and people by name (`unknown_meal_category`, `ambiguous_category`, `unknown_person` otherwise; ids are
  never accepted). Anything else in `changes` (instructions, note, a new day) is refused. A delete is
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
  The wall's form sends only rules with an end date after the first day and at most a year after it; the Pi refuses
  anything else (`invalid_repeat`) and no longer accepts `"weekly"`.
- A repeating meal needs a `scope` the person chose: `one`, `future` or `all` (`409 scope_required` without one). A
  one-off, or a day already edited on its own (`detached`), takes none (`409 scope_not_allowed`). Ids change: `one` makes
  that day its own meal under a new id; `future` gives the later days a new id; `all` keeps it.
- The commit re-checks, writes and reads back. `stale` means the meal changed since it was read; `not_confirmed` and
  `outcome_unknown` mean "read the meals before trying again". Meal commits share the event writes' queue and their
  20-in-ten-minutes limit; a refused edit does not count.
- Each commit logs one line: `{"mantel":"meal-write","action":...,"outcome":...,"user":...}`. Never a title, a name or a date.
- Checked against a fake Skylight in workerd (its series behaviour follows the library's code, not an observation) and
  mutation-checked. Run against real Skylight: one one-off add (with one person) and one one-off delete, from the wall
  (2026-11-20). Not yet: an edit, a change of people on an edit, any repeating meal.

### Changing the calendar

Under the default backend only the Mantel Google calendar can be changed (see the Skylight section above for the other). A person signed in through Access can add, edit and delete. A service
token can read but gets `403 person_required` on every write, with one exception: the token whose Client ID is set as
`DISPLAY_CLIENT_ID` (the wall display) may **add** an event, through the same preview then commit, rate limit and audit
line, recorded as `display`. On this backend it still gets `403` on edit and delete (on Skylight it may edit and delete). Unset, malformed or not matching, no token can
write. A create may give wall-clock fields (`date`, `startTime`, `endTime`, `allDay`) instead of `start` and `end`; the
Worker converts them in the household timezone. Every POST needs an `Origin` equal to the Worker's own.

- `GET /app/events?from=YYYY-MM-DD&to=YYYY-MM-DD`: the Mantel calendar's events with `googleEventId`, `version` and
  `editable` (false for recurring events). `from` defaults to today, `to` to 13 days later, at most 31 days.
- `POST /app/events/preview` and `POST /app/events/commit`: JSON (`Content-Type: application/json`, at most 4 KB), with
  `action` `create`, `update` or `delete`. Create: `title`, `start`, `end`, optional `allDay`, `location`. Update: the
  same plus `eventId` and `version`. Delete: `eventId` and `version`. Answers `{ ok, data }` or `{ ok: false, error: { code } }`
  with 400 (bad input), 403, 404, 409 (`stale`, `duplicate`, `recurring_not_supported`), 429 (`rate_limited`) or 503.
- `/app/add`: a page with no script to add one event. Fill the form, Preview (changes nothing), then Add it. "Change it"
  goes back to the form. Times are wall-clock times in `SKYLIGHT_TIMEZONE`. Edit and delete have no page yet; they come
  with the display screens.
- `/app/add/find` and `POST /app/places`: address search for Where (below).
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
| `SKYLIGHT_FRAME_ID` | Household id, digits only |
| `SKYLIGHT_TIMEZONE` | IANA zone, for example `America/Los_Angeles` |
| `ACCESS_TEAM_DOMAIN` | Your Access team host, for example `your-team.cloudflareaccess.com` |
| `ACCESS_AUD` | The Access application's audience tag |
| `GOOGLE_CALENDAR_ID` | The Mantel calendar's id, placeholder `your_calendar_id` |
| `WRITE_BACKEND` | `google` (default) or `skylight`; anything else refuses every write |
| `SKYLIGHT_WRITE_CALENDAR` | Retired. Read once, only to carry an old install's choice over as the default calendar (see above); remove it afterwards. New installs leave it unset and pick the default on the setup page. Placeholder `your_skylight_calendar_id` |

### Home (Settings, Display)

One town, picked on the wall, that everything needing a location follows: the weather, the weather alerts and the
lean of address search. Settings, Display, **Town** opens a sheet: type the town, **Search** (Open-Meteo's free
geocoding, no key, asked by the Pi), pick it from up to 5, then **Save**. Nothing changes before Save; the weather
is read again for the new town at once. Until a town is picked the Pi's `WEATHER_LAT` and `WEATHER_LON` stand in.

- Kept as `home: { name, lat, lon }` in the settings file, coordinates to 2 decimals (about 1 km): a town, never
  a house. `null` means the Pi's own point.
- Weather readings belong to a point: after a move nothing old shows, and a read still out for the old town is
  dropped.
- Each address search from the wall sends the town's point; the Worker leans results within 15 km of it, puts the nearest first, and keeps
  it, so searches from the phone page lean the same way. Only the display's token can set it; `PLACES_BIAS` is the
  fallback when the wall has never sent one.

### Address search for Where (optional)

"Find address" on the phone page and on the wall's add sheet lists up to 5 addresses for what was typed in
Where; picking one fills Where. Nothing is written until Preview and Add it, as before. The Worker asks Google Places
Autocomplete (New), and only that API: no Place Details, so the free monthly allowance is the only cost line.

- `PLACES_API_KEY`: a Wrangler secret, never a line in a file: `npx wrangler secret put PLACES_API_KEY -c wrangler.local.jsonc`
  (paste the key at the prompt). Restrict the key in Google Cloud to Places API (New). Without it, search says it
  isn't set up: the phone page shows no Find button and the wall hides Find after the first try.
- `PLACES_DAILY_LIMIT` (optional, default 250): searches per day, counted in the Durable Object by the household's
  date. At the cap a search is refused before Google is asked. Set Google's own quota as a backstop: in the
  Cloud console, Places API (New), Quotas, "AutocompletePlacesRequest per day" a little above this (300) and
  "per minute" to about 30; the other Places methods can go to 0, since Mantel calls only Autocomplete.
- `PLACES_BIAS` (optional): `lat,lon` the search leans toward (15 km, nearest first; a bias, not a fence) until the wall has sent
  its Home. It is a home location: put it only in `wrangler.local.jsonc`, rounded to two decimals, never in the repo.
- **Type-ahead on the wall** (not the phone page): while Where is typed, a list of at most 3 drops down under it.
  Up to 2 are the family's own places, matched at once on the Pi with no network; the rest are Google's, asked
  600 ms after the last key once 3 letters are typed, one request per pause. Google's answers are never cached
  (their terms); only the answer for what is typed now is shown. A pick fills Where; a tap elsewhere closes it.
  The own places are every event location the wall has read (text only, the days it was used on, at most
  300), kept in `places.json` beside the settings file (mode 600), served by the Pi's `GET /api/places/mine`.
- `POST /app/places`: JSON `{ "input": "..." }`, 3 to 100 characters, from a person or the display. Answers
  `{ status: "ok", suggestions: [...] }` or `{ status }` with 400 (`invalid_query`), 429 (`over_limit`) or 503
  (`not_configured`, `unavailable`). What was typed goes in POST bodies only and is never logged; the key goes to
  Google in a header and is never returned.

`GOOGLE_SERVICE_ACCOUNT_KEY` is a Wrangler secret (command above), never a line in a file. With the calendar id, the key
or the timezone missing or malformed, the Worker cannot reach `GoogleSession` at all and the week is Skylight only.

## Licence

MIT, see `LICENSE`. The bundled font, Atkinson Hyperlegible, is under the SIL Open Font License 1.1 (`public/fonts/OFL.txt`).
