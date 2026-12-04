/**
 * The look of the Worker's own pages, `/app/add` and the setup page (rubric tracker row 22, ux-standards section 12): the wall's font, colours, corner shape
 * and words, so the phone page reads as the same product. No script runs here (the CSP allows none), so the
 * choices are real radios and checkboxes drawn as the wall's chips and joined Off / On control, chosen
 * by `:has(:checked)`; a browser without `:has()` still shows the native control inside each chip.
 * Date and time use the phone's own pickers, styled (David, 2026-12-01: the page cannot run script, and a
 * phone's own wheels are the quickest there; ux-standards section 5 names this exception).
 * The date and time rules exist for iOS: WebKit gives those inputs an intrinsic minimum width that ignores
 * width:100%, and flex children cannot shrink below their content by default, so without min-width:0 on
 * both the fields run off the right edge of a phone (seen 2026-11-12).
 */
export const PAGE_STYLE =
  `@font-face{font-family:"Mantel";font-weight:400;font-display:swap;src:url("/app/font/400.woff2") format("woff2")}` +
  `@font-face{font-family:"Mantel";font-weight:700;font-display:swap;src:url("/app/font/700.woff2") format("woff2")}` +
  `:root{--ink:#23262d;--soft:#5b6270;--line:#dfe3ea;--paper:#eceef2;--card:#fff;--accent:#2f5d8a;--bad:#9b1c1c}` +
  `*{box-sizing:border-box}` +
  `body{margin:0;background:var(--paper);color:var(--ink);font:18px/1.4 "Mantel",-apple-system,system-ui,sans-serif}` +
  `main{max-width:34rem;margin:0 auto;padding:1.2rem 1rem 7rem}` +
  `h1{font-size:1.5rem;margin:.2rem 0 .4rem}h2{font-size:1.25rem;margin:.2rem 0 .6rem}p{margin:.4rem 0}` +
  `.note{color:var(--soft);font-size:.9rem}` +
  `.card{background:var(--card);border:1px solid var(--line);border-radius:.8em;padding:.4rem 1rem 1rem;margin:.8rem 0}` +
  `.field{display:block;margin:.8rem 0 0}.field-label{display:block;color:var(--soft);font-size:.85rem;font-weight:700;margin:0 0 .3rem}` +
  `fieldset{border:0;padding:0;margin:.8rem 0 0;min-width:0}legend{padding:0}` +
  `input[type=text],input[type=password],input[type=date],input[type=time]{display:block;width:100%;min-width:0;min-height:3rem;padding:.55rem .8rem;font:inherit;color:inherit;background:var(--card);border:1px solid var(--line);border-radius:.7em}` +
  `input[type=date],input[type=time]{-webkit-appearance:none;appearance:none}input::-webkit-date-and-time-value{text-align:left;min-height:1.5em}` +
  `input:focus-visible,.chip:has(input:focus-visible),.seg-btn:has(input:focus-visible),.btn:focus-visible{outline:.15rem solid var(--accent);outline-offset:.1rem}` +
  `.row{display:flex;gap:.75rem}.row>*{flex:1;min-width:0}` +
  // Chips: pick from the family's lists (people, calendars). Seg: one of a few fixed words (All day Off / On).
  `.chips{display:flex;flex-wrap:wrap;gap:.5rem}` +
  `.chip{display:inline-flex;align-items:center;min-height:2.75rem;padding:0 1rem;border:1px solid var(--line);border-radius:1.4rem;background:var(--card);color:var(--ink);font-weight:700}` +
  `.seg{display:inline-flex;border:1px solid var(--line);border-radius:.7em;overflow:hidden;background:var(--card)}` +
  `.seg-btn{display:inline-flex;align-items:center;justify-content:center;min-height:2.75rem;min-width:4.2rem;padding:0 1rem;font-weight:700;color:var(--ink)}.seg-btn+.seg-btn{border-left:1px solid var(--line)}` +
  `.chip input,.seg-btn input{position:absolute;opacity:0;width:1px;height:1px;margin:0}` +
  `.chip:has(input:checked),.seg-btn:has(input:checked){background:var(--accent);border-color:var(--accent);color:#fff}` +
  `@supports not selector(:has(*)){.chip input,.seg-btn input{position:static;opacity:1;width:auto;height:auto;margin:0 .4rem 0 0}}` +
  `form:has(input[name=allDay][value=on]:checked) .times{display:none}` +
  // No calendar's note shows only while No calendar is picked (2026-11-28); without :has() it shows always.
  `.cal-note{margin:.4rem 0 0}.chips:not(:has(input[data-kind=skylight]:checked))+.cal-note{display:none}` +
  `.btn{display:flex;align-items:center;justify-content:center;width:100%;min-height:3.2rem;padding:0 1rem;margin:.8rem 0 0;border-radius:.7em;border:1px solid var(--line);background:var(--card);color:var(--accent);font:inherit;font-weight:700;text-decoration:none;text-align:center}` +
  `.main{background:var(--accent);border-color:var(--accent);color:#fff}` +
  `.bar{position:fixed;left:0;right:0;bottom:0;padding:.8rem 1rem calc(.8rem + env(safe-area-inset-bottom));background:var(--paper);border-top:1px solid var(--line)}.bar>*{max-width:32rem;margin:0 auto}` +
  `.find{width:auto;min-height:2.75rem;margin:.5rem 0 0}` +
  `.pick{justify-content:flex-start;text-align:left;color:var(--ink);font-weight:400}` +
  `.error{background:#fbeaea;color:var(--bad);border-radius:.7em;padding:.7rem .9rem;margin:.8rem 0;font-weight:700}` +
  `.done{font-size:1.4rem;font-weight:700;margin:1rem 0 .2rem}` +
  `.offscreen{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}` +
  `dl{margin:.4rem 0 0}dt{color:var(--soft);font-size:.85rem;font-weight:700;margin:.7rem 0 .1rem}dd{margin:0;font-size:1.1rem}`;
