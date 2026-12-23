/**
 * The phone's House page: /app/house (David, 2026-12-04: "Yes, a House page"). The thermostats and lights the wall's
 * House screen shows, with the same words and the same rules (ux-standards section 7, "House screen layout" and
 * "Home devices"):
 * - One tap changes a device, with no preview: these are the family's own devices and the next tap undoes them.
 * - A thermostat card is its set point (− 68° +) and Inside; Mode, Eco and the fan sit behind More (a <details>,
 *   since the page runs no script), with one quiet line saying how they stand.
 * - Lights and plugs are one list, the ones that can be switched first; each row's button says what it will do.
 *
 * Each tap is a form POST to /app/house/thermostat or /app/house/switch, answered with a redirect back to that
 * device on the page (so a reload never sends the tap again, and the page doesn't jump to its top), carrying a fixed
 * message code when something went wrong, shown on the device it is about. The page shows only what the last read or an
 * accepted change says (home.ts); a tap that got no answer says so, because the device may have taken it. Writes need a
 * signed-in person and this Worker's own Origin; the display's token uses the JSON routes in home-routes.ts.
 * Devices are named only by the opaque key the read returned. Names are family-typed (Google Home, Smart Life):
 * escaped. One log line per write: kind, outcome code, "person". Never a name, a key or a temperature.
 */
import type { Env } from "./env";
import { readBody, sameOrigin } from "./events";
import { homeFor, type HomeCode, type LightView, type ThermostatView } from "./home";
import { escape, renderPage } from "./page-shell";
import { sessionFor } from "./session";
import { refreshFor, volumeCard, type WallVolume } from "./wall-volume";

const BASE = "/app/house";
const KEY = /^[0-9a-f]{16}$/;
const MODE_WORDS: Record<string, string> = { heat: "Heat", cool: "Cool", heatcool: "Heat · Cool", off: "Off" };
const FAN_CHOICES: [number, string][] = [[15, "15 min"], [30, "30 min"], [60, "1 hour"]];

/** Fixed sentences, picked by the code in ?m=. Nothing a vendor wrote reaches the page. */
const MESSAGES: Record<string, string> = {
  not_set_up: "This isn't set up yet. Use the Home tab under Manage.",
  signed_out: "The house is signed out. Connect it again in Manage, Home tab.",
  unavailable: "Couldn't reach the house just now. Try again in a minute.",
  rate_limited: "Asked too often. Try again in a minute.",
  busy: "The lights have reached today's limit on the free plan. They come back tomorrow.",
  lapsed: "Light control stopped: Tuya's free plan has ended. Renew it on the Tuya site, then try again.",
  quota: "Tuya's free plan has used up this month's calls. The lights come back when it resets.",
  offline: "That device is offline. Check it in its own app.",
  eco: "Turn Eco off first to change the temperature.",
  off: "The thermostat is off. Pick a mode first.",
  invalid: "That change isn't possible on this device.",
  unknown_device: "That device is no longer there. Here is the house as it is now.",
  unsure: "No answer came back, so this may or may not have changed. Look at the device before trying again.",
  refused: "The device didn't accept that change.",
  no_switch: "That device can't be switched here.",
  no_fan: "That thermostat has no fan control.",
  not_allowed: "Sign in on your own phone to change the house.",
  bad_request: "That didn't work. Try again.",
  volume_failed: "Couldn't send that to the wall just now. Try again in a minute.",
};

const SECTION_WORDS = {
  thermostats: { signed_out: MESSAGES.signed_out, rate_limited: MESSAGES.rate_limited, default: "Couldn't reach the thermostats just now." },
  lights: { signed_out: "Smart Life turned down the keys. Save them again in Manage, Home tab.", busy: MESSAGES.busy, lapsed: MESSAGES.lapsed, quota: MESSAGES.quota, default: "Couldn't reach the lights just now." },
} as const;

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Degrees as the thermostat shows them: whole in °F, halves in °C. The wall's houseDeg. */
export function deg(value: number | null, scale: "F" | "C"): string {
  if (!num(value)) return "–";
  const text = scale === "C" ? (Math.round(value * 2) / 2).toFixed(value % 1 === 0 ? 0 : 1) : String(Math.round(value));
  return `${text}°`;
}

function until(ms: number, timezone: string | undefined): string {
  try {
    return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: timezone || undefined }).format(new Date(ms));
  } catch {
    return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" }).format(new Date(ms));
  }
}

