const HIDDEN = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069]/g;

/** One line of family-typed text, cleaned: hidden and direction characters dropped, spaces collapsed. Null when empty or too long. */
export function cleanLine(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(HIDDEN, " ").replace(/\s+/g, " ").trim();
  if (s.length === 0 || Array.from(s).length > max) return null;
  return s;
}
