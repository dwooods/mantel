/**
 * The phone site on the Home Screen (David, 2026-12-22: "lets do 1", a Home Screen web app instead of the App Store).
 * With these tags and the manifest, Add to Home Screen gives an icon named Mantel that opens full screen on Home.
 *
 * Every address on the site sits behind Cloudflare Access, which shapes two choices:
 * - The manifest link says `crossorigin="use-credentials"`. Browsers fetch a manifest without cookies unless told to,
 *   even from the same origin, and Access would answer with its sign-in page instead.
 * - The icons are data: addresses inside the page and the manifest, not files. iPhones fetch a Home Screen icon outside
 *   the page, with no Access cookie, so a file would come back as the sign-in page and the icon would be a plain letter.
 *   The other way out is an Access bypass for the icon's path; this needs no hole in Access. Safari reads data: icons
 *   from iOS 26; an older iPhone shows a letter, and everything else works.
 *
 * `scope` is the whole host, not /app/: after a sign-in Access comes back through /cdn-cgi/access/authorized, and an
 * address outside the scope opens in a browser sheet over the app.
 *
 * The one service worker (push-script.ts) shows notifications, and Mantel's own page when the phone has no connection.
 * No family page is kept on the phone, so there is never a stale calendar.
 */
import { DARK, LIGHT } from "./design-tokens";
import { ICON_180, ICON_192, ICON_512 } from "./app-icon";

export const MANIFEST_PATH = "/app/manifest.webmanifest";
const png = (base64: string): string => `data:image/png;base64,${base64}`;

/** For every page's <head>. iPhones take the icon from here and ignore the manifest's. */
export const WEB_APP_TAGS =
  `<link rel="manifest" href="${MANIFEST_PATH}" crossorigin="use-credentials">` +
  `<link rel="apple-touch-icon" sizes="180x180" href="${png(ICON_180)}">` +
  `<meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes">` +
  `<meta name="apple-mobile-web-app-title" content="Mantel"><meta name="theme-color" content="${LIGHT.paper}" media="(prefers-color-scheme:light)"><meta name="theme-color" content="${DARK.paper}" media="(prefers-color-scheme:dark)">`;

const MANIFEST = JSON.stringify({
  id: "/app/",
  name: "Mantel",
  short_name: "Mantel",
  start_url: "/app/",
  scope: "/",
  display: "standalone",
  background_color: LIGHT.paper,
  theme_color: LIGHT.paper,
  icons: [
    { src: png(ICON_192), sizes: "192x192", type: "image/png", purpose: "any" },
    { src: png(ICON_512), sizes: "512x512", type: "image/png", purpose: "any" },
    { src: png(ICON_512), sizes: "512x512", type: "image/png", purpose: "maskable" },
  ],
});

export function handleManifest(request: Request): Response {
  if (request.method !== "GET") return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: "GET" } });
  return new Response(MANIFEST, { headers: { "Content-Type": "application/manifest+json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}
