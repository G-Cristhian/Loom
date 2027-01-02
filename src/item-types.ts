export const ITEM_TYPE_IDS = ["code", "academic", "research", "writing", "other"] as const;
export type ItemType = (typeof ITEM_TYPE_IDS)[number];

export function isItemType(value: unknown): value is ItemType {
  return typeof value === "string" && ITEM_TYPE_IDS.some((id) => id === value);
}