function status(t: ThermostatView): string {
  if (!t.online) return "Offline";
  if (t.mode === "off") return "Off";
  if (t.hvac === "heating") return "Heating";
  if (t.hvac === "cooling") return "Cooling";
  if (t.eco) return "Eco";
  return "Idle";
}

/** One tap, one form: the key and the single change it sends. */
function tap(action: string, key: string, field: string, value: string, label: string, cls: string, aria?: string, disabled = false): string {
  return (
    `<form method="post" action="${BASE}/${action}" class="tap"><input type="hidden" name="key" value="${escape(key)}">` +
    `<button type="submit" name="${field}" value="${escape(value)}" class="${cls}"${aria ? ` aria-label="${escape(aria)}"` : ""}${disabled ? " disabled" : ""}>${label}</button></form>`
  );
}

function setpoint(t: ThermostatView, which: "heat" | "cool", pair: boolean): string {
  const value = t[which];
  const label = which === "heat" ? "Heat to" : "Cool to";
  const to = (by: number) => Math.min(t.max, Math.max(t.min, (num(value) ? value : t.min) + by));
  const step = (by: number, sign: string, can: boolean) =>
    tap("thermostat", t.key, which, String(to(by)), sign, "step", `${label} ${deg(to(by), t.scale)}`, !can);
  return (
    `<div class="setpoint">${pair ? `<span class="field-label">${which === "heat" ? "Heat" : "Cool"}</span>` : ""}` +
    `<div class="dial">${step(-t.step, "−", num(value) && value > t.min)}<span class="target">${deg(value, t.scale)}</span>${step(t.step, "+", num(value) && value < t.max)}</div></div>`
  );
}

/** What went wrong with the last tap, on the device it was for. */
const wrong = (key: string, said: Said): string => (said && said.key === key ? `<p class="error" role="alert">${escape(MESSAGES[said.code]!)}</p>` : "");
type Said = { key: string; code: string } | null;

function thermostatCard(t: ThermostatView, timezone: string | undefined, now: number, said: Said): string {
  const head = `<div class="dev-head"><h3>${escape(t.label)}</h3><span class="dev-state">${status(t)}</span></div>`;
  const open = `<section class="card dev" id="d-${escape(t.key)}">`;
  const inside = `<p class="inside">Inside ${deg(t.ambient, t.scale)}${num(t.humidity) ? `<br>Humidity ${Math.round(t.humidity)}%` : ""}</p>`;
  if (!t.online) return `${open}${head}${inside}${wrong(t.key, said)}<p class="note">Can't reach this thermostat. Check it in the Google Home app.</p></section>`;
  let hero = "";
  if (t.mode === "off") hero = `<p class="word">Off</p>`;
  else if (t.eco) {
    const keeps = [num(t.ecoHeat) ? `above ${deg(t.ecoHeat, t.scale)}` : "", num(t.ecoCool) ? `below ${deg(t.ecoCool, t.scale)}` : ""].filter(Boolean).join(" and ");
    hero = `<p class="word">Eco${keeps ? `<span class="note"> Keeps ${keeps}</span>` : ""}</p>`;
  } else if (t.mode === "heat") hero = setpoint(t, "heat", false);
  else if (t.mode === "cool") hero = setpoint(t, "cool", false);
  else if (t.mode === "heatcool") hero = `<div class="pair">${setpoint(t, "heat", true)}${setpoint(t, "cool", true)}</div>`;
  const fanOn = t.fan && num(t.fanUntil) && t.fanUntil > now;
  const summary = [t.mode ? MODE_WORDS[t.mode] : "", t.canEco && t.eco ? "Eco on" : "", fanOn ? `Fan until ${until(t.fanUntil as number, timezone)}` : ""].filter(Boolean).join(" · ");
  const rows: string[] = [];
  if (t.modes.length) {
    rows.push(`<div class="more-row"><span class="field-label">Mode</span><div class="seg${t.modes.length === 4 ? " four" : ""}">${t.modes.map((m) => tap("thermostat", t.key, "mode", m, MODE_WORDS[m] ?? m, `seg-btn${m === t.mode ? " on" : ""}`)).join("")}</div></div>`);
  }
  if (t.canEco) {
    rows.push(`<div class="more-row"><span class="field-label">Eco</span><div class="seg">${tap("thermostat", t.key, "eco", "off", "Off", `seg-btn${!t.eco ? " on" : ""}`)}${tap("thermostat", t.key, "eco", "on", "On", `seg-btn${t.eco ? " on" : ""}`)}</div></div>`);
  }
  if (t.fan) {
    rows.push(
      fanOn
        ? `<div class="more-row"><span class="field-label">Fan</span><div class="fan-on"><span>On until ${until(t.fanUntil as number, timezone)}</span>${tap("thermostat", t.key, "fan", "0", "Stop", "seg-btn stop")}</div></div>`
        : `<div class="more-row"><span class="field-label">Run the fan</span><div class="seg">${FAN_CHOICES.map(([m, w]) => tap("thermostat", t.key, "fan", String(m), w, "seg-btn")).join("")}</div></div>`,
    );
  }
  const more = rows.length ? `<details class="more"><summary><span class="summary-text">${escape(summary)}</span><span class="more-word"></span><span class="sr"> More for ${escape(t.label)}</span></summary>${rows.join("")}</details>` : summary ? `<p class="note">${escape(summary)}</p>` : "";
  return `${open}${head}${wrong(t.key, said)}<div class="hero${t.mode === "heatcool" && !t.eco ? " both" : ""}">${inside}${hero}</div>${more}</section>`;
}

