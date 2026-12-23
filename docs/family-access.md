# Who can use Mantel

Mantel's web pages (`/app/*`) sit behind Cloudflare Access. Who gets in is one list: the
Zero Trust email list **Family**. The Access policy **Family** (Allow, Include: Email list
Family) is attached to the `mantel-worker` Access application. To let someone in or out,
change the list. The policy and the app never need to change.

People sign in with a one-time PIN emailed to their address, then can save a passkey
(Face ID) so later sign-ins are one tap. The Cloudflare login also works for anyone on the
list who has a Cloudflare account. The Pi will use a separate service token (not set up yet).

## Add or remove someone from the Mac

`scripts/family.mjs` does it with a preview and a "y" to confirm, then reads the list back.
Removing someone also ends their current Access sessions, so a phone that is already
signed in loses access within about a minute.

**Then remove their devices in Notifications too** (Settings, Notifications, Remove beside each one). A notification goes
through Apple or Google, not through Access, so a phone that turned them on keeps getting event names, notes and votes
until it is removed there.

```
npm run family -- list
npm run family -- add someone@example.com
npm run family -- remove someone@example.com
```

Gmail ignores dots in addresses; Access does not. Add the exact spelling the person will
type at sign-in (add both if unsure).

### One-time setup

1. **Make an API token** (dash.cloudflare.com → your profile → API Tokens → Create Token →
   Custom token):
   - Account → the row named **Zero Trust**: tick **Read** and **Edit** (not Report). Needed to
     edit the list; this is broad: it can also change other Zero Trust settings, which is why the
     token never leaves the Mac. Cloudflare's token form has no narrower row that edits a list.
   - Account → the row named **Access: Organizations, Identity Providers, and Groups**: tick
     **Revoke** only (to end a removed person's sessions).
   - Use "Start from scratch → Account policy", and choose your one account, not "All accounts".
   - Account resources: only your account
   - **TTL**: set an end date (for example a year out). Optionally restrict it to your home IP.
2. **Put it in the Keychain** (it prompts for the token, so it never lands in shell history):
   ```
   security add-generic-password -s mantel-family-admin -a cloudflare -w
   ```
3. **Fill in the config**:
   ```
   cp scripts/family.example.json scripts/family.local.json
   ```
   Set `accountId` (32 hex characters; `npx wrangler whoami` shows it). Then run
   `npm run family -- find-list` and add the Family list's id to the file as `"listId"`.
   `scripts/family.local.json` is gitignored; never commit it.

To retire the token: delete it in the dashboard, then
`security delete-generic-password -s mantel-family-admin`.

## What the script will and will not do

- Talks only to `api.cloudflare.com`, never follows redirects, never prints the token.
- Edits only the list named by `listId`, and only if Cloudflare says it is an email list.
- Never touches Access policies, applications or other lists.
- Refuses to remove the last person on the list.

Checked against a fake Cloudflare only (`tests/family.test.ts`). Request shapes were taken
from Cloudflare's own SDK (`cloudflare` 7.3.0 on npm), not from a real call. The first real
run is the real test.
