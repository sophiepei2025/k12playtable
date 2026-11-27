/**
 * Public holidays for the US (federal + state) and Canada (federal + provinces/territories).
 *
 * Project-maintained, rule-based data: no external API at runtime. Every holiday is
 * computed from a rule (fixed date, nth weekday, Easter offset) so any year works.
 * State/provincial lists cover holidays that differ meaningfully for families; they are
 * not an exhaustive legal reference. `statutory: false` marks days that are listed but
 * not a general paid holiday in that region (e.g. Ontario Civic Holiday, Easter Monday).
 */

import { addDays } from "./planner.js";

export type Country = "US" | "CA";

export interface Holiday {
  id: string; // stable slug, e.g. "thanksgiving"
  date: string; // observed date, YYYY-MM-DD
  name: string;
  statutory: boolean;
  /** Set when the observed date was shifted off a weekend. */
  actualDate?: string;
}

// ---------- date helpers (UTC, string-based like planner.ts) ----------

const pad = (n: number) => String(n).padStart(2, "0");
export const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
/** 0 = Sunday … 6 = Saturday. */
export const weekday = (s: string) => new Date(`${s}T00:00:00Z`).getUTCDay();

/** nth (1-based) weekday of a month; n = -1 for the last one. */
export function nthWeekday(year: number, month: number, dow: number, n: number): string {
  if (n > 0) {
    const first = ymd(year, month, 1);
    const offset = (dow - weekday(first) + 7) % 7;
    return addDays(first, offset + (n - 1) * 7);
  }
  const last = addDays(month === 12 ? ymd(year + 1, 1, 1) : ymd(year, month + 1, 1), -1);
  return addDays(last, -((weekday(last) - dow + 7) % 7));
}

/** Last given weekday on or before a date (Victoria Day = Monday on or before May 24). */
function weekdayOnOrBefore(date: string, dow: number): string {
  return addDays(date, -((weekday(date) - dow + 7) % 7));
}

/** Gregorian Easter Sunday (anonymous / Meeus-Jones-Butcher algorithm). */
export function easterSunday(year: number): string {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return ymd(year, month, day);
}

/**
 * Weekend shifting:
 * - "us": Sat → Fri, Sun → Mon (US federal rule)
 * - "ca": Sat/Sun → Mon (common Canadian practice for New Year's / Christmas)
 * - "sun": Sun → Mon only (Canada Day, Fête nationale)
 */
type Observe = "us" | "ca" | "sun";
function observe(date: string, rule?: Observe): string {
  if (!rule) return date;
  const w = weekday(date);
  if (w === 0) return addDays(date, 1);
  if (w === 6 && rule === "us") return addDays(date, -1);
  if (w === 6 && rule === "ca") return addDays(date, 2);
  return date;
}

// ---------- rule tables ----------

interface Def {
  id: string;
  name: string | Record<string, string>; // per-region names allowed
  regions: "*" | string[];
  /** Regions where it is listed but not statutory ("*" = nowhere statutory). */
  nonStatutory?: "*" | string[];
  on: (y: number) => string;
  obs?: Observe;
}

const fixed = (m: number, d: number) => (y: number) => ymd(y, m, d);
const nth = (m: number, dow: number, n: number) => (y: number) => nthWeekday(y, m, dow, n);
const easter = (offset: number) => (y: number) => addDays(easterSunday(y), offset);
const MON = 1, TUE = 2, THU = 4, FRI = 5;

export const US_STATES = [
  "AL", "AK", "AZ", "AR", "CA", "CO", "CT", "DE", "DC", "FL", "GA", "HI", "ID", "IL", "IN", "IA", "KS", "KY", "LA", "ME", "MD",
  "MA", "MI", "MN", "MS", "MO", "MT", "NE", "NV", "NH", "NJ", "NM", "NY", "NC", "ND", "OH", "OK", "OR", "PA", "RI", "SC",
  "SD", "TN", "TX", "UT", "VT", "VA", "WA", "WV", "WI", "WY",
] as const;
export const CA_PROVINCES = ["AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT"] as const;

