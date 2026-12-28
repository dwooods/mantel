# Deploying the Worker

Placeholders only in this file. Real values go in `wrangler.local.jsonc` (gitignored) and nowhere else.

## Order, and why

1. Deploy first, with Access unset. The Worker then refuses every `/app/*` request (`503 access_not_configured`) and
   answers 404 elsewhere. Nothing is readable while Access is off.
2. Set the Google key secret. Cloudflare documents `wrangler secret put` for an existing Worker, so it goes after the
   first deploy, not before. (Not tried here: whether it would also work on a Worker that does not exist yet.)
3. Turn Cloudflare Access on, copy two values into the config, deploy again.
4. Only then open `/app/week`.

Do not add `secrets.required` to the config. Wrangler would then refuse the first deploy, because the secret cannot
exist yet.

## Steps

All commands run in your clone of the repo, on a machine with Node 22.12 or newer.

### 1. Install and sign in to Cloudflare

```sh
npm ci
npx wrangler login
```

`wrangler login` opens a browser and stores a Cloudflare credential on your machine. It is a credential step: you do it.

### 2. Make your config

```sh
npm run setup
```

It asks whether you have Skylight and writes `wrangler.local.jsonc` from `wrangler.example.jsonc`. Check or edit it:

| Variable | Value now |
|---|---|
| `SKYLIGHT_TIMEZONE` | Your IANA zone, for example `America/Los_Angeles` |
| `GOOGLE_CALENDAR_ID` | The Calendar ID of the Mantel calendar (Google Calendar, calendar settings, "Integrate calendar") |
| `GOOGLE_READ_CALENDARS` | Optional. Other family calendars to show if Mantel ever has to run without Skylight (see the runbook), as Calendar IDs separated by commas |
| `SKYLIGHT_FRAME_ID` | `none` if you have no Skylight ([setup.md, step 5](setup.md#without-skylight-google-calendar)). Otherwise leave the placeholder until you are ready to sign in to Skylight (see Skylight sign-in below). With the placeholder, `sources.skylight` shows `not_configured` and the week is built from Google alone. (Builds before this fix answered `{"error":"not_configured"}` with a placeholder here. Redeploy if you see that.) |
| `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD` | Leave the placeholders until step 5 |

`wrangler.local.jsonc` is matched by `.gitignore` (`*.local.*`). Check before any commit: `git status` must not list it.

### 3. First deploy

```sh
npx wrangler deploy -c wrangler.local.jsonc
```

This creates the Worker, runs the Durable Object migrations, and prints the Worker's URL. That URL is personal
config: keep it out of the repo, docs, commit messages and chat.

Check it refuses (replace the URL):

```sh
curl -i https://your-worker-url.example/app/week      # expect 503 {"error":"access_not_configured"}
# If your config still had the older placeholder `your-team.cloudflareaccess.com`, you get
# 401 {"error":"access_required"} instead. Both refuse; the 401 is only because that placeholder looked valid.
curl -i https://your-worker-url.example/              # expect 404
```

### 4. Set the Google key

The key file is the JSON you downloaded from Google Cloud. Never open it in a chat or commit it.

```sh
npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_KEY -c wrangler.local.jsonc < path/to/your-key-file.json
```

Then delete or move the downloaded file somewhere that is not a synced or shared folder.

### 5. Turn Access on

Dashboard path per Cloudflare's docs (the labels move, so go by the docs if they differ):

1. Workers & Pages, select the Worker, Settings, Domains & Routes. For the `workers.dev` route, choose
   **Enable Cloudflare Access**, then **Manage Cloudflare Access** to set who may sign in. Allow only the people who
   should use the app (specific email addresses).
2. Zero Trust, Access controls, Applications, **Edit** the application this created, Additional settings, copy the
   **Application Audience (AUD) Tag**. That is `ACCESS_AUD`. It does not change unless the application is deleted
   and recreated.
3. Your Zero Trust team name gives the team host `your-team.cloudflareaccess.com` (the template's placeholder is `your_team…` with an underscore on purpose, so it is never accepted). That is `ACCESS_TEAM_DOMAIN`:
   the host only, no `https://`.
4. Put both in `wrangler.local.jsonc` and deploy again:

```sh
npx wrangler deploy -c wrangler.local.jsonc
```

The Worker checks the Access token itself as well. A wrong value in either setting means every request is refused,
never that data is exposed.

### 6. The Pi's service token (later, not needed for the first test)

1. Zero Trust, Access controls, Service credentials, Service Tokens, Create. The secret is shown once. It goes on the
   Pi, never in the repo.
2. Add a policy to the **existing** Access application with action **Service Auth** and the token as the Include
   rule. Do not create a second application for the same Worker: Cloudflare warns that this can conflict.
3. The Pi sends `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers. Access then passes the Worker a signed
   token like any other request.
4. Cloudflare recommends turning on "Strict service token authentication" (Access settings), so a bad token gets
   401/403 rather than a login redirect.

### 7. Your own address for the phone app (optional)

The `workers.dev` address is hard to remember. A subdomain of a domain whose DNS is on Cloudflare can serve the same
Worker, for example `mantel.example.com`. No code or config change is needed: the Worker checks the Access token's
issuer and application ID, not the hostname, and its same-origin checks compare against whichever address the request
came in on. Do the steps in this order so the new address is never up without Access in front of it:

1. Zero Trust, Access controls, Applications, **Edit** the existing application, Destinations, **Add public
   hostname**: the subdomain and domain, path blank. Save. Do not make a new application: it would get a new AUD tag
   and the Worker would refuse every request on that address.
2. Workers & Pages, the Worker, **Domains**, Add, Custom domain: pick the domain and type the subdomain. Cloudflare
   makes the DNS record and the certificate (a few minutes).
3. Check it: in a private window the new address shows the Access sign-in first; signed in, `/app/calendar` loads and a
   small change (add and delete a countdown) goes through. The bare address and `/app` open Calendar too.

What changes: each phone signs in once on the new address (Access sessions are per hostname). The `workers.dev`
address keeps working. The wall's QR codes (Trivia, Polls, Countdowns) follow the Pi's `MANTEL_WORKER_URL`, so they
keep the old address until that line in `/etc/mantel-access.env` changes and the screensaver service restarts. If Nest
is ever reconnected from the new address, Google's web client also needs that address's redirect URI
(`https://<your-host>/app/setup/home/nest/done`).

## First real test of Google (read only)

This first test reads. It proves the key, the share and the token exchange. (Done: Google reads work.)

1. Signed out of Access, in a private browser window or with curl, request the week. Expect Access's login page or a
   redirect, never JSON: `curl -i https://your-worker-url.example/app/week`.
2. Signed in through the browser, open `https://your-worker-url.example/app/week`. Read `sources.google`:

| `sources.google` | Meaning |
|---|---|
| `ok` | The key signed, Google issued a token, the calendar was readable |
| `signed_out` | The key is unusable or Google rejected it. Check the key was pasted whole, the Calendar API is enabled, and the calendar is shared with the service account's address |
| `unavailable` | Google could not be reached or answered something unexpected |
| `not_configured` | `GOOGLE_CALENDAR_ID`, the key or `SKYLIGHT_TIMEZONE` is missing or malformed |

With the placeholder frame id, expect `"sources": {"skylight": "not_configured", "google": ...}`. If Google cannot be read and Skylight is not set up, the route answers `signed_out` (503) or `google_unavailable` (502) with no data.

3. In Google Calendar, add one all-day and one timed event by hand on the Mantel calendar, then reload
   `/app/week?from=YYYY-MM-DD`. Both should appear with `"editable": true`. This is the first check of real event
   shapes, which the tests only fake.
4. Skylight is separate: link the Mantel calendar in Skylight (your call, it changes what the family sees), then see
   whether those two events show on the Skylight app. If they do not, suspect the Skylight link before this code.

## First real write

Agree the exact event first (title, date, time). Use a title nobody would mistake for a real plan, on a day with
nothing else, for example `Mantel test` next Tuesday 10:00 to 10:15.

1. In one terminal, watch the audit line: `npx wrangler tail -c wrangler.local.jsonc --format pretty`.
2. Open `https://<your-worker-host>/app/add`, fill the form, press Preview. Check the preview shows exactly what you
   agreed, then press Add it. Expect **Added.** and one `calendar-write` line with `"outcome":"ok"`.
3. Check Google Calendar (the Mantel calendar) shows it, then the Skylight app within a few minutes.
4. Press Preview and Add it again with the same values: expect "That event is already on the calendar."
5. Remove it: open `/app/events?from=<that day>&to=<that day>` and note its `googleEventId` and `version`. Deleting has
   no page yet; delete it in Google Calendar by hand, then check Skylight drops it.

If step 2 says "Google refused the change", the calendar is shared below "Make changes and see all event details".

## What this has and has not been checked against

- Checked: reading Google alone when the Skylight frame id is a placeholder (workerd, fake Google, mutation-checked).
- Checked: `wrangler.example.jsonc` equals `wrangler.jsonc` apart from `vars` (a test, mutation-checked); the Worker
  builds with `wrangler deploy --dry-run`; Access and Google behaviour against fakes in workerd.
- Checked against Cloudflare's published docs only, not run: the Access dashboard steps, service token headers, the
  `secrets` property, `wrangler secret put` needing an existing Worker.
- Checked for real: deploy, Access (login redirect), Google reads, the Skylight sign-in.
- Checked in a real browser (Chromium) against workerd with fakes: the `/app/add` form, preview, add, and the refused
  repeat, with browser-sent `Origin` headers.
- Not checked: any real write to Google, real service token claims (Mantel treats a token with `common_name` as a
  service token and lets it read only), Durable Object behaviour under eviction, anything on a Pi.

## Writing to Skylight instead of Google (optional)

Only after the Skylight sign-in below works and `sources.skylight` is `ok`. This is a separate, reversible switch.

1. In `wrangler.local.jsonc` set `"WRITE_BACKEND"` to `"skylight"`. Redeploy: `npx wrangler deploy -c wrangler.local.jsonc`.
   (An older install may still have `"SKYLIGHT_WRITE_CALENDAR"`: it is carried over once as the default calendar, then remove it.)
2. Open `/app/setup?tab=calendars`. Under "New events go to", the choices list every calendar Mantel can add to plus "No calendar"
   (Skylight's own, not synced to Google). Tap the default: the tap saves it. With none saved, the add forms open with
   nothing chosen until a calendar is picked for each event.
3. Open `/app/add`, pick a calendar and a person, add a test event you choose, and look at it on the Skylight and the wall display.
   The first real write is yours to make; Claude does not make it.
4. To go back: set `"WRITE_BACKEND"` to `"google"` and redeploy. Events already written to Skylight stay there.

If a commit says `not_confirmed` or `outcome_unknown`, look at the calendar before adding it again: the write may have
happened. Edit and delete are not available on this backend yet.

## Skylight sign-in

Do this only after the Google test passes and you have your own Skylight account sign-in in hand.

1. Put the real `SKYLIGHT_FRAME_ID` in `wrangler.local.jsonc` and redeploy: `npx wrangler deploy -c wrangler.local.jsonc`.
2. Open `https://<your-worker-host>/app/setup/skylight` in a browser (Access will ask you to sign in). It should say **Signed out**.
3. Press **Start sign-in**, then **Open Skylight and sign in**. Sign in at Skylight.
4. Skylight ends on an address starting `https://ourskylight.com/welcome?code=...`. Copy the whole address and paste it into the field on the setup page (it is a password field). Press **Finish sign-in**. The address works once and expires in 10 minutes.
5. The page should say **Signed in**. Open `/app/week`: `sources.skylight` should now be `ok`.

Notes:
- Do not paste that address anywhere else (chat, a file, a terminal).
- Your Mac server and Duet keep their own sign-ins. A second sign-in was observed not to end the others, but that was one account over two days: if one of them signs out, sign it in again.
- If the page says Skylight did not accept it, start again; each attempt needs a fresh sign-in.
- Checked: the flow against a fake Skylight in workerd (mutation-checked). Not checked: a real Skylight sign-in.
- Checked in a real browser (Chromium against a local workerd, not committed): both forms submit and the sign-in completes against the fake. An earlier build refused every real submission ("Request refused") because its no-referrer policy made the browser send `Origin: null`.
