/**
 * Pages that stand alone, for when the site itself can't be drawn: no connection (kept on the phone by the service
 * worker, push-script.ts) and no sign-in or a page that broke (index.ts). Everything is inside the page, because nothing else can be fetched:
 * no font, no script, no navigation. They hold no family data and say nothing about the household.
 */
import { TOKENS } from "./design-tokens";
import { escape } from "./html";

function plainPage(title: string, words: string, action: string, href: string): string {
  return (
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>${escape(title)} · Mantel</title><style>${TOKENS}` +
    `body{margin:0;min-height:100vh;min-height:100dvh;display:grid;place-items:center;background:var(--paper);color:var(--ink);font:var(--t-body)/1.45 -apple-system,system-ui,sans-serif}` +
    `main{max-width:24rem;padding:calc(2rem + env(safe-area-inset-top)) 1.5rem calc(2rem + env(safe-area-inset-bottom))}h1{font-size:var(--t-title);line-height:1.15;margin:0}p{margin:.6rem 0 1.4rem}` +
    `a{display:flex;align-items:center;justify-content:center;min-height:3.125rem;border-radius:var(--r-m);background:var(--fill);color:var(--on-fill);font-weight:700;text-decoration:none}a:focus-visible{outline:.1875rem solid var(--accent);outline-offset:.125rem}` +
    `</style></head><body><main><h1>${escape(title)}</h1><p>${escape(words)}</p><a href="${escape(href)}">${escape(action)}</a></main></body></html>`
  );
}

/** Kept on the phone. An empty address opens the page that was asked for again. */
export const OFFLINE_PAGE = plainPage("No connection", "Mantel needs the internet to show the calendar as it is now. If you were adding or changing something, check that it was saved once you are back online.", "Try Again", "");

export function signInPage(status: number): Response {
  const page =
    status === 401
      ? plainPage("Sign in to Mantel", "Your sign-in has ended. Sign in again to carry on.", "Sign In", "/app/")
      : plainPage("Mantel isn't available", "Its sign-in isn't set up right now, so nothing can be shown.", "Try Again", "/app/");
  return alone(page, status);
}

/** A page or a save that broke. A save may have gone through first, so it never says that nothing was saved. */
export function brokenPage(saving: boolean): Response {
  const words = saving ? "This may or may not have been saved. Look for it before you try again." : "Mantel couldn't draw that page. Try again in a minute.";
  return alone(plainPage("Something went wrong", words, "Open Mantel", "/app/"), 500);
}

function alone(page: string, status: number): Response {
  return new Response(page, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}
