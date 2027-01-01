# Demo mode: the wall and the phone site with a made-up family

For screen recordings and screenshots (the product page, a talk, a bug report) without any household data. Both demos
run the real pages: the wall is the real Pi server (`src/server.ts`) and the real wall page; the phone site is the real
Worker (`worker/index.ts`) running locally in workerd. Only what sits behind them is made up: four people (Avery,
Blake, Casey, Drew), a week of generic events, a dinner every day, weather, two thermostats and three lights, a sticky
note, and eight landscape pictures drawn at start (no photo of anyone, nothing downloaded).

Nothing here is deployed and nothing reaches a real account. The wall demo never reads the wall's config, never calls
Mantel's Worker, Skylight, Google, Nest, Tuya, Ring or a weather service, opens no app windows and switches no screen.
The phone demo builds the Worker with `wrangler deploy --dry-run` (a local build, never uploaded) and answers every
request the Worker makes with the test suite's fake Skylight (`tests/helpers/workerd.ts`); any other host is refused.
Its sign-in is a page of its own that signs a token with a key made when it starts. Both keep their files in a
temporary folder that is deleted on Ctrl-C.

## Start them

Each in its own terminal, inside the repo (after `npm ci`):

```sh
npm run demo:wall
```

Then open <http://127.0.0.1:8787/> in Chrome with the window at 1920x1080 (or use the device toolbar's "Responsive"
at 1920 x 1080). Use `127.0.0.1`, not `localhost`: the screen service only answers the page at that address.

```sh
npm run demo:phone
```

Then open <http://127.0.0.1:8789/> in Chrome with the device toolbar on a phone size (iPhone 14 Pro, 393 x 852, is
close to what the family uses). Pick a person to sign in. It takes about half a minute to start (it builds the Worker).