function lightRow(d: LightView, said: Said): string {
  const name = `<span class="item-text"><span class="item-name">${escape(d.label)}</span><span class="item-meta">${!d.online ? "Offline: check it's plugged in and on Wi-Fi" : !d.canSwitch ? "Can't be switched here" : d.on === true ? "Lights are on" : d.on === false ? "Lights are off" : "–"}</span></span>`;
  if (!d.online || !d.canSwitch) return `<li id="d-${escape(d.key)}"><div class="item fixed light">${name}</div>${wrong(d.key, said)}</li>`;
  const next = d.on === true ? "off" : "on";
  return (
    `<li id="d-${escape(d.key)}"><form method="post" action="${BASE}/switch" class="item fixed light${d.on === true ? " lit" : ""}"><input type="hidden" name="key" value="${escape(d.key)}">${name}` +
    `<button type="submit" name="on" value="${next}" class="switch" aria-label="${escape(d.label)}: turn ${next}">${next.toUpperCase()}</button></form>${wrong(d.key, said)}</li>`
  );
}

const lightOrder = (devices: LightView[]) => [...devices.filter((d) => d.online && d.canSwitch), ...devices.filter((d) => !(d.online && d.canSwitch))];

const HOUSE_STYLE =
  `.tap{display:contents}` +
  `.dev,.list li{scroll-margin-top:5rem}.dev .error,.list .error{margin:.4rem 0}.list .error{margin:0 1rem .8rem}` +
  `.dev h3{margin:0;font-size:var(--t-head);overflow-wrap:anywhere}.dev-head{display:flex;align-items:baseline;justify-content:space-between;gap:.75rem;margin:.5rem 0 0}.dev-state{color:var(--soft);font-weight:700;font-size:var(--t-small)}` +
  // What it is on the left, the control on the right, so three thermostats and the lights fit on a phone's screen or so.
  `.hero{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:.3rem .75rem;margin:.3rem 0}.hero>:last-child{margin-left:auto}.hero .word{flex:1 1 7rem}.hero.both{display:block}.inside{flex:none;color:var(--soft);font-size:var(--t-small);margin:0;white-space:nowrap}.word{font-size:var(--t-title);font-weight:700;margin:.2rem 0;text-align:right}.word .note{display:block;font-size:var(--t-small);font-weight:400}` +
  `.dial{display:flex;align-items:center;justify-content:flex-end;gap:.3rem}.target{font-size:2rem;font-weight:700;min-width:3.6rem;text-align:center;font-variant-numeric:tabular-nums}` +
  `.step{flex:none;width:3rem;height:3rem;border-radius:50%;border:0;background:var(--fill);color:var(--on-fill);font:inherit;font-size:1.6rem;font-weight:700;line-height:1}.step:disabled{background:var(--paper);color:var(--soft)}` +
  `.dev:has(>.more){padding-bottom:.3rem}.pair .setpoint{display:flex;align-items:center;justify-content:space-between;margin-top:.5rem}.pair .field-label{margin:0;font-size:var(--t-body)}` +
  `.more{border-top:1px solid var(--line);margin-top:.6rem}.more summary{display:flex;align-items:center;justify-content:space-between;gap:.75rem;min-height:3rem;cursor:pointer;list-style:none}.more summary::-webkit-details-marker{display:none}` +
  `.summary-text{color:var(--soft)}.more-word::after{content:"More";color:var(--accent);font-weight:700}.more[open] .more-word::after{content:"Less"}` +
    // The wall's joined control, with no script: each word is its own one-tap form, so the lines between them are
  // the grid's 1px gaps showing the edge colour. Equal widths; four modes sit as two rows of two.
  `.more-row{margin:.5rem 0 .7rem}.more .seg{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:1px;width:100%;background:var(--edge)}.more .seg.four{grid-auto-flow:row;grid-template-columns:1fr 1fr}` +
  `.more .seg-btn{width:100%;border:0;background:var(--card);font:inherit;font-weight:700;color:var(--ink);cursor:pointer}.more .seg-btn.on{background:var(--fill);color:var(--on-fill)}` +
  `.fan-on{display:flex;align-items:center;justify-content:space-between;gap:.75rem}.more .fan-on .stop{width:auto;padding:0 1.2rem;border:1px solid var(--edge);border-radius:var(--r-s)}` +
  `.light{gap:.75rem}.light.lit .item-meta{color:var(--ink);font-weight:700}` +
  `.switch{flex:none;min-height:2.75rem;min-width:6.5rem;padding:0 1rem;border-radius:var(--r-s);border:0;background:var(--fill);color:var(--on-fill);font:inherit;font-weight:700}` +
  `.step:active,.switch:active,.more .seg-btn:active{filter:brightness(.92)}.step:focus-visible,.switch:focus-visible,.more summary:focus-visible,.more .seg-btn:focus-visible{outline:.15rem solid var(--accent);outline-offset:.1rem}`;

