/**
 * Words and checks for the phone pages (Set up, More), kept free of Worker imports so tests run them in Node.
 */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Jan 2" from YYYY-MM-DD, with ", 2027" when the year isn't this year's; the text unchanged when it isn't a date. */
export function shortDate(date: string, thisYear: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return date;
  const md = `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}`;
  return Number(m[1]) === thisYear ? md : `${md}, ${m[1]}`;
}

/**
 * The upload page's address, only when it is plain http to the home network: a private IPv4 address or a
 * .local name, with an optional port and nothing after the host but "/". Anything else hides the tile.
 */
export function uploadUrl(value: string | undefined): string | null {
  if (!value) return null;
  const m = /^http:\/\/([a-z0-9-]+\.local|\d{1,3}(?:\.\d{1,3}){3})(?::(\d{2,5}))?\/?$/i.exec(value.trim());
  if (!m) return null;
  const host = m[1] as string;
  if (/^\d/.test(host)) {
    const parts = host.split(".").map(Number);
    if (parts.some((n) => n > 255)) return null;
    const [a, b] = parts as [number, number];
    const lan = a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
    if (!lan) return null;
  }
  return `http://${host}${m[2] ? `:${m[2]}` : ""}/`;
}
