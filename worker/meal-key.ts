/** The name a meal is remembered by: letter case, spacing and an end mark don't make another meal. Null when nothing is left. */
export function mealKey(title: string | null | undefined): string | null {
  const key = (title ?? "").normalize("NFKC").toLowerCase().replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim().replace(/[\s.,;:!]+$/, "");
  return key ? key.slice(0, 200) : null;
}
