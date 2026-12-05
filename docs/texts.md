# Texts to the wall: setup

Every value below is a placeholder. Real ones go only in your accounts and in `wrangler.local.jsonc`.

| Placeholder | What it is |
| --- | --- |
| `example.com` | Your domain on Cloudflare |
| `wall@example.com` | The wall's mailbox (`TEXTS_MAILBOX`) |
| `your.name@gmail.com` | The Gmail that owns the Google Voice number (`TEXTS_FORWARDER`) |
| `+15555550100` | A family member's phone number |

## 1. Google Voice

1. Create the number at voice.google.com with the Gmail account above.
2. Settings, Messages: turn on **Forward messages to email**. If your account does not show this switch, stop:
   this route does not work without it.
3. Text the number once from your phone and check that the email arrives in Gmail.

## 2. The Worker's settings

In `wrangler.local.jsonc`, inside `"vars"`:

```
"TEXTS_MAILBOX": "wall@example.com",
"TEXTS_FORWARDER": "your.name@gmail.com",
"TEXTS_SENDERS": "+15555550100=Mom;+15555550101=Alex"
```

Then deploy the Worker (`npx wrangler deploy -c wrangler.local.jsonc`). The deploy adds the `TextsBox` Durable
Object (migration `v4`).

`TEXTS_SENDERS` is only the starting list. After that, change who can text the wall on a phone at
`/app/texts/people` (signed in): add, rename or remove someone and the next text follows the new list, with no
deploy. The first save there replaces `TEXTS_SENDERS`, which is then ignored. Each person is picked from Skylight's
people, not typed, so their notes take that person's colour.

## 3. Cloudflare Email Routing

In the Cloudflare dashboard, for `example.com`: Email, Email Routing.

1. Turn it on and let it add its MX and SPF records.
2. **First, to catch Gmail's confirmation code:** add a custom address `wall` with the action "Send to an email",
   destination `your.name@gmail.com` (Cloudflare asks you to verify that address once).

## 4. The Gmail filter

1. Gmail, Settings, Forwarding and POP/IMAP, **Add a forwarding address**: `wall@example.com`. Gmail sends a
   code to that address; step 3.2 delivers it back to your Gmail. Enter the code.
2. Keep "Forward a copy" **off** at the top of that page; only the filter forwards.
3. Create a filter: From `txt.voice.google.com`. Action: **Forward it to** `wall@example.com`.

## 5. Point the address at the Worker

Back in Email Routing, edit the `wall` address: action **Send to a Worker**, Worker `mantel-worker`. From now on
Gmail's forwards go to the Worker, not back to Gmail.

## 6. Check

Text the number from a listed phone. Within a minute or two, `wrangler tail -c wrangler.local.jsonc` shows one
line `{"texts":"kept",...}` and the wall shows the card. Any other outcome code names the check that dropped it:

| Code | Meaning |
| --- | --- |
| `not_configured` | One of the three settings is missing or malformed |
| `wrong_mailbox` | Sent to another address on the domain |
| `not_forwarder` | Did not come through the forwarding Gmail |
| `not_voice` | Not a Google Voice text email |
| `auth_failed` | An Authentication-Results header shows DMARC failing |
| `not_listed` | The texter's number is not on the list (`/app/texts/people`, or `TEXTS_SENDERS` before the first save there) |
| `no_words` | Nothing left once Google's footer is removed (a picture, for example) |
| `too_large` | Over 256 KB |
| `day_cap` | More than 40 texts in a day |

Group texts and pictures are not supported.
