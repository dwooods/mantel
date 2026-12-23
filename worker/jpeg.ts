/**
 * What a phone's photo must be before it is kept (photos.ts): one whole JPEG of a sensible size, with nothing in it but
 * the picture. A phone writes where and when a photo was taken into the file; the page's script already draws the
 * picture afresh, which leaves that behind, and this takes out anything that is still there, whoever sent it.
 *
 * It walks the file's segments up to the picture data. Kept: the picture's own tables, JFIF, Adobe's colour mark and a
 * colour profile. Dropped: Exif and XMP (place, time, camera), comments, and every other application segment.
 */
export interface CleanJpeg {
  bytes: Uint8Array;
  width: number;
  height: number;
}

const ICC = [0x49, 0x43, 0x43, 0x5f, 0x50, 0x52, 0x4f, 0x46, 0x49, 0x4c, 0x45, 0]; // "ICC_PROFILE\0"
const isFrame = (m: number): boolean => m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;

/** The cleaned photo, or null when the bytes are not one whole JPEG. */
export function cleanJpeg(b: Uint8Array): CleanJpeg | null {
  const n = b.byteLength;
  if (n < 20 || b[0] !== 0xff || b[1] !== 0xd8 || b[n - 2] !== 0xff || b[n - 1] !== 0xd9) return null;
  const parts: Uint8Array[] = [b.subarray(0, 2)];
  let width = 0;
  let height = 0;
  let i = 2;
  while (i + 4 <= n) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1]!;
    if (m === 0xff) {
      i += 1; // padding before a marker
      continue;
    }
    const length = (b[i + 2]! << 8) | b[i + 3]!;
    const end = i + 2 + length;
    if (m < 0xc0 || (m >= 0xd0 && m <= 0xd9) || length < 2 || end > n) return null;
    if (m === 0xda) {
      if (!width || !height) return null;
      parts.push(b.subarray(i));
      const bytes = new Uint8Array(parts.reduce((sum, p) => sum + p.byteLength, 0));
      let at = 0;
      for (const p of parts) {
        bytes.set(p, at);
        at += p.byteLength;
      }
      return { bytes, width, height };
    }
    if (isFrame(m)) {
      if (length < 8) return null;
      height = (b[i + 5]! << 8) | b[i + 6]!;
      width = (b[i + 7]! << 8) | b[i + 8]!;
    }
    const app = m >= 0xe0 && m <= 0xef;
    const keep = app ? m === 0xe0 || m === 0xee || (m === 0xe2 && ICC.every((c, k) => b[i + 4 + k] === c)) : m !== 0xfe;
    if (keep) parts.push(b.subarray(i, end));
    i = end;
  }
  return null;
}
