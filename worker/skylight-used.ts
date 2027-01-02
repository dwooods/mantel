/**
 * The part of the library Mantel uses, and all the Skylight fallback has to stand in for (session.ts, own-calendar.ts,
 * own-meals.ts). The library can also write recipes, chores, lists, rewards, messages and photos (since 1.39.0); leaving those
 * out means code here can't call one until it is added on purpose.
 */
import type { Skylight as Library } from "@davidwoods/skylight-mcp";

export type Skylight = Pick<Library, "calendar" | "profiles" | "labels"> & {
  meals: Pick<Library["meals"], "sittings" | "recipes" | "categories" | "previewCreate" | "create" | "previewUpdate" | "update" | "previewDelete" | "delete">;
  chores: Pick<Library["chores"], "list">;
  lists: Pick<Library["lists"], "list" | "items">;
};
