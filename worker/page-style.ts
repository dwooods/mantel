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
  `:root{--ink:#23262d;--soft:#4a5160;--line:#dfe3ea;--paper:#eceef2;--card:#fff;--accent:#2f5d8a;--bad:#9b1c1c}` +
  `*{box-sizing:border-box}` +
  `body{margin:0;background:var(--paper);color:var(--ink);font:18px/1.4 "Mantel",-apple-system,system-ui,sans-serif}` +
  `main{max-width:34rem;margin:0 auto;padding:1.2rem 1rem 2.5rem}` +
  `h1{font-size:1.5rem;margin:.2rem 0 .4rem}h2{font-size:1.25rem;margin:.2rem 0 .6rem}p{margin:.4rem 0}` +
  `.note{color:var(--soft);font-size:.9rem}` +
  // A link inside running text takes the accent, never the browser's default blue (review: "Plan dinner", "Check again").
  `p a:not([class]),dd a:not([class]){color:var(--accent);text-underline-offset:.15em}` +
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
  // A field that only applies to a repeat hides while the repeat is Off (no script: the form's own radio decides).
  `.card:has(input[name=repeat][value=off]:checked) .if-repeat{display:none}` +
  `.chip:has(input:checked),.seg-btn:has(input:checked){background:var(--accent);border-color:var(--accent);color:#fff}` +
  `@supports not selector(:has(*)){.chip input,.seg-btn input{position:static;opacity:1;width:auto;height:auto;margin:0 .4rem 0 0}}` +
  `form:has(input[name=allDay][value=on]:checked) .times{display:none}` +
  // No calendar's note shows only while No calendar is picked (2026-11-28); without :has() it shows always.
  `.cal-note{margin:.4rem 0 0}.chips:not(:has(input[data-kind=skylight]:checked))+.cal-note{display:none}` +
  `.btn{display:flex;align-items:center;justify-content:center;width:100%;min-height:3.2rem;padding:0 1rem;margin:.8rem 0 0;border-radius:.7em;border:1px solid var(--accent);background:var(--accent);color:#fff;font:inherit;font-weight:700;text-decoration:none;text-align:center}` +
  `.main{background:var(--accent);border-color:var(--accent);color:#fff}` +
  // One look for everything that deletes or removes (design review finding 9): red words at the entry, a red fill on the confirm.
  `.danger{color:var(--bad)}.btn.danger{color:#fff;background:var(--bad);border-color:var(--bad)}.btn.main.danger{background:var(--bad);border-color:var(--bad);color:#fff}` +
  // The action sits right under the data (David, 2026-12-04), never pinned to the bottom: .bar is now only a group.
  `.bar{margin:0}`+
  `.find{width:auto;min-height:2.75rem;margin:.5rem 0 0}` +
  `.pick{justify-content:flex-start;text-align:left;color:var(--ink);font-weight:400;background:var(--card);border-color:var(--line)}` +
  // Where's type-ahead list (where-script.ts): the suggestions sit right under the field, as picker rows.
  `.suggest .pick{margin:.4rem 0 0}.suggest .note{margin:.4rem 0 0}` +
  `.error{background:#fbeaea;color:var(--bad);border-radius:.7em;padding:.7rem .9rem;margin:.8rem 0;font-weight:700}` +
  `.done{font-size:1.4rem;font-weight:700;margin:1rem 0 .2rem}` +
  // A change preview marks the lines that changed (design review 2026-12-05, fix 5).
  `.tag{display:inline-block;margin-left:.5rem;padding:0 .45rem;border-radius:.4em;background:var(--accent);color:#fff;font-size:.75rem;font-weight:700;vertical-align:.15em}` +
  `.offscreen{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}` +
  `dl{margin:.4rem 0 0}dt{color:var(--soft);font-size:.85rem;font-weight:700;margin:.7rem 0 .1rem}dd{margin:0;font-size:1.1rem}` +
  // The site's frame (page-shell.ts, redesigned 2026-12-05): a bottom tab bar on phones, a left sidebar on wide screens.
  `.top{background:var(--card);border-bottom:1px solid var(--line);margin:0 calc(-1*env(safe-area-inset-right)) 0 calc(-1*env(safe-area-inset-left))}` +
  `.top-in{display:flex;align-items:center;max-width:34rem;margin:0 auto;padding:0 1rem;min-height:3.2rem}` +
  `.top-home,.brand{display:inline-flex;align-items:center;gap:.45rem;min-height:2.75rem;color:var(--accent);font-weight:700;text-decoration:none}` +
  `.top svg,.brand svg,.nav-link svg,.tab svg{width:1.4rem;height:1.4rem;flex:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}` +
  `.top-home:focus-visible,.brand:focus-visible,.nav-link:focus-visible,.tab:focus-visible{outline:.15rem solid var(--accent);outline-offset:-.15rem}` +
  // Phone: the tab bar stays at the bottom (navigation, not an action); the page leaves room for it and the home indicator.
  // The page runs to the screen's edges (viewport-fit=cover, for the Home Screen app): keep clear of the notch, sideways too.
  `body{padding:env(safe-area-inset-top) env(safe-area-inset-right) calc(4.4rem + env(safe-area-inset-bottom)) env(safe-area-inset-left)}` +
  `.tabs{position:fixed;left:0;right:0;bottom:0;z-index:3;display:flex;background:var(--card);border-top:1px solid var(--line);padding:0 env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}` +
  `.tab{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.15rem;min-height:4rem;color:var(--soft);font-size:.72rem;font-weight:700;text-decoration:none}` +
  `.tab[aria-current=page]{color:var(--accent)}.tab[aria-current=page] svg{stroke-width:2.4}` +
  `.side{display:none}` +
  // Wide screens: a fixed sidebar with grouped sections; the page sits beside it, left-aligned and wider.
  `@media (min-width:60rem){` +
  `body{padding-bottom:0}.tabs,.top{display:none}` +
  `.side{display:block;position:fixed;top:0;bottom:0;left:0;width:15rem;overflow-y:auto;background:var(--card);border-right:1px solid var(--line);padding:1rem .75rem}` +
  `.brand{font-size:1.2rem;padding:0 .6rem;margin:0 0 1rem}` +
  `.nav-grp{margin:1.2rem .6rem .3rem;color:var(--soft);font-size:.72rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase}` +
  `.nav-link{display:flex;align-items:center;gap:.7rem;min-height:2.75rem;padding:0 .6rem;border-radius:.6em;color:var(--ink);font-size:.98rem;text-decoration:none}` +
  `.nav-link:hover{background:var(--paper)}` +
  `.nav-link[aria-current=page]{background:#e3ebf4;color:var(--accent);font-weight:700}` +
  `.page{margin-left:15rem}main{max-width:62rem;margin:0;padding:2rem 2.5rem 3rem}` +
  `}` +
  // A page's heading with its main actions: under the heading on a phone (each as wide as it can be), beside it on a wide screen.
  `.head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.6rem 1rem;margin:0 0 .6rem}.head h1{margin:.2rem 0}` +
  `.acts{display:flex;gap:.5rem;width:100%}.acts .btn{flex:1 1 0;width:auto;min-width:0;min-height:2.9rem;margin:0;padding:0 .5rem;font-size:.92rem}` +
  `@media (min-width:60rem){.acts{width:auto}.acts .btn{flex:none;min-height:2.75rem;padding:0 1.1rem;font-size:1rem}}` +
  // The Needs attention strip (setup-status.ts attentionStrip), shown only when a Set up check fails.
  // One status language on every page (rubric re-score 2026-12-05): a dot that repeats the word, green Working,
  // red Needs attention, a grey ring for Not set up. The word always comes first in the reading order.
  `.dot{display:inline-block;width:.6rem;height:.6rem;border-radius:50%;margin-right:.4rem;vertical-align:.05rem}` +
  `.dot.ok{background:#2e7d4f}.dot.warn{background:#e0a030;border:1px solid #7a4a00}.dot.bad{background:var(--bad)}.dot.off{background:var(--line);border:1px solid var(--soft)}` +
  `.state{font-weight:700;color:var(--ink)}.state.bad{color:var(--bad)}.status-line{margin:.3rem 0 .6rem}` +
  `.alert{display:block;background:#fbeaea;border:1px solid #efc9c9;border-radius:.8em;padding:.7rem 1rem;margin:.6rem 0;color:var(--ink);text-decoration:none}` +
  `.alert b{color:var(--bad)}.alert ul{margin:.3rem 0 0;padding-left:1.1rem}.alert .go{display:block;margin-top:.3rem;color:var(--accent);font-weight:700}` +
  // One list look for every page that lists things (calendars, people, devices, the home page's Set up).
  `.list{list-style:none;margin:.8rem 0;padding:0;background:var(--card);border:1px solid var(--line);border-radius:.8em;overflow:hidden}` +
  `.list li+li{border-top:1px solid var(--line)}.list form{margin:0}` +
  `.item{display:flex;align-items:center;gap:.75rem;width:100%;min-height:3.5rem;padding:.55rem 1rem;margin:0;border:0;background:none;color:var(--ink);font:inherit;text-align:left;text-decoration:none;cursor:pointer}` +
  `.item:focus-visible{outline:.15rem solid var(--accent);outline-offset:-.15rem}` +
  `.item-text{flex:1;min-width:0}.item-name{display:block;font-weight:700;overflow-wrap:anywhere}` +
  `.item-meta{display:block;color:var(--soft);font-size:.85rem}` +
  `.item::after{content:"\\203A";color:var(--soft);font-size:1.5rem;line-height:1}.item.fixed::after{content:none}` +
  `.sec{font-size:1rem;color:var(--soft);margin:1.6rem 0 .2rem}`;