function page(status: number, body: string, refresh?: number): Response {
  return renderPage(status, { title: "House", heading: "House", section: "house", body, style: HOUSE_STYLE, ...(refresh ? { refresh } : {}) });
}

/** Back to the page, at the device the tap was for (its opaque key, already checked) or the wall's volume. */
const back = (code: string | null, at = ""): Response => {
  const q = code ? `?${new URLSearchParams({ m: code, ...(at && at !== "wall" ? { d: at } : {}) })}` : "";
  return new Response(null, { status: 303, headers: { Location: `${BASE}${q}${at ? (at === "wall" ? "#wall" : `#d-${at}`) : ""}`, "Cache-Control": "no-store" } });
};

export async function handleHousePage(request: Request, env: Env, pathname: string, user: string | null): Promise<Response> {
  const route = pathname.slice(BASE.length);
  if (route !== "" && route !== "/thermostat" && route !== "/switch" && route !== "/volume") return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
  const allowed = route === "" ? "GET" : "POST";
  if (request.method !== allowed) return new Response("Method not allowed", { status: 405, headers: { "Cache-Control": "no-store", Allow: allowed } });
  const home = homeFor(env);

  // The wall's volume (wall-volume.ts): a step, stored for the wall to pick up. Same rules as a device tap.
  if (route === "/volume") {
    if (!user || !sameOrigin(request)) return back("not_allowed");
    const text = await readBody(request);
    if (text === null || !(request.headers.get("Content-Type") ?? "").startsWith("application/x-www-form-urlencoded")) return back("bad_request");
    const stepRaw = new URLSearchParams(text).get("step");
    if (stepRaw !== "up" && stepRaw !== "down") return back("bad_request");
    const session = sessionFor(env);
    let ok = false;
    try {
      if (session) { await session.stepWallVolume(stepRaw === "up" ? 1 : -1); ok = true; }
    } catch {
      ok = false;
    }
    console.log(JSON.stringify({ home: "volume", outcome: ok ? "ok" : "unavailable", writer: "person", via: "page" }));
    return back(ok ? null : "volume_failed", "wall");
  }

  if (route === "") {
    const q = new URL(request.url).searchParams;
    const code = Object.hasOwn(MESSAGES, q.get("m") ?? "") ? q.get("m")! : null;
    const said: Said = code && KEY.test(q.get("d") ?? "") ? { key: q.get("d")!, code } : null;
    // The wall's volume is there whether or not any house device is set up.
    const session = sessionFor(env);
    let refresh: number | undefined;
    const vol = session
      ? await (session.wallVolume() as Promise<WallVolume>)
          .then((v) => { refresh = refreshFor(v, Date.now()); return `<h2 id="wall">The wall</h2>${code === "volume_failed" ? `<p class="error" role="alert">${escape(MESSAGES.volume_failed!)}</p>` : ""}${volumeCard(v)}`; })
          .catch(() => "")
      : "";
    const top = (keys: string[]): string => (code && !(code === "volume_failed" && vol) && !(said && keys.includes(said.key)) ? `<p class="error" role="alert">${escape(MESSAGES[code]!)}</p>` : "");
    const none = `${top([])}${vol}${vol ? `<h2>Heat and lights</h2>` : ""}<p>Nothing is set up yet.</p><a class="btn main" href="/app/setup?tab=home">Set Up Home</a>`;
    if (!home) return page(200, none, refresh);
    let view;
    try {
      view = await home.home();
    } catch {
      return page(503, `<p class="error">${escape(MESSAGES.unavailable!)}</p><a class="btn main" href="${BASE}">Try Again</a>${vol}`, refresh);
    }
    const parts: string[] = [];
    const nest = view.nest;
    if (nest.state !== "not_set_up") {
      const words = SECTION_WORDS.thermostats as Record<string, string>;
      const body =
        nest.state !== "ok"
          ? `<p class="error">${escape(words[nest.state] ?? words.default!)}</p><a class="btn main" href="${BASE}">Try Again</a>`
          : nest.thermostats.length
            ? nest.thermostats.filter((t) => KEY.test(t.key)).map((t) => thermostatCard(t, env.SKYLIGHT_TIMEZONE, Date.now(), said)).join("")
            : `<p class="note">No thermostats found in Google Home.</p>`;
      parts.push(`<h2>Heating and cooling</h2>${body}`);
    }
    const lights = view.lights;
    if (lights.state !== "not_set_up") {
      const words = SECTION_WORDS.lights as Record<string, string>;
      const body =
        lights.state !== "ok"
          ? `<p class="error">${escape(words[lights.state] ?? words.default!)}</p><a class="btn main" href="${BASE}">Try Again</a>`
          : lights.devices.length
            ? `<ul class="list">${lightOrder(lights.devices).filter((d) => KEY.test(d.key)).map((d) => lightRow(d, said)).join("")}</ul>`
            : `<p class="note">No lights or plugs found in Smart Life.</p>`;
      parts.push(`<h2>Lights and plugs</h2>${body}`);
    }
    if (!parts.length) return page(200, none, refresh);
    return page(200, top([...nest.thermostats, ...lights.devices].map((x) => x.key)) + parts.join("") + vol, refresh);
  }

  // A tap.
  if (!user || !sameOrigin(request)) return back("not_allowed");
  const text = await readBody(request);
  if (text === null || !(request.headers.get("Content-Type") ?? "").startsWith("application/x-www-form-urlencoded")) return back("bad_request");
  if (!home) return back("not_set_up");
  const form = new URLSearchParams(text);
  const key = form.get("key") ?? "";
  if (!KEY.test(key)) return back("bad_request");
  const kind = route === "/thermostat" ? "thermostat" : "switch";
  let result: { ok: true } | { ok: false; code: HomeCode };
  try {
    if (kind === "switch") {
      const on = form.get("on");
      if (on !== "on" && on !== "off") return back("bad_request");
      result = await home.setLight(key, on === "on");
    } else {
      // Exactly one change per tap, as the wall sends.
      const given = ["heat", "cool", "mode", "eco", "fan"].filter((f) => form.has(f));
      if (given.length !== 1) return back("bad_request");
      const field = given[0] as string;
      const raw = form.get(field) as string;
      let change: { heat?: number; cool?: number; mode?: string; eco?: boolean; fan?: number };
      if (field === "mode") change = { mode: raw };
      else if (field === "eco") {
        if (raw !== "on" && raw !== "off") return back("bad_request");
        change = { eco: raw === "on" };
      } else {
        const n = Number(raw);
        if (raw.trim() === "" || !Number.isFinite(n)) return back("bad_request");
        change = { [field]: n };
      }
      result = await home.setThermostat(key, change);
    }
  } catch {
    result = { ok: false, code: "unavailable" };
  }
  console.log(JSON.stringify({ home: kind, outcome: result.ok ? "ok" : result.code, writer: "person", via: "page" }));
  return back(result.ok ? null : result.code === "unavailable" ? "unsure" : result.code, key);
}
