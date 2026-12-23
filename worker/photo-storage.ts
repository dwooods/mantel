/**
 * How full the photo bucket is, and when to stop (David, 2026-12-23: "we need to make sure we do not go over the free
 * size limit"). Cloudflare stores 10 GB free of charge across an account's buckets; both limits here are under that.
 *
 * - Everything in the bucket counts, whatever it is, by listing it. A list of a big bucket is slow, so the sum is kept
 *   (`settings/usage.json`), added to as photos are stored, and made afresh once it is an hour old. Two phones adding in
 *   the same moment can lose one addition until then: the gap up to 10 GB is there for that.
 * - Full-size photos stop first, so a NAS that is off for weeks can't take the room the small copies need.
 * - Reaching a limit refuses what is new. It never deletes anything.
 */
export const FREE_BYTES = 10e9;
export const STOP_ALL = 8.5e9;
export const STOP_ORIGINALS = 6e9;
const USAGE_KEY = "settings/usage.json";
const FRESH_MS = 3_600_000;

async function count(bucket: R2Bucket): Promise<number> {
  let bytes = 0;
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ cursor, limit: 1000 });
    for (const o of page.objects) bytes += o.size;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return bytes;
}

const save = (bucket: R2Bucket, bytes: number, at: number): Promise<unknown> =>
  bucket.put(USAGE_KEY, JSON.stringify({ bytes, at }), { httpMetadata: { contentType: "application/json" } });

async function kept(bucket: R2Bucket): Promise<{ bytes: number; at: number } | null> {
  const o = await bucket.get(USAGE_KEY);
  if (!o) return null;
  try {
    const v = JSON.parse(await o.text()) as { bytes?: unknown; at?: unknown } | null;
    return typeof v?.bytes === "number" && v.bytes >= 0 && typeof v.at === "number" ? { bytes: v.bytes, at: v.at } : null;
  } catch {
    return null;
  }
}

/** Bytes in the bucket. Throws when storage fails: a size that isn't known is never taken for room. */
export async function bytesStored(bucket: R2Bucket, now = Date.now()): Promise<number> {
  const k = await kept(bucket);
  if (k && now >= k.at && now - k.at < FRESH_MS) return k.bytes;
  const bytes = await count(bucket);
  await save(bucket, bytes, now);
  return bytes;
}

/** Adds to the kept sum (or takes away, after a delete). A failure only means the next count puts it right. */
export async function noteStored(bucket: R2Bucket, change: number): Promise<void> {
  try {
    const k = await kept(bucket);
    if (k) await save(bucket, Math.max(0, k.bytes + change), k.at);
  } catch {
    // counted again within the hour
  }
}

export const sizeWords = (bytes: number): string => (bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`);
