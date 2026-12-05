/**
 * Texts to the wall: reading a forwarded Google Voice email (worker/texts-mail.ts), pure functions in Node.
 * The fixture is built from Google's known shape, not a real sample yet.
 */
import { describe, expect, it } from "vitest";
import { authVerdict, isForwarder, MAX_TEXT, normalizeNumber, parseSenders, readText, textedWords, textsConfig, voiceSender, type TextsConfig } from "../worker/texts-mail";
import { ENVELOPE_FROM, FORWARDER, MAILBOX, SENDERS, voiceEmail } from "./fixtures/voice-email";

const config = textsConfig({ TEXTS_MAILBOX: MAILBOX, TEXTS_FORWARDER: FORWARDER, TEXTS_SENDERS: SENDERS }) as TextsConfig;
const envelope = (raw: string, over: Partial<{ to: string; from: string }> = {}) => ({ to: MAILBOX, from: ENVELOPE_FROM, rawSize: raw.length, ...over });
const read = (raw: string, over: Partial<{ to: string; from: string }> = {}) => readText(config, envelope(raw, over), () => raw);

describe("settings", () => {
  it("needs all three, well formed, or nothing is accepted", () => {
    expect(config).not.toBeNull();
    expect(textsConfig({ TEXTS_MAILBOX: MAILBOX, TEXTS_FORWARDER: FORWARDER })).toBeNull();
    expect(textsConfig({ TEXTS_MAILBOX: "not an address", TEXTS_FORWARDER: FORWARDER, TEXTS_SENDERS: SENDERS })).toBeNull();
    expect(textsConfig({ TEXTS_MAILBOX: MAILBOX, TEXTS_FORWARDER: FORWARDER, TEXTS_SENDERS: "+15555550100" })).toBeNull();
    // The template's placeholder number is too short to be one, so a copied template accepts nothing.
    expect(textsConfig({ TEXTS_MAILBOX: "wall@example.com", TEXTS_FORWARDER: "your.name@gmail.com", TEXTS_SENDERS: "+15550100=Name" })).toBeNull();
  });

  it("reads the sender list in any written form of a number", () => {
    expect(parseSenders("(555) 555-0100=Mom; +1 555 555 0101 = Alex")).toEqual(new Map([["+15555550100", "Mom"], ["+15555550101", "Alex"]]));
    expect(parseSenders("+15555550100=<b>")).toBeNull();
    expect(normalizeNumber("555-0100")).toBeNull();
  });
});

describe("one forwarded text", () => {
  it("is accepted with the listed name and only the texted words", () => {
    expect(read(voiceEmail())).toEqual({ ok: true, from: "Mom", text: "Home at 6, start the oven please", auth: "pass" });
  });

  it("keeps emoji and accents through each transfer encoding", () => {
    const words = "Café at 6 🍕 — ok?";
    for (const encoding of ["quoted-printable", "base64", "8bit"] as const) {
      const v = read(voiceEmail({ words, encoding }));
      expect(v, encoding).toMatchObject({ ok: true, text: words });
    }
  });

  it("returns markup as plain text (escaping is the screen's job) and keeps links as text", () => {
    const v = read(voiceEmail({ words: '<img src=x onerror=alert(1)> see https://example.com/a' }));
    expect(v).toMatchObject({ ok: true, text: '<img src=x onerror=alert(1)> see https://example.com/a' });
  });

  it("cuts long texts and drops control and direction-changing characters", () => {
    const v = read(voiceEmail({ words: `a‮b\u0007c ${"x".repeat(500)}` }));
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.text.startsWith("abc x")).toBe(true);
      expect(Array.from(v.text).length).toBe(MAX_TEXT);
      expect(v.text.endsWith("…")).toBe(true);
    }
  });
});

describe("what is dropped", () => {
  it("mail to another address on the domain", () => {
    expect(read(voiceEmail(), { to: "someone@example.com" })).toEqual({ ok: false, reason: "wrong_mailbox" });
  });

  it("mail that did not come through the forwarding Gmail", () => {
    expect(read(voiceEmail(), { from: "stranger@example.net" })).toEqual({ ok: false, reason: "not_forwarder" });
    expect(read(voiceEmail(), { from: "your.name.evil@gmail.com" })).toEqual({ ok: false, reason: "not_forwarder" });
    expect(isForwarder("your.name+caf_=wall=example.com@gmail.com", FORWARDER)).toBe(true);
    expect(isForwarder("your.name+other@gmail.com", FORWARDER)).toBe(false);
  });

  it("anything the Gmail forwards that is not a Google Voice text", () => {
    expect(read(voiceEmail({ from: "Newsletter <news@example.com>" }))).toEqual({ ok: false, reason: "not_voice" });
    expect(read(voiceEmail({ from: '"x" <15555550199.15555550100.q@txt.voice.google.com.evil.example>' }))).toEqual({ ok: false, reason: "not_voice" });
    // The household's own Voice number in the texter's place is not a listed sender.
    expect(read(voiceEmail({ from: '"x" <15555550100.15555550199.q@txt.voice.google.com>' }))).toEqual({ ok: false, reason: "not_listed" });
  });

  it("a text from a number not on the list", () => {
    expect(read(voiceEmail({ sender: "15555550177" }))).toEqual({ ok: false, reason: "not_listed" });
    // The Voice number comes first and the texter second; the first part is never taken for the sender.
    expect(voiceSender('"x" <15555550199.15555550101.q@txt.voice.google.com>')).toBe("+15555550101");
    expect(voiceSender('"x" <15555550100.q@txt.voice.google.com>')).toBeNull();
  });

  it("a message whose authentication results show DMARC failing", () => {
    expect(read(voiceEmail({ auth: ["mx.google.com; dkim=fail; dmarc=fail header.from=txt.voice.google.com"] }))).toEqual({ ok: false, reason: "auth_failed" });
    // A broken extra signature alone is not a failure, and no results at all is accepted on the other checks.
    expect(authVerdict(["x; dkim=fail header.d=example.net", "y; dkim=pass header.d=google.com"])).toBe("pass");
    expect(read(voiceEmail({ auth: [] }))).toMatchObject({ ok: true, auth: "none" });
  });

  it("an email with no words left once Google's wrapper is removed", () => {
    expect(read(voiceEmail({ words: "   " }))).toEqual({ ok: false, reason: "no_words" });
    expect(textedWords("YOUR ACCOUNT <x>")).toBe("");
    expect(textedWords("Google Voice\nTest\nTo respond to this text message, reply to this email or visit Google Voice.")).toBe("Test");
  });

  it("anything at all when the settings are missing", () => {
    expect(readText(null, envelope("x"), () => voiceEmail())).toEqual({ ok: false, reason: "not_configured" });
  });
});
