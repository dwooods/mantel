/** An added photo's name, which carries when it was added: made the same way by the wall (src/upload.ts) and here. */

/** The part of a name that sorts by when the photo was added. */
export const stampOf = (name: string): string => name.replace(/^[a-z]+-/, "");

/** `upload-20261223-140509-1a2b3c.jpg`, in the household's own time, as the wall names its photos. */
export function newPhotoName(now: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const p = (type: string): string => parts.find((x) => x.type === type)?.value ?? "";
  const hex = [...crypto.getRandomValues(new Uint8Array(3))].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `upload-${p("year")}${p("month")}${p("day")}-${p("hour")}${p("minute")}${p("second")}-${hex}.jpg`;
}
