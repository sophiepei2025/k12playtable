import type { Activity } from "./schema.js";

/**
 * Homepage highlights (PRD F7): big-company name wall and the "free at home"
 * number. Text names only, no logos. Both are gated on the data, not on hope.
 */

/**
 * Title → brand, used only when organizer.name is empty. Every pattern here
 * matches a brand that appears in a high-school record title in
 * data/activities.json (checked 2026-11-27). Unlisted titles are not guessed.
 */
export const KNOWN_BRANDS: Array<[RegExp, string]> = [
  [/\bgoogle\b/i, "Google"],
  [/\bmicrosoft\b/i, "Microsoft"],
  [/\bamazon\b/i, "Amazon"],
  [/\bmeta\b/i, "Meta"],
  [/\bapple\b/i, "Apple"],
  [/\bibm\b/i, "IBM"],
  [/\bintel\b/i, "Intel"],
  [/\bcisco\b/i, "Cisco"],
  [/\bsamsung\b/i, "Samsung"],
  [/\bsony\b/i, "Sony"],
  [/\btoshiba\b/i, "Toshiba"],
  [/\bshopify\b/i, "Shopify"],
  [/\broblox\b/i, "Roblox"],
  [/\bsnap\b/i, "Snap"],
  [/\bbank of america\b/i, "Bank of America"],
  [/\bbloomberg\b/i, "Bloomberg"],
  [/\bjane street\b/i, "Jane Street"],
  [/\bprudential\b/i, "Prudential"],
  [/\brbc\b/i, "RBC"],
  [/\bTD\b/, "TD"],
  [/\bboeing\b/i, "Boeing"],
  [/\blockheed martin\b/i, "Lockheed Martin"],
  [/\bnorthrop grumman\b/i, "Northrop Grumman"],
  [/\bford\b/i, "Ford"],
  [/\bshell\b/i, "Shell"],
  [/\bmcdonald'?s\b/i, "McDonald's"],
  [/\bchick-fil-a\b/i, "Chick-fil-A"],
  [/\bvans\b/i, "Vans"],
  [/\bnational geographic\b/i, "National Geographic"],
  [/\bnew york times\b/i, "The New York Times"],
  [/\bscholastic\b/i, "Scholastic"],
];

/** PRD F7: big company, open to high school, active. */
export function isWallEligible(a: Activity): boolean {
  return a.organizer.is_big_company && a.audience.includes("high_school") && a.status === "active";
}

/** organizer.name first, then the explicit brand map; null when neither applies. */
export function brandOf(a: Activity): string | null {
  const n = a.organizer.name?.trim();
  if (n) return n;
  for (const [re, brand] of KNOWN_BRANDS) if (re.test(a.name)) return brand;
  return null;
}

/** Name wall: each name maps to ≥1 qualifying record; sorted by count, then name. */
export function bigCompanyWall(list: Activity[]): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const a of list) {
    if (!isWallEligible(a)) continue;
    const b = brandOf(a);
    if (b) counts.set(b, (counts.get(b) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((x, y) => y.count - x.count || x.name.localeCompare(y.name));
}

/** Minimum verified free online programs before the number may go on the homepage. */
export const FREE_AT_HOME_MIN = 10;

export function isFreeAtHome(a: Activity): boolean {
  return a.fee_type === "free" && a.environment === "online" && a.status !== "discontinued";
}

/** Verification evidence for the free claim: fee_type (or cost) listed in verified_fields with a last_verified date. */
export function hasFreeEvidence(a: Activity): boolean {
  return !!a.last_verified && (a.verified_fields.includes("fee_type") || a.verified_fields.includes("cost"));
}

export function freeAtHomeCount(list: Activity[]): { count: number; showOnHomepage: boolean } {
  const hits = list.filter(isFreeAtHome);
  return { count: hits.length, showOnHomepage: hits.length >= FREE_AT_HOME_MIN && hits.every(hasFreeEvidence) };
}
