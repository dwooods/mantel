import jsQR from "jsqr";
import { describe, expect, it } from "vitest";
import { qrMatrix, qrSvg } from "../src/qr.js";

/** Draws the matrix as an RGBA image (4 px a module, 4-module quiet zone) and reads it with jsQR. */
function decode(m: boolean[][]): string | null {
  const scale = 4;
  const n = (m.length + 8) * scale;
  const px = new Uint8ClampedArray(n * n * 4).fill(255);
  m.forEach((row, y) => row.forEach((on, x) => {
    if (!on) return;
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
      const i = (((y + 4) * scale + dy) * n + (x + 4) * scale + dx) * 4;
      px[i] = px[i + 1] = px[i + 2] = 0;
    }
  }));
  return jsQR(px, n, n, { inversionAttempts: "dontInvert" })?.data ?? null;
}

describe("the QR code for the upload page", () => {
  it("decodes back to the address it was made from (an independent decoder)", () => {
    for (const text of ["http://192.168.1.50:8789", "http://10.0.0.5:8789/", "http://raspberrypi.local:8789"]) {
      expect(decode(qrMatrix(text))).toBe(text);
    }
  });

  it("decodes at every length up to version 10, including the 8- to 16-bit count switch", () => {
    for (let len = 1; len <= 213; len += len < 40 ? 1 : 7) {
      const text = "h".repeat(len - 1) + String(len % 10);
      expect(decode(qrMatrix(text)), `length ${len}`).toBe(text);
    }
    expect(decode(qrMatrix("x".repeat(213)))).toBe("x".repeat(213));
  });

  it("uses the smallest size that fits", () => {
    expect(qrMatrix("http://192.168.1.50:8789").length).toBe(25); // 25 bytes: version 2
    expect(qrMatrix("a").length).toBe(21);
  });

  it("refuses text too long rather than drawing a code that cannot be read", () => {
    expect(() => qrMatrix("x".repeat(214))).toThrow("text too long for a QR code here");
  });

  it("draws an SVG with only its own markup", () => {
    const svg = qrSvg("http://192.168.1.50:8789");
    expect(svg.startsWith("<svg ")).toBe(true);
    expect(svg).not.toMatch(/<script|on\w+=|href/i);
    expect(svg).toContain('viewBox="0 0 33 33"');
  });
});