Both need ports 8787, 8788 (the wall's screen service, fixed) and 8789 free. Node 22.12 or later.

## Settings

| Variable | Default | What it does |
| --- | --- | --- |
| `DEMO_DATE` | today | The wall's date, `YYYY-MM-DD`. The holiday themes follow it: `2026-12-25` Christmas, `2027-07-04` the Fourth, `2026-10-31` Halloween, `2027-02-14` Valentine's. |
| `DEMO_TIME` | now | The wall's time of day at start, `HH:MM` (24-hour); the clock then runs on. `17:30` puts dinner still to come. |
| `DEMO_TEXT_SIZE` | `medium` | `small`, `medium` or `large`. Settings > Display on the wall changes it too. |
| `DEMO_HERE` | nobody | Who is here, for the house guide's line on Calendar: `babysitter`, `housesitter`, or both with a comma. |
| `DEMO_PORT` | `8787` | The wall's port. |
| `DEMO_PHONE_PORT` | `8789` | The phone site's port. |
| `DEMO_WALL_PORT` | `8787` | Where the phone demo sends events added on the phone. |

For example: `DEMO_DATE=2027-07-04 DEMO_TIME=17:30 npm run demo:wall`.

The phone site runs on the real clock (`DEMO_DATE` is the wall's only).

## The clips

1. **The week with dinner.** Calendar, Week. Every day ends with its dinner.
2. **The slideshow.** Photos, then tap a picture: the slideshow starts from it and swipes either way. Left alone for a
   minute the wall starts its own slideshow (the demo's idle time is 60 seconds).
3. **Adding an event on a phone.** On the phone site: Add Event, fill it in, Preview, Add. With the wall demo running,
   the event goes onto the wall's week too: it shows at the wall's next read (within a minute), or at once on a reload.
4. **A timer from a meal, and its alarm.** Meals, tap a dinner, Timer, 1 min, Start. The alarm comes up over
   everything a minute later with its beeps (Chrome may need one click on the page first before it plays sound).
5. **A text note dropping onto the wall.** With Calendar on this week, open <http://127.0.0.1:8787/demo/text> in another
   tab (or `curl http://127.0.0.1:8787/demo/text`). The wall reads texts every 15 seconds; the note sticks onto today's
   card with its drop. Each visit sends the next of four made-up texts.
6. **Week to Month and tapping a person.** Calendar, Month, then a person's chip: only their events stay.
7. **A thermostat tap.** House, then + or − on a thermostat: the set point moves and stays. Lights switch on a tap.
8. **Music playing behind the calendar.** Apps, Spotify (or Pandora), then Back in the bar along the top, then
   Calendar: Apps in the side rail says Playing. No music plays and no Spotify window opens in the demo (on the wall the
   app opens in its own window over the page); between the tap and Back the demo shows the wall with only the
   bar, so start the clip from Back, or cut that second.
9. **A holiday theme.** Start with `DEMO_DATE` on a holiday (above). December dates show the season's art in the rail
   anyway; the corner scenes and the border are the holiday's own.

10. **A poll voted on the wall.** Calendar: tap the poll note, Vote by a choice, then the last name (Drew). Everyone
    has voted, so the poll closes and names its winner.
11. **Daily word.** Apps, Daily word, a name, then guesses on the on-screen keys. Blake and Casey already have
    streaks from made-up earlier days.
12. **Trivia with phones.** Apps, Trivia, a category, New Game. Three made-up phones (Blake, Casey, Drew) join over a
    few seconds and answer each question within a few seconds; the question is revealed once all three have
    answered. The questions are ten written for the demo, not the real bank.
13. **The arcade game.** Apps, the arcade tile, a name, Play. Best scores for three people are already on its board.
15. **Countdowns.** Start with `DEMO_DATE=2026-12-23`: the chip beside today says "2 sleeps" to Christmas; tap it for
    the sheet with the advent doors, then Close. `DEMO_DATE=2026-12-24 DEMO_TIME=19:30` shows the last day's hours and
    minutes; `DEMO_DATE=2026-12-25 DEMO_TIME=08:00` shows the reveal, then the
    countdown screen, which stays until Close, then the day's dressed-up tile.
    The four made-up countdowns are dated from the demo's day, so Gran's birthday is always three days off and the
    lake trip (the one with milestones) is never the nearest. Left alone for a minute, the screensaver's corner card
    gives countdowns a turn every 10 minutes of the clock.
16. **A countdown added on a phone.** Phone site, Family, Countdowns: add one, then Change for a time and up to three
    milestones. The phone demo keeps its own list; the wall demo's four do not change.

Today in history shows on the screensaver as on the wall, with the bundled snapshot's lines for the day standing in
for the live pull (credited "Wikipedia, CC BY-SA 4.0").

`/demo` on the wall lists these links.

## Recording the clips

`scripts/demo-record.mjs` records the clips above in headless Chrome, with scripted taps and short pauses, as MP4
(H.264, no sound): the wall at 1920x1080, the phone at 390x844. A soft circle marks each tap (added to the recording
only). It starts its own wall and phone demos on spare ports, so nothing else needs to run.

```sh
npm run build && npm i --no-save puppeteer-core
node scripts/demo-record.mjs demo-clips
```

It needs Chrome (`CHROME=...`, default `/usr/bin/google-chrome`) and ffmpeg. A whole run takes about 15 minutes
(the timer clip waits its minute, then cuts it). `ONLY=4,7` records only those clips; `ONLY=stills` only the wall stills (including Apps with the games, the Polls code and the history card, which waits for the screensaver); `ONLY=phone` the phone stills (Calendar, Meals, and Photos, Family, and Manage with the Mantel tile green, amber and red, the last two faked through `/demo/wall`).
The holiday clips are December 25 and October 31. `ONLY=15` records the countdown clips (December 23 to 25, with the corner card still, which can take up to 5 minutes of waiting); `ONLY=16` the phone's. `ONLY=18` records the volume control, `ONLY=19` adding photos on a phone, `ONLY=20` the phone's five tabs, and `ONLY=settings` only the Settings stills. The phone clips leave Ask Mantel out; `DEMO_ASK=on` puts it back.

Every clip also gets a poster (`<name>-poster.jpg`). With `SITE=1` the files are also written to `demo-clips/site/` under the names and sizes the product page uses. After a wording change, this records everything on the page that shows Mantel's name:

```sh
SITE=1 ONLY=8,16,18,19,20,phone,settings node scripts/demo-record.mjs demo-clips
```

The phone site runs on the real clock, so record between late morning and mid-afternoon, or set `TZ` to a place where it is; late in the evening every event of the day has ended.

On the phone demo, <http://127.0.0.1:8789/demo/wall?state=warn> (or `bad`, or `ok` to go back) makes the wall's
health reports say what a struggling wall would say: two calls in sixty timed out, or most failed. Manage's Mantel tile then
shows amber "Having trouble" or red, judged by the Worker as it judges the Pi's reports.

## What is not the real thing

- Changing or deleting an event or a meal on the wall answers that it can't be changed there. Adding an event on the
  wall works (it goes onto the demo's week).
- Links in meals do not open, and the apps do not open windows (Plex, Prime Video, YouTube, Spotify, Pandora).
- Trivia's phones are the demo's own: the phone demo's Trivia page is not joined to the wall demo's game.
- The doorbell is not there (Settings has no Doorbell line), nor Wi-Fi settings or USB import.
- The phone's Lights and heat page has no thermostats or lights (home control is not set up in the phone demo).

## Checking it

`scripts/demo-wiring.mjs` starts both demos and drives every clip in Chrome at 1920x1080 (and the phone at 390x844),
with screenshots if given a folder:

```sh
npm run build && npm i --no-save puppeteer-core && node scripts/demo-wiring.mjs /tmp/demo-shots
```

`tests/demo-wall.test.ts` and `tests/demo-phone.test.ts` (in `npm test`) check that the demos show only the made-up
people, keep their taps, and never reach anything but their own fakes.
