export const EXTRA_ITEMS = [
  {
    key: "mentoring",
    trimester: 1,
    label: "Mentoring",
    shortLabel: "MEN",
    adminLabel: "Mentoring",
    max: 50,
    accent: "#E879F9",
    glow: "rgba(232,121,249,0.45)",
  },
  {
    key: "aim",
    trimester: 1,
    label: "Applied Immersion in Management (AIM)",
    shortLabel: "AIM",
    adminLabel: "AIM",
    max: 100,
    accent: "#38BDF8",
    glow: "rgba(56,189,248,0.45)",
  },
  {
    key: "mentoring_t2",
    trimester: 2,
    label: "Mentoring",
    shortLabel: "MEN",
    adminLabel: "Mentoring",
    max: 50,
    accent: "#E879F9",
    glow: "rgba(232,121,249,0.45)",
  },
  {
    key: "scp",
    trimester: 2,
    label: "Social Concern Project",
    shortLabel: "SCP",
    adminLabel: "Social Concern Project",
    max: 100,
    accent: "#38BDF8",
    glow: "rgba(56,189,248,0.45)",
  },
] as const;

export type ExtraItem = (typeof EXTRA_ITEMS)[number];
export type ExtraKey = ExtraItem["key"];

export const EXTRA_MAX: Record<ExtraKey, number> = Object.fromEntries(
  EXTRA_ITEMS.map((item) => [item.key, item.max])
) as Record<ExtraKey, number>;

export const EXTRA_ITEM_BY_KEY: Record<ExtraKey, ExtraItem> = Object.fromEntries(
  EXTRA_ITEMS.map((item) => [item.key, item])
) as Record<ExtraKey, ExtraItem>;

export function isExtraKey(value: string): value is ExtraKey {
  return Object.prototype.hasOwnProperty.call(EXTRA_MAX, value);
}

export function createEmptyExtraMarksMap(): Record<ExtraKey, number | null> {
  const map = {} as Record<ExtraKey, number | null>;
  for (const item of EXTRA_ITEMS) {
    map[item.key] = null;
  }
  return map;
}

export function getExtraItemsForTrimester(trimester: number): readonly ExtraItem[] {
  return EXTRA_ITEMS.filter((item) => item.trimester === trimester);
}
