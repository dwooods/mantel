import type { GoogleSession } from "./google";
import type { HomeSession } from "./home";
import type { SkylightSession } from "./session";
import type { TextsBox } from "./texts";
import type { FamilyRoom } from "./family-room";
import type { PushBox } from "./push-box";

/** Bindings and variables. Real values live in wrangler.local.jsonc (gitignored). */
export interface Env {
  SESSION: DurableObjectNamespace<SkylightSession>;
  /** Cloudflare's version metadata (optional `version_metadata` binding): which Worker build is live, shown on Set up. */
  CF_VERSION_METADATA?: { id: string; tag?: string; timestamp?: string };
  /** Household id, digits only; or "none" for a household with no Skylight (household.ts). */
  SKYLIGHT_FRAME_ID?: string;
  /** The family's names, "Name;Name", read only when SKYLIGHT_FRAME_ID is "none". Personal config; never in the repo. */
  HOUSEHOLD_PEOPLE?: string;
  /** IANA zone name. The household's timezone, used for Skylight and for Google. */
  SKYLIGHT_TIMEZONE?: string;
  /** Cloudflare Access team host, for example your-team.cloudflareaccess.com. */
  ACCESS_TEAM_DOMAIN?: string;
  /** The Access application's audience tag. */
  ACCESS_AUD?: string;
  /**
   * Client ID of the one Access service token that may add events: the wall display's.
   * Unset, or not shaped like a Client ID, means no service token can write.
   */
  DISPLAY_CLIENT_ID?: string;
  /**
   * Where event writes go: "skylight" or "google". Unset means "google" (the behaviour before
   * Skylight-first writes). Any other value refuses every write; nothing falls back silently.
   * With SKYLIGHT_FRAME_ID "none" it must be "google" or unset: "skylight" then contradicts it, so writes are refused.
   */
  WRITE_BACKEND?: string;
  /**
   * Retired (2026-11-23): the default calendar is chosen on the setup page and held in the session
   * object. This is read once, to carry an old install's choice over: if the object has no default
   * and this id is still a writable calendar, it becomes the default. Then remove it from your config.
   */
  SKYLIGHT_WRITE_CALENDAR?: string;
  /** The write trace's end time in UTC ("2026-11-25T03:00:00Z", at most 24 hours ahead): until then each event write call is logged for a live test (see trace-window.ts). Anything else: off. */
  LOG_WRITE_RESULTS?: string;
  GOOGLE?: DurableObjectNamespace<GoogleSession>;
  /** Home control (Nest and Smart Life). Its keys are typed on /app/setup/home and live only in this object. */
  HOME?: DurableObjectNamespace<HomeSession>;
  /** The one Google calendar Mantel reads and writes: the family's shared calendar. Personal config; never in the repo. */
  GOOGLE_CALENDAR_ID?: string;
  /**
   * More Google calendars to show while the Skylight fallback is on, or always with no Skylight: ids with commas between, each shared with the
   * service account. Read only, and read at no other time. Personal config; never in the repo.
   */
  GOOGLE_READ_CALENDARS?: string;
  /**
   * The Google service account key file's contents, as one string. A Wrangler secret
   * (npx wrangler secret put GOOGLE_SERVICE_ACCOUNT_KEY), never a var in a file.
   */
  GOOGLE_SERVICE_ACCOUNT_KEY?: string;
  /**
   * Google Places API key for address search (David, 2026-11-28). A Wrangler secret
   * (npx wrangler secret put PLACES_API_KEY), never a var in a file. Unset: no address search.
   */
  PLACES_API_KEY?: string;
  /**
   * The household's API Ninjas key, for the jokes and quotes on the wall's corner card (smiles.ts; David, 2026-12-14).
   * A Wrangler secret (npx wrangler secret put API_NINJAS_KEY), never a var in a file. Unset: no jokes or quotes.
   */
  API_NINJAS_KEY?: string;
  /**
   * The household's Claude API key, for Ask Mantel (ask.ts; David, 2026-12-23). A Wrangler secret
   * (npx wrangler secret put ANTHROPIC_API_KEY), never a var in a file. Unset: no page shows Ask Mantel.
   */
  ANTHROPIC_API_KEY?: string;
  /** Cloudflare's AI, for turning speech into text (speak.ts; David, 2026-12-28). Unbound: the kitchen has no Speak button. */
  AI?: { run(model: string, input: Record<string, unknown>): Promise<unknown> };
  /** Where address search leans, "lat,lon" (personal config: wrangler.local.jsonc only). Unset: no lean. */
  PLACES_BIAS?: string;
  /** Searches allowed per day, 0 to 5000. Unset or anything else: 250. */
  PLACES_DAILY_LIMIT?: string;
  /** Texts to the wall: the notes the wall shows. Holds names, words and times only; never a credential. */
  TEXTS?: DurableObjectNamespace<TextsBox>;
  /** The family room (family-room.ts): who is who on the phones, and polls. Names, family-typed words and times only. Unbound: polls show "not set up". */
  ROOM?: DurableObjectNamespace<FamilyRoom>;
  /** Phone notifications (push-box.ts): Mantel's push keys and the phones that turned them on. Unbound: the page says "not set up" and nothing is sent. */
  PUSH?: DurableObjectNamespace<PushBox>;
  /** The wall's mailbox on the household's domain (personal: wrangler.local.jsonc only). Unset: every email is dropped. */
  TEXTS_MAILBOX?: string;
  /** The Gmail address Google Voice forwards texts from (personal: wrangler.local.jsonc only). */
  TEXTS_FORWARDER?: string;
  /** Who may text the wall: "+15550100100=Name;..." (personal: wrangler.local.jsonc only). Unset or malformed: every email is dropped. */
  TEXTS_SENDERS?: string;
  /**
   * The Pi's photo upload page for the home page's Photos tile, e.g. "http://192.168.1.50:8789/" (personal:
   * wrangler.local.jsonc only). Plain http to a private address or a .local name; anything else, or unset, hides the tile.
   */
  PHOTOS_UPLOAD_URL?: string;
  /**
   * The R2 bucket for the off-site copy of phone uploads and USB imports (worker/photo-backup.ts). Bound in
   * wrangler.local.jsonc only (`r2_buckets`), because a deploy fails when a bound bucket does not exist yet.
   * Unbound: the backup routes answer 503 not_set_up.
   */
  PHOTO_BACKUP?: R2Bucket;
  /**
   * An optional R2 bucket of extra trivia questions kept outside this repo (worker/trivia-extra.ts has the layout).
   * Bound in wrangler.local.jsonc only. Unbound: trivia uses the built-in bank alone.
   */
  TRIVIA_EXTRA?: R2Bucket;
}