const US_DEFS: Def[] = [
  // Federal (5 U.S.C. 6103)
  { id: "new-years-day", name: "New Year's Day", regions: "*", on: fixed(1, 1), obs: "us" },
  { id: "mlk-day", name: "Martin Luther King Jr. Day", regions: "*", on: nth(1, MON, 3) },
  { id: "presidents-day", name: "Presidents' Day (Washington's Birthday)", regions: "*", on: nth(2, MON, 3) },
  { id: "memorial-day", name: "Memorial Day", regions: "*", on: nth(5, MON, -1) },
  { id: "juneteenth", name: "Juneteenth", regions: "*", on: fixed(6, 19), obs: "us" },
  { id: "independence-day", name: "Independence Day", regions: "*", on: fixed(7, 4), obs: "us" },
  { id: "labor-day", name: "Labor Day", regions: "*", on: nth(9, MON, 1) },
  { id: "columbus-day", name: "Columbus Day / Indigenous Peoples' Day", regions: "*", on: nth(10, MON, 2) },
  { id: "veterans-day", name: "Veterans Day", regions: "*", on: fixed(11, 11), obs: "us" },
  { id: "thanksgiving", name: "Thanksgiving", regions: "*", on: nth(11, THU, 4) },
  { id: "christmas", name: "Christmas Day", regions: "*", on: fixed(12, 25), obs: "us" },
  // State observances that differ meaningfully
  { id: "lincolns-birthday", name: "Lincoln's Birthday", regions: ["CT", "IL", "MO", "NY"], on: fixed(2, 12), obs: "us" },
  { id: "mardi-gras", name: "Mardi Gras", regions: ["LA"], on: easter(-47) },
  { id: "texas-independence-day", name: "Texas Independence Day", regions: ["TX"], on: fixed(3, 2) },
  { id: "casimir-pulaski-day", name: "Casimir Pulaski Day", regions: ["IL"], on: nth(3, MON, 1) },
  { id: "town-meeting-day", name: "Town Meeting Day", regions: ["VT"], on: nth(3, TUE, 1) },
  { id: "prince-kuhio-day", name: "Prince Jonah Kuhio Kalanianaole Day", regions: ["HI"], on: fixed(3, 26), obs: "us" },
  { id: "sewards-day", name: "Seward's Day", regions: ["AK"], on: nth(3, MON, -1) },
  { id: "cesar-chavez-day", name: "Cesar Chavez Day", regions: ["CA"], on: fixed(3, 31), obs: "us" },
  { id: "good-friday", name: "Good Friday", regions: ["CT", "DE", "HI", "IN", "KY", "LA", "NJ", "NC", "TN"], on: easter(-2) },
  { id: "dc-emancipation-day", name: "DC Emancipation Day", regions: ["DC"], on: fixed(4, 16), obs: "us" },
  { id: "patriots-day", name: "Patriots' Day", regions: ["MA", "ME"], on: nth(4, MON, 3) },
  { id: "san-jacinto-day", name: "San Jacinto Day", regions: ["TX"], on: fixed(4, 21) },
  { id: "arbor-day", name: "Arbor Day", regions: ["NE"], on: nth(4, FRI, -1) },
  { id: "kamehameha-day", name: "King Kamehameha I Day", regions: ["HI"], on: fixed(6, 11), obs: "us" },
  { id: "west-virginia-day", name: "West Virginia Day", regions: ["WV"], on: fixed(6, 20), obs: "us" },
  { id: "pioneer-day", name: "Pioneer Day", regions: ["UT"], on: fixed(7, 24), obs: "us" },
  { id: "bennington-battle-day", name: "Bennington Battle Day", regions: ["VT"], on: fixed(8, 16), obs: "us" },
  { id: "statehood-day", name: "Statehood Day", regions: ["HI"], on: nth(8, FRI, 3) },
  { id: "alaska-day", name: "Alaska Day", regions: ["AK"], on: fixed(10, 18), obs: "us" },
  { id: "nevada-day", name: "Nevada Day", regions: ["NV"], on: nth(10, FRI, -1) },
  {
    id: "day-after-thanksgiving", name: "Day after Thanksgiving",
    regions: ["CA", "DE", "FL", "IL", "IN", "IA", "KS", "KY", "ME", "MD", "MI", "MN", "NE", "NV", "NH", "NM", "NC", "OK", "PA", "SC", "TN", "TX", "WA", "WV", "WI"],
    on: (y) => addDays(nthWeekday(y, 11, THU, 4), 1),
  },
  { id: "christmas-eve", name: "Christmas Eve", regions: ["KY", "NC", "SC", "TX"], on: fixed(12, 24) },
  { id: "day-after-christmas", name: "Day after Christmas", regions: ["NC", "SC", "TX"], on: fixed(12, 26) },
];

const FAMILY_DAY_NAMES: Record<string, string> = {
  ON: "Family Day", AB: "Family Day", SK: "Family Day", NB: "Family Day", BC: "Family Day",
  MB: "Louis Riel Day", NS: "Heritage Day", PE: "Islander Day",
};
const AUG_CIVIC_NAMES: Record<string, string> = {
  ON: "Civic Holiday", BC: "British Columbia Day", AB: "Heritage Day", SK: "Saskatchewan Day", MB: "Terry Fox Day",
  NB: "New Brunswick Day", NS: "Natal Day", PE: "Civic Holiday", NT: "Civic Holiday", NU: "Civic Holiday",
};

