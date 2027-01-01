/**
 * The phone site's one stylesheet: the tokens (design-tokens.ts) and the parts every page is built from. Redesigned
 * 2026-12-22 to David's brief; ux-standards section 12 has the rules. A page adds only what it alone needs.
 *
 * Choices are real radios and checkboxes drawn as chips and joined controls, picked out by `:has(:checked)`; a browser
 * without `:has()` still shows the native control inside each chip. Date, time and select are the phone's own.
 * The date and time rules exist for iOS: WebKit gives those inputs an intrinsic minimum width that ignores
 * width:100%, and flex children cannot shrink below their content by default, so without min-width:0 on
 * both the fields run off the right edge of a phone (seen 2026-11-12).
 */
import { TOKENS } from "./design-tokens";

const FOCUS = `outline:.1875rem solid var(--accent);outline-offset:.125rem`;

export const PAGE_STYLE =
  `@font-face{font-family:"Mantel";font-weight:400;font-display:swap;src:url("/app/font/400.woff2") format("woff2")}` +
  `@font-face{font-family:"Mantel";font-weight:700;font-display:swap;src:url("/app/font/700.woff2") format("woff2")}` +
  TOKENS +
  `*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}` +
  `html{-webkit-text-size-adjust:100%;text-size-adjust:100%}` +
  `body{margin:0;min-height:100vh;min-height:100dvh;background:var(--paper);color:var(--ink);font:var(--t-body)/1.4 "Mantel",-apple-system,system-ui,sans-serif}` +
  `main{max-width:36rem;margin:0 auto;padding:var(--s3) var(--s4) var(--s6)}` +
  // Words a phone's largest Text Size would push off a narrow screen stop growing at a share of its width.
  `h1{font-size:min(var(--t-title),11vw);line-height:1.15;margin:0;overflow-wrap:anywhere;text-wrap:balance}h2{font-size:var(--t-head);line-height:1.25;margin:var(--s5) 0 var(--s2)}p{margin:.4rem 0}` +
  `.note{color:var(--soft);font-size:var(--t-small)}` +
  `[id]{scroll-margin-top:5rem}` +
  `p a:not([class]),dd a:not([class]){color:var(--accent);text-underline-offset:.15em}` +
  `:focus-visible{${FOCUS}}` +
  // ----- surfaces -----
  `.card{background:var(--card);border:1px solid var(--line);border-radius:var(--r-m);padding:.4rem 1rem 1rem;margin:.8rem 0}.card>h2:first-child{margin-top:var(--s2)}` +
  // A form's parts are sections on the page with a thin line between them, not a stack of boxes (David's review, 2026-12-23).
  `form>.card{background:none;border:0;border-radius:0;padding:0 0 1.1rem;margin:0}form>.card~.card{border-top:1px solid var(--line);padding-top:.2rem}` +
  // ----- fields -----
  `.field{display:block;margin:.8rem 0 0}.field-label{display:block;color:var(--soft);font-size:var(--t-small);font-weight:700;margin:0 0 .3rem}` +
  `fieldset{border:0;padding:0;margin:.8rem 0 0;min-width:0}legend{padding:0}` +
  `input[type=text],input[type=password],input[type=date],input[type=time],input[type=tel],select,textarea{display:block;width:100%;min-width:0;min-height:3rem;padding:.55rem .8rem;font:inherit;color:inherit;background:var(--card);border:1px solid var(--edge);border-radius:var(--r-s)}` +
  // iOS draws the value at the top of the field, so the value is as tall as the room inside it.
  `input[type=date],input[type=time]{-webkit-appearance:none;appearance:none}input::-webkit-date-and-time-value{text-align:left;min-height:max(1.5em,1.9rem - 2px);line-height:max(1.5em,1.9rem - 2px)}` +
  // A row that may be left blank: its Remove shows while there is something in it (page-shell.ts optionalField).
  `.opt-row{display:flex;flex-wrap:wrap;gap:.5rem}.opt-row:focus{outline:none}.opt-row input[type=text]{flex:1 1 100%}.opt-row input[type=date],.opt-row input[type=time]{flex:1 1 9.5rem;width:auto}.opt-del{flex:none;min-height:var(--tap);padding:0 .6rem;border:0;background:none;color:var(--bad);font:inherit;font-weight:700}.opt-del[hidden]{display:none}` +
  `::placeholder{color:var(--soft);opacity:1}` +
  `.chip:has(input:focus-visible),.seg-btn:has(input:focus-visible){${FOCUS}}` +
  // On or off is a switch at the end of its row, as on an iPhone: a real checkbox in a form, or a button that sends at once
  // (House). The knob's side says it, not the colour alone. Long and low with an oval knob, as on a current iPhone
  // (David, 2026-12-24: "The switch could be longer").
  `.switch-row{display:flex;align-items:center;justify-content:space-between;gap:var(--s3);min-height:48px;margin:.6rem 0 0;font-weight:700}` +
  `.tog{-webkit-appearance:none;appearance:none;position:relative;flex:none;width:64px;height:var(--tap);margin:0;padding:0;border:0;background:none;cursor:pointer}` +
  `.tog::before{content:"";position:absolute;inset:8px 0;border-radius:14px;background:var(--edge)}.tog::after{content:"";position:absolute;top:10px;left:2px;width:38px;height:24px;border-radius:12px;background:var(--on-fill);transition:transform .15s}` +
  `.tog:checked::before,.tog[aria-checked=true]::before{background:var(--fill)}.tog:checked::after,.tog[aria-checked=true]::after{transform:translateX(22px)}` +
  // The keyboard covers half the screen: a focused field keeps clear of the header and the tab bar.
  `input,select,textarea,button{scroll-margin:5rem 0 7rem}` +
  `.row{display:flex;gap:.75rem}.row>*{flex:1;min-width:0}` +
  // Chips: pick from the family's lists (people, calendars). Seg: one of a few fixed words (All day Off / On).
  `.chips{display:flex;flex-wrap:wrap;gap:.5rem}` +
  `.chip{display:inline-flex;align-items:center;gap:.4rem;min-height:var(--tap);max-width:100%;padding:0 min(1rem,5vw);border:1px solid var(--edge);border-radius:1.4rem;background:var(--card);color:var(--ink);font-weight:700}` +
  `.seg{display:inline-flex;max-width:100%;border:1px solid var(--edge);border-radius:var(--r-s);overflow:hidden;background:var(--card)}` +
  `.seg-btn{display:inline-flex;align-items:center;justify-content:center;min-height:var(--tap);min-width:min(4.2rem,20vw);padding:0 min(1rem,5vw);font-weight:700;color:var(--ink)}.seg-btn+.seg-btn{border-left:1px solid var(--edge)}` +
  `.chip input,.seg-btn input{position:absolute;opacity:0;width:1px;height:1px;margin:0}` +
  // A field that only applies to a repeat hides while the repeat is Off (no script: the form's own switch decides).
  `.card:not(:has(input[name=repeat]:checked)) .if-repeat{display:none}` +
  `.chip:has(input:checked),.seg-btn:has(input:checked){background:var(--fill);border-color:var(--fill);color:var(--on-fill)}` +
  // A tick beside the colour, so a picked chip never relies on colour alone.
  `.chip:has(input:checked)::before{content:"\\2713"}` +
  `@supports not selector(:has(*)){.chip input,.seg-btn input{position:static;opacity:1;width:auto;height:auto;margin:0 .4rem 0 0}}` +
  `form:has(input[name=allDay][value=on]:checked) .times{display:none}` +
  // No calendar's note shows only while No calendar is picked (2026-11-28); without :has() it shows always.
  `.cal-note{margin:.4rem 0 0}.chips:not(:has(input[data-kind=skylight]:checked))+.cal-note{display:none}` +
  // ----- buttons: one filled per view (.main), quiet ones beside it, red words for a delete -----
  `.btn{display:flex;align-items:center;justify-content:center;width:100%;min-height:3.125rem;padding:0 1rem;margin:.75rem 0 0;border-radius:var(--r-m);border:1px solid var(--edge);background:transparent;color:var(--accent);font:inherit;font-weight:700;text-decoration:none;text-align:center;cursor:pointer}` +
  `.btn.main{background:var(--fill);border-color:var(--fill);color:var(--on-fill)}` +
  // One look for everything that deletes or removes: red words at the entry, red words on a red tint on
  // the confirm. Never the filled look: people tap a filled button without reading it (Apple's guidelines, 2026-12-23).
  `.danger{color:var(--bad)}.btn.main.danger{background:var(--bad-wash);border-color:var(--bad);color:var(--bad)}` +
  `.btn:active,.ev:active,.item:active,.tab:active,.round:active,.chip:active,.seg-btn:active,.tog:active{filter:brightness(.92)}` +
  `button:disabled{opacity:.6;cursor:default}.busy{cursor:progress}.btn.busy::after{content:"";width:1rem;height:1rem;margin-left:.6rem;border:.15rem solid currentColor;border-right-color:transparent;border-radius:50%;animation:turn .8s linear infinite}@keyframes turn{to{transform:rotate(1turn)}}` +
  // A page on its way (shell-script.ts): a line under the notch. Its word is for a screen reader.
  `.loading{position:fixed;top:env(safe-area-inset-top);left:0;right:0;z-index:4;height:4px;overflow:hidden;color:transparent;font-size:0;background:var(--line)}.loading::after{content:"";position:absolute;inset:0;background:var(--accent);animation:load 1.1s ease-in-out infinite}@keyframes load{from{transform:translateX(-100%)}to{transform:translateX(100%)}}` +
  `.bar{margin:0}` +
  `.find{width:auto;min-height:var(--tap);margin:.5rem 0 0}` +
  `.pick{justify-content:flex-start;text-align:left;color:var(--ink);font-weight:400;background:var(--card)}` +
  // Where's type-ahead list (where-script.ts): the suggestions sit right under the field, as picker rows.
  `.suggest .pick{margin:.4rem 0 0}.suggest .note{margin:.4rem 0 0}` +
  // ----- words about what happened -----
  `.error{background:var(--bad-wash);color:var(--bad);border-radius:var(--r-s);padding:.7rem .9rem;margin:.8rem 0;font-weight:700}` +
  `.done{font-size:1.4rem;font-weight:700;margin:1rem 0 .2rem}` +
  `.tag{display:inline-block;margin-left:.5rem;padding:0 .45rem;border-radius:.4em;background:var(--fill);color:var(--on-fill);font-size:var(--t-tab);font-weight:700;vertical-align:.1em}` +
  `.offscreen{position:absolute;left:-9999px;width:1px;height:1px;overflow:hidden}` +
  `.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}` +
  // Turning to an earlier or later week, month or fortnight (Calendar, Meals).
  `.turn{display:flex;align-items:center;gap:.25rem;margin:.2rem 0}.turn h2{flex:1;margin:0}.turn a{display:inline-flex;align-items:center;justify-content:center;min-width:var(--tap);min-height:var(--tap);color:var(--accent);font-weight:700;text-decoration:none}.turn .fwd .ic{transform:scaleX(-1)}` +
  `.turn a:active{filter:brightness(.92)}.turn a:focus-visible{outline:.1875rem solid var(--accent);outline-offset:-.1rem}` +
  `dl{margin:.4rem 0 0}dt{color:var(--soft);font-size:var(--t-small);font-weight:700;margin:.7rem 0 .1rem}dd{margin:0;overflow-wrap:anywhere}` +
  // ----- the frame: heading and profile on top, five tabs at the bottom, a sidebar on wide screens -----
  `svg.ic{width:1.5rem;height:1.5rem;flex:none;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}` +
  `.head{display:flex;align-items:center;gap:var(--s2);min-height:var(--tap);margin:0 0 var(--s3)}.head-text{flex:1;min-width:0}.head:has(+.sub){margin-bottom:0}.sub{margin:0 0 var(--s3);color:var(--soft)}` +
  `.round{display:grid;place-items:center;flex:none;width:var(--tap);height:var(--tap);border-radius:50%;color:var(--accent);text-decoration:none}.plus{background:var(--fill);color:var(--on-fill)}` +
  `.up{display:inline-flex;align-items:center;gap:.15rem;min-height:var(--tap);margin:0 0 0 -.4rem;padding:0 .6rem 0 0;color:var(--accent);font-weight:700;text-decoration:none}.up svg{width:1.3rem;height:1.3rem}button.up{border:0;background:none;font:inherit;font-weight:700;cursor:pointer}.up:active{filter:brightness(.92)}.up.cancel{margin-left:0}` +
  // The way back stays in reach on a long page, as an iPhone's navigation bar does. It covers the notch too.
  `.nav-bar{position:sticky;top:0;z-index:2;background:var(--paper);margin:calc(-1*(var(--s3) + env(safe-area-inset-top))) calc(-1*var(--s4)) 0;padding:calc(env(safe-area-inset-top) + var(--s2)) var(--s4) 0;display:grid;grid-template-columns:minmax(max-content,1fr) minmax(0,max-content) minmax(var(--tap),1fr);align-items:center;gap:var(--s2)}.nav-bar form{margin:0}.nav-bar .up{justify-self:start}` +
  // Equal sides keep the name in the middle of the screen, whatever the way back is called (David's screenshots, 2026-12-24).
  // The page's name moves up into the bar once the big one has scrolled away. Drawn by the scroll itself, with no script;
  // a browser without scroll timelines leaves it out.
  `.bar-title{display:none}@supports (animation-timeline:scroll()){.bar-title{display:block;min-width:0;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:0;animation:arrive linear both;animation-timeline:scroll(root);animation-range:28px 56px}@keyframes arrive{to{opacity:1}}}` +
  // The five tabs' own pages keep their heading, Add and the profile button in reach the same way.
  `.head.top{position:sticky;top:0;z-index:2;background:var(--paper);margin:calc(-1*(var(--s3) + env(safe-area-inset-top))) calc(-1*var(--s4)) 0;padding:calc(env(safe-area-inset-top) + var(--s2)) var(--s4) var(--s2)}` +
  // The page runs to the screen's edges (viewport-fit=cover, for the Home Screen app): keep clear of the notch, sideways too.
  `body{padding:env(safe-area-inset-top) env(safe-area-inset-right) calc(76px + env(safe-area-inset-bottom)) env(safe-area-inset-left)}body.task{padding-bottom:env(safe-area-inset-bottom)}` +
  `.tabs{position:fixed;left:0;right:0;bottom:0;z-index:3;display:flex;background:var(--card);border-top:1px solid var(--line);padding:0 env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)}` +
  `.tab{flex:1;min-width:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:.1rem;min-height:62px;color:var(--soft);font-size:13px;text-decoration:none}` +
  `.tab .ic{width:24px;height:24px;box-sizing:content-box;padding:3px 14px;border-radius:1rem}` +
  `.tab[aria-current=page]{color:var(--accent);font-weight:700}.tab[aria-current=page] .ic{background:var(--sunk)}` +
  `.side,.wide-add{display:none}` +
  `@media (min-width:60rem){` +
  `body{padding-bottom:0}.tabs,.head>.round{display:none}` +
  `.side{display:block;position:fixed;top:0;bottom:0;left:0;width:15rem;overflow-y:auto;background:var(--card);border-right:1px solid var(--line);padding:1rem .75rem}` +
  `.brand{display:inline-flex;align-items:center;min-height:var(--tap);color:var(--accent);font-weight:700;text-decoration:none;font-size:1.2rem;padding:0 .6rem;margin:0 0 1rem}` +
  `.nav-grp{margin:1.2rem .6rem .3rem;color:var(--soft);font-size:var(--t-tab);font-weight:700}.nav-gap{height:1.2rem}` +
  `.nav-link{display:flex;align-items:center;gap:.7rem;min-height:var(--tap);padding:0 .6rem;border-radius:var(--r-s);color:var(--ink);text-decoration:none}` +
  `.nav-link:hover{background:var(--paper)}.nav-link[aria-current=page]{background:var(--sunk);color:var(--accent);font-weight:700}` +
  `.page{margin-left:15rem}main{max-width:52rem;margin:0;padding:2rem 2.5rem 3rem}.nav-bar,.head.top{position:static;margin:0;padding:0}.head.top{margin-bottom:var(--s3)}.bar-title,.nav-bar.listed{display:none}` +
  `.wide-add{display:flex;width:auto;margin:0;padding:0 1.1rem;min-height:var(--tap)}` +
  `}` +
  // ----- one status language: a dot that repeats the word (rubric re-score 2026-12-05) -----
  `.dot{display:inline-block;width:.6rem;height:.6rem;border-radius:50%;margin-right:.4rem;vertical-align:.05rem}` +
  `.dot.ok{background:var(--ok)}.dot.warn{background:var(--flame);border:1px solid var(--flame-ink)}.dot.bad{background:var(--bad)}.dot.off{background:transparent;border:2px solid var(--edge)}` +
  `.state{font-weight:700;color:var(--ink)}.state.bad{color:var(--bad)}.status-line{margin:.3rem 0 .6rem}` +
  `.alert{display:block;background:var(--bad-wash);border-radius:var(--r-m);padding:.7rem 1rem;margin:.6rem 0;color:var(--ink);text-decoration:none}` +
  `.alert b{color:var(--bad)}.alert ul{margin:.3rem 0 0;padding-left:1.1rem}.alert .go{display:block;margin-top:.3rem;color:var(--accent);font-weight:700}` +
  // ----- a sheet from the bottom: pick one of a few, or answer one question. A tap outside, a swipe down or Escape closes it -----
  // It floats clear of the screen's edges, round at every corner, as in Apple's iOS 27 kit.
  `.sheet{border:0;background:var(--card);color:var(--ink);width:calc(100% - 16px);max-width:36rem;box-shadow:var(--lift);border-radius:var(--r-l);padding:var(--s4) var(--s4) max(var(--s4),env(safe-area-inset-bottom));inset:auto 0 8px;margin:0 auto;max-height:80dvh;overflow-y:auto;overscroll-behavior:contain}.sheet::backdrop{background:rgb(0 0 0/.4)}.sheet h2{margin:0}` +
  // ----- lists -----
  `.list{list-style:none;margin:.5rem 0;padding:0}` +
  `.list li+li{border-top:1px solid var(--line)}.list form{margin:0}` +
  `.item{display:flex;align-items:center;gap:.75rem;width:100%;min-height:3.75rem;padding:.55rem 0;margin:0;border:0;background:none;color:var(--ink);font:inherit;text-align:left;text-decoration:none;cursor:pointer}` +
  `.item:focus-visible{outline-offset:0}.item>.ic{color:var(--accent)}` +
  `.item-text{flex:1;min-width:0}.item-name{display:block;font-weight:700;overflow-wrap:anywhere}` +
  `.item-meta{display:block;color:var(--soft);font-size:var(--t-small)}` +
  `.item::after{content:"\\203A";color:var(--soft);font-size:1.5rem;line-height:1}.item.fixed{cursor:default}.item.fixed::after{content:none}` +
  // One of a list, saved by the tap (pickList): a tick on the one in use, not the chevron of a row that opens something.
  `.item.choice{min-height:3rem}.item.choice::after{content:none}.item.choice[aria-pressed=true]::after{content:"\\2713";color:var(--accent);font-weight:700}` +
  `.sec{font-size:var(--t-body);color:var(--soft);margin:1.6rem 0 .2rem}` +
  `@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;animation-iteration-count:1!important;transition:none!important}.loading::after{animation:none!important}}`;
