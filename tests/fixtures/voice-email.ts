/**
 * A Google Voice text email as it reaches the wall's mailbox after a Gmail filter forwards it.
 * Shaped after David's first real one (2026-12-03, Gmail's view: From "Name (SMS)" <VOICE.SENDER.code@...>, a
 * "Google Voice" line, the words, then "To respond to this text message..."); placeholders only. The raw
 * source ("Show original") is still to come: the MIME layout and headers below are assumed.
 */
export const MAILBOX = "wall@example.com";
export const FORWARDER = "your.name@gmail.com";
export const ENVELOPE_FROM = "your.name+caf_=wall=example.com@gmail.com";
export const SENDERS = "+15555550100=Mom;+15555550101=Alex";

const latin1 = (text: string): string => Array.from(new TextEncoder().encode(text), (b) => String.fromCharCode(b)).join("");

export interface VoiceOptions {
  sender?: string;
  from?: string;
  words?: string;
  encoding?: "quoted-printable" | "base64" | "8bit";
  auth?: string[];
}

function encode(text: string, encoding: VoiceOptions["encoding"]): string {
  const bytes = new TextEncoder().encode(text);
  if (encoding === "base64") return Buffer.from(bytes).toString("base64").replace(/.{76}/g, "$&\r\n");
  if (encoding === "8bit") return latin1(text);
  let out = "";
  for (const b of bytes) out += b === 10 || (b >= 32 && b < 127 && b !== 61) ? String.fromCharCode(b) : `=${b.toString(16).toUpperCase().padStart(2, "0")}`;
  return out.replace(/\n/g, "\r\n");
}

/** One forwarded Google Voice text email, as a latin1 string (one char per byte). */
export function voiceEmail(opts: VoiceOptions = {}): string {
  const sender = opts.sender ?? "15555550100";
  const words = opts.words ?? "Home at 6, start the oven please";
  const encoding = opts.encoding ?? "quoted-printable";
  const plain = `<https://voice.google.com>\nGoogle Voice\n${words}\nTo respond to this text message, reply to this email or visit Google Voice.\nYOUR ACCOUNT <https://voice.google.com> HELP CENTER <https://support.google.com/voice#topic=1707989> HELP FORUM <https://productforums.google.com/forum/#!forum/voice>\nThis email was sent to you because you indicated that you'd like to receive email notifications for text messages.\nGoogle LLC\n1600 Amphitheatre Pkwy\nMountain View CA 94043 USA\n`;
  const html = `<html><body><p>${words}</p><p>YOUR ACCOUNT</p></body></html>`;
  const auth = opts.auth ?? ["mx.google.com;\r\n       dkim=pass header.i=@txt.voice.google.com header.s=20230601 header.b=abc;\r\n       spf=pass smtp.mailfrom=voice-noreply@google.com;\r\n       dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=txt.voice.google.com"];
  const head = [
    ...auth.map((a) => `Authentication-Results: ${a}`),
    "X-Forwarded-To: wall@example.com",
    "X-Forwarded-For: your.name@gmail.com wall@example.com",
    `From: ${opts.from ?? `"Mom (SMS)" <15555550199.${sender}.AbCdEfGhIj@txt.voice.google.com>`}`,
    "To: your.name@gmail.com",
    "Subject: New text message from (555) 555-0100",
    "Date: Thu, 03 Dec 2026 19:15:00 -0800",
    "MIME-Version: 1.0",
    'Content-Type: multipart/alternative; boundary="000000000000b0undary"',
  ];
  const body = [
    "--000000000000b0undary",
    'Content-Type: text/plain; charset="UTF-8"',
    `Content-Transfer-Encoding: ${encoding}`,
    "",
    encode(plain, encoding),
    "--000000000000b0undary",
    'Content-Type: text/html; charset="UTF-8"',
    "Content-Transfer-Encoding: quoted-printable",
    "",
    encode(html, "quoted-printable"),
    "--000000000000b0undary--",
    "",
  ];
  return [...head, "", ...body].join("\r\n");
}