const CA_DEFS: Def[] = [
  { id: "new-years-day", name: "New Year's Day", regions: "*", on: fixed(1, 1), obs: "ca" },
  { id: "family-day", name: FAMILY_DAY_NAMES, regions: Object.keys(FAMILY_DAY_NAMES), on: nth(2, MON, 3) },
  { id: "good-friday", name: "Good Friday", regions: "*", on: easter(-2) },
  { id: "easter-monday", name: "Easter Monday", regions: "*", nonStatutory: CA_PROVINCES.filter((p) => p !== "QC"), on: easter(1) },
  {
    id: "victoria-day", name: "Victoria Day", regions: CA_PROVINCES.filter((p) => p !== "QC"),
    nonStatutory: ["NB", "NL", "NS", "PE"], on: (y) => weekdayOnOrBefore(ymd(y, 5, 24), MON),
  },
  { id: "national-patriots-day", name: "National Patriots' Day", regions: ["QC"], on: (y) => weekdayOnOrBefore(ymd(y, 5, 24), MON) },
  { id: "national-indigenous-peoples-day", name: "National Indigenous Peoples Day", regions: ["NT", "YT"], on: fixed(6, 21) },
  { id: "fete-nationale", name: "Fête nationale du Québec", regions: ["QC"], on: fixed(6, 24), obs: "sun" },
  { id: "canada-day", name: "Canada Day", regions: "*", on: fixed(7, 1), obs: "sun" },
  { id: "nunavut-day", name: "Nunavut Day", regions: ["NU"], on: fixed(7, 9) },
  {
    id: "august-civic-holiday", name: AUG_CIVIC_NAMES, regions: Object.keys(AUG_CIVIC_NAMES),
    nonStatutory: ["ON", "AB", "MB", "NS", "PE"], on: nth(8, MON, 1),
  },
  { id: "discovery-day", name: "Discovery Day", regions: ["YT"], on: nth(8, MON, 3) },
  { id: "labour-day", name: "Labour Day", regions: "*", on: nth(9, MON, 1) },
  {
    id: "truth-and-reconciliation-day", name: "National Day for Truth and Reconciliation", regions: "*",
    nonStatutory: CA_PROVINCES.filter((p) => !["BC", "PE", "NT", "NU", "YT"].includes(p)), on: fixed(9, 30),
  },
  { id: "thanksgiving", name: "Thanksgiving", regions: "*", nonStatutory: ["NB", "NS", "PE", "NL"], on: nth(10, MON, 2) },
  { id: "remembrance-day", name: "Remembrance Day", regions: "*", nonStatutory: ["ON", "QC"], on: fixed(11, 11) },
  // Christmas / Boxing Day are computed as a pair below (substitute days must not collide).
];

/** Christmas + Boxing Day observed dates (Canada). */
function caChristmasPair(y: number): { christmas: string; boxing: string } {
  const xmas = ymd(y, 12, 25);
  switch (weekday(xmas)) {
    case 5: return { christmas: xmas, boxing: ymd(y, 12, 28) }; // Fri: Boxing Sat → Mon
    case 6: return { christmas: ymd(y, 12, 27), boxing: ymd(y, 12, 28) }; // Sat/Sun → Mon/Tue
    case 0: return { christmas: ymd(y, 12, 27), boxing: ymd(y, 12, 26) }; // Sun: Boxing Mon, Christmas Tue
    default: return { christmas: xmas, boxing: ymd(y, 12, 26) };
  }
}

const inList = (list: "*" | readonly string[] | undefined, region: string) => list === "*" || (list?.includes(region) ?? false);

/** All holidays for one calendar year (by rule date; observed dates may fall in an adjacent year). */
export function holidaysForYear(country: Country, region: string, year: number): Holiday[] {
  const r = region.toUpperCase();
  const out: Holiday[] = [];
  for (const def of country === "US" ? US_DEFS : CA_DEFS) {
    if (def.regions !== "*" && !def.regions.includes(r)) continue;
    const actual = def.on(year);
    const date = observe(actual, def.obs);
    const name = typeof def.name === "string" ? def.name : def.name[r];
    out.push({ id: def.id, date, name, statutory: !inList(def.nonStatutory, r), ...(date !== actual ? { actualDate: actual } : {}) });
  }
  if (country === "CA") {
    const { christmas, boxing } = caChristmasPair(year);
    out.push({ id: "christmas", date: christmas, name: "Christmas Day", statutory: true, ...(christmas !== ymd(year, 12, 25) ? { actualDate: ymd(year, 12, 25) } : {}) });
    out.push({ id: "boxing-day", date: boxing, name: "Boxing Day", statutory: r === "ON", ...(boxing !== ymd(year, 12, 26) ? { actualDate: ymd(year, 12, 26) } : {}) });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}

/** Holidays whose observed date falls within [from, to] (inclusive). */
export function getHolidays(country: Country, region: string, from: string, to: string): Holiday[] {
  const y0 = Number(from.slice(0, 4)) - 1, y1 = Number(to.slice(0, 4)) + 1;
  const out: Holiday[] = [];
  for (let y = y0; y <= y1; y++) out.push(...holidaysForYear(country, region, y).filter((h) => h.date >= from && h.date <= to));
  return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
}
