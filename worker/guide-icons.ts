// The house guide's icons on their own, with no imports, so the Pi's tests can hold Mantel's copy (public/panel-render.mjs)
// against this one. Keys are stored: never rename one.
export const GUIDE_ICONS = [
  { key: "note", emoji: "\u{1F4DD}", name: "Note" },
  { key: "dog", emoji: "\u{1F436}", name: "Dog" },
  { key: "cat", emoji: "\u{1F431}", name: "Cat" },
  { key: "fish", emoji: "\u{1F41F}", name: "Fish" },
  { key: "food", emoji: "\u{1F963}", name: "Food" },
  { key: "medicine", emoji: "\u{1F48A}", name: "Medicine" },
  { key: "trash", emoji: "\u{1F5D1}\uFE0F", name: "Trash" },
  { key: "recycling", emoji: "\u267B\uFE0F", name: "Recycling" },
  { key: "package", emoji: "\u{1F4E6}", name: "Package" },
  { key: "mail", emoji: "\u{1F4EC}", name: "Mail" },
  { key: "plants", emoji: "\u{1FAB4}", name: "Plants" },
  { key: "keys", emoji: "\u{1F511}", name: "Keys" },
  { key: "phone", emoji: "\u{1F4DE}", name: "Phone numbers" },
  { key: "bed", emoji: "\u{1F6CF}\uFE0F", name: "Bedtime" },
  { key: "car", emoji: "\u{1F697}", name: "Car" },
  { key: "house", emoji: "\u{1F3E0}", name: "House" },
] as const;
export type GuideIcon = (typeof GUIDE_ICONS)[number]["key"];
