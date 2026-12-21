// The chess set's sounds (David, 2026-12-20: optional sounds for a move, a capture, check, checkmate, castling and
// the game's end). Made on the spot with Web Audio, no sound files: a short knock of wood on wood for a move, two
// for a capture or castling, a soft bell for check and a low chord for the end. The level follows the wall's own
// volume (Settings on the wall), and the chess Settings can turn them off.
let ctx = null;
let level = 1;
let on = true;

export function setSound(enabled) {
  on = !!enabled;
}
/** The wall's volume, 0 to 1. */
export function setLevel(v) {
  if (typeof v === "number" && Number.isFinite(v)) level = Math.max(0, Math.min(1, v));
}

function audio() {
  if (!ctx) {
    try {
      ctx = new AudioContext();
    } catch {
      return null;
    }
  }
  if (ctx.state === "suspended") void ctx.resume();
  return ctx;
}

/** One knock: filtered noise with a fast decay and a woody body tone. */
function knock(at, pitch = 1, gain = 0.6) {
  const a = audio();
  if (!a) return;
  const len = Math.floor(a.sampleRate * 0.09);
  const buf = a.createBuffer(1, len, a.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 6);
  const src = a.createBufferSource();
  src.buffer = buf;
  const bp = a.createBiquadFilter();
  bp.type = "bandpass";
  bp.frequency.value = 1400 * pitch;
  bp.Q.value = 1.4;
  const g = a.createGain();
  g.gain.value = gain * level;
  src.connect(bp).connect(g).connect(a.destination);
  const body = a.createOscillator();
  body.type = "sine";
  body.frequency.setValueAtTime(220 * pitch, at);
  body.frequency.exponentialRampToValueAtTime(140 * pitch, at + 0.08);
  const bg = a.createGain();
  bg.gain.setValueAtTime(0.35 * gain * level, at);
  bg.gain.exponentialRampToValueAtTime(0.0001, at + 0.1);
  body.connect(bg).connect(a.destination);
  src.start(at);
  body.start(at);
  body.stop(at + 0.12);
}

function tone(at, freq, dur, gain = 0.18, type = "sine") {
  const a = audio();
  if (!a) return;
  const o = a.createOscillator();
  o.type = type;
  o.frequency.value = freq;
  const g = a.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.exponentialRampToValueAtTime(gain * level, at + 0.02);
  g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  o.connect(g).connect(a.destination);
  o.start(at);
  o.stop(at + dur + 0.05);
}

/** kind: "move" | "capture" | "castle" | "check" | "mate" | "end" | "select" */
export function play(kind) {
  if (!on || level <= 0) return;
  const a = audio();
  if (!a) return;
  const t = a.currentTime + 0.01;
  switch (kind) {
    case "select": knock(t, 1.6, 0.18); break;
    case "move": knock(t, 1, 0.6); break;
    case "capture": knock(t, 0.9, 0.7); knock(t + 0.07, 1.15, 0.5); break;
    case "castle": knock(t, 1, 0.55); knock(t + 0.12, 0.92, 0.55); break;
    case "check": knock(t, 1, 0.55); tone(t + 0.05, 880, 0.5, 0.12); tone(t + 0.05, 1320, 0.4, 0.05); break;
    case "mate": knock(t, 0.9, 0.7); [392, 494, 587].forEach((f, i) => tone(t + 0.15 + i * 0.12, f, 1.4, 0.13, "triangle")); break;
    case "end": [523, 659, 784].forEach((f, i) => tone(t + i * 0.1, f, 1.1, 0.1, "triangle")); break;
    default: break;
  }
}
