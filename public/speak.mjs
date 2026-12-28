/**
 * Listening for Speak on the Add event form (David, 2026-12-28). The mic is opened by a tap on Speak and closed by Done,
 * Back, the end of what was said, or 15 seconds, whichever comes first; it is never open otherwise. The sound is kept in
 * memory only, and handed over once as a small WAV: 16,000 samples a second, one channel, 16 bits.
 */
export const RATE = 16_000;
export const MAX_SECONDS = 15;
const PIECE_MS = 100;
/** This long with no voice after one was heard is the end. Long enough to think of the day. */
const END_MS = 1800;
/** Nobody has said anything: stop, and send nothing. */
const NOTHING_MS = 8000;
/** A cough or a plate is shorter. */
const VOICE_MS = 300;
/** Quieter than this is never a voice. */
const LEAST = 0.003;

/** How loud a piece is, from 0 to 1 (root mean square). */
export function loudness(piece) {
  let sum = 0;
  for (const x of piece) sum += x * x;
  return piece.length ? Math.sqrt(sum / piece.length) : 0;
}

/**
 * Tells when the talking is over. A kitchen is not silent and the mic hisses, so a voice is what stands well above the
 * quietest moment of the last two seconds. Fed one loudness per piece; answers null (go on), "done" or "nothing".
 */
export function endOfSpeech() {
  const recent = [];
  let voice = 0;
  let quiet = 0;
  let total = 0;
  return (level) => {
    total += PIECE_MS;
    // A mic that is just opening gives exact zeros, which say nothing about the room.
    if (level > 0) recent.push(level);
    if (recent.length > 20) recent.shift();
    const floor = recent.length ? Math.min(...recent) : 0;
    if (level > Math.max(LEAST, floor * 2.5)) {
      voice += PIECE_MS;
      quiet = 0;
    } else quiet += PIECE_MS;
    if (voice >= VOICE_MS && quiet >= END_MS) return "done";
    if (total >= MAX_SECONDS * 1000) return voice >= VOICE_MS ? "done" : "nothing";
    return voice < VOICE_MS && total >= NOTHING_MS ? "nothing" : null;
  };
}

/** The pieces as one WAV file's bytes, never more than 15 seconds of them. */
export function toWav(pieces) {
  const length = Math.min(pieces.reduce((n, p) => n + p.length, 0), MAX_SECONDS * RATE);
  const bytes = new Uint8Array(44 + length * 2);
  const v = new DataView(bytes.buffer);
  const tag = (at, s) => { for (let i = 0; i < 4; i++) v.setUint8(at + i, s.charCodeAt(i)); };
  tag(0, "RIFF"); v.setUint32(4, 36 + length * 2, true); tag(8, "WAVE");
  tag(12, "fmt "); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, "data"); v.setUint32(40, length * 2, true);
  let at = 0;
  for (const p of pieces) for (const x of p) {
    if (at === length) return bytes;
    v.setInt16(44 + at * 2, Math.round(Math.max(-1, Math.min(1, x)) * 32767), true);
    at++;
  }
  return bytes;
}

/** Whether this screen has a mic. The Pi has none, so it never shows Speak. */
export async function hasMic() {
  try {
    return (await navigator.mediaDevices.enumerateDevices()).some((d) => d.kind === "audioinput");
  } catch {
    return false;
  }
}

/**
 * Open the mic and listen. `onLevel(loudness)` comes ten times a second and answers false to stop at once, with nothing
 * kept. `onEnd` comes once: the WAV's bytes, or "nothing" (nobody spoke), "no_mic" (it could not be opened) or
 * "cancelled". The result's done() ends it as if the talking had stopped, and cancel() throws the sound away.
 */
export function listen({ onLevel, onEnd }) {
  const pieces = [];
  const ending = endOfSpeech();
  let stream = null;
  let ctx = null;
  let over = false;
  const close = () => {
    if (stream) for (const t of stream.getTracks()) t.stop();
    if (ctx) void ctx.close().catch(() => {});
  };
  const end = (what) => {
    if (over) return;
    over = true;
    clearTimeout(limit);
    close();
    onEnd(what === "done" ? (pieces.length ? toWav(pieces) : "nothing") : what);
    pieces.length = 0;
  };
  // Held to by the clock as well, should the pieces stop coming.
  const limit = setTimeout(() => end(pieces.length ? "done" : "no_mic"), (MAX_SECONDS + 2) * 1000);
  void (async () => {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
      if (over) return close();
      ctx = new AudioContext({ sampleRate: RATE });
      await ctx.audioWorklet.addModule("/speak-worklet.js");
      if (over) return close();
      const node = new AudioWorkletNode(ctx, "speak-pieces", { numberOfOutputs: 0 });
      node.port.onmessage = (e) => {
        if (over) return;
        pieces.push(e.data);
        const level = loudness(e.data);
        if (onLevel(level) === false) return end("cancelled");
        const now = ending(level);
        if (now) end(now);
      };
      ctx.createMediaStreamSource(stream).connect(node);
      if (ctx.state === "suspended") await ctx.resume();
    } catch {
      end("no_mic");
    }
  })();
  return { done: () => end("done"), cancel: () => end("cancelled") };
}
