/**
 * Free-text school / board name → Ontario school board (v1 covers 12 GTA + Waterloo boards).
 *
 * confidence:
 * - "exact": the input names the board itself (acronym or full name).
 * - "board": the board is inferred from a city/area hint (plus Catholic keywords). The UI
 *   should say "We assumed <board>" — it is never a silent guess.
 * Returns null when unsure, outside covered regions, or when the school runs its own
 * calendar (see findExcludedSchool).
 */

import boardsJson from "../../data/calendars/ontario_boards_2026-27.json" with { type: "json" };

export interface DatedField { date: string; certainty?: "official" | "estimated" | "unverified"; label?: string }
export interface BoardPanel { first_day: DatedField; last_day: DatedField; pa_days: DatedField[]; board_holidays?: DatedField[] }
export interface BoardCalendar {
  id: string; acronym: string; name: string; type: "public" | "catholic"; area: string; source: string;
  default_certainty?: "official" | "estimated" | "unverified";
  panels: { elementary: BoardPanel; secondary: BoardPanel };
  winter_break: { start: string; end: string };
  march_break: { start: string; end: string };
  excluded_schools: { name: string; calendar: string }[];
  notes: string[];
}
export interface BoardCalendarFile {
  schema: "recess.board-calendar.v1"; region: string; country: "CA"; school_year: string; verified_on: string;
  province_wide: {
    first_day: string; common_pa_days: string[];
    school_holidays: { date: string; label: string }[];
    winter_break: { start: string; end: string }; march_break: { start: string; end: string };
  };
  boards: BoardCalendar[];
}

export const ONTARIO_BOARDS = boardsJson as unknown as BoardCalendarFile;

export type SchoolMatch = { boardId: string; boardName: string; confidence: "exact" | "board" };

/** City / area → board area key. Order matters: multi-word names first. */
const AREA_ALIASES: [string, string][] = [
  ["north york", "toronto"], ["east york", "toronto"], ["york mills", "toronto"], ["toronto", "toronto"], ["scarborough", "toronto"],
  ["etobicoke", "toronto"],
  ["york region", "york"], ["richmond hill", "york"], ["markham", "york"], ["vaughan", "york"], ["thornhill", "york"], ["newmarket", "york"],
  ["aurora", "york"], ["stouffville", "york"], ["king city", "york"], ["woodbridge", "york"], ["maple", "york"], ["unionville", "york"],
  ["east gwillimbury", "york"], ["georgina", "york"], ["keswick", "york"],
  ["peel", "peel"], ["mississauga", "peel"], ["brampton", "peel"], ["caledon", "peel"],
  ["halton", "halton"], ["oakville", "halton"], ["burlington", "halton"], ["milton", "halton"], ["halton hills", "halton"], ["georgetown", "halton"],
  ["durham", "durham"], ["oshawa", "durham"], ["whitby", "durham"], ["ajax", "durham"], ["pickering", "durham"], ["clarington", "durham"],
  ["bowmanville", "durham"], ["courtice", "durham"], ["uxbridge", "durham"],
  ["waterloo region", "waterloo"], ["kitchener", "waterloo"], ["waterloo", "waterloo"], ["cambridge", "waterloo"], ["elmira", "waterloo"],
];

/** Keywords that mark a Catholic school name. "st" only counts as a standalone word ("St. Joan", not "Stouffville"). */
const CATHOLIC_PATTERNS = [
  /\bcatholic\b/, /\bst\b/, /\bste\b/, /\bsaint\b/, /\bour lady\b/, /\bholy\b/, /\bsacred heart\b/, /\bblessed\b/, /\bmother teresa\b/,
  /\bcardinal\b/, /\bfather\b/, /\bnotre dame\b/, /\bimmaculate\b/, /\bpope\b/, /\bmonsignor\b/, /\bbishop\b/, /\bmadonna\b/,
];

const norm = (s: string) =>
  ` ${s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, " ").trim()} `;
const has = (text: string, phrase: string) => text.includes(` ${phrase} `);

const SUFFIX_FORMS: Record<string, string[]> = {
  ps: ["ps", "public school", "public", "elementary school", "elementary"],
  hs: ["hs", "high school", "high"],
  ss: ["ss", "secondary school", "secondary"],
  dhs: ["dhs", "district high school", "district hs", "high school", "high"],
};
const areaOf = (t: string) => AREA_ALIASES.find(([alias]) => has(t, alias))?.[1];

/**
 * A school in a covered board that runs a balanced / modified / early-start calendar.
 * Requires the distinctive name plus its school type ("Markville SS" / "Markville Secondary School"),
 * and ignores it when the input names a different area (Toronto also has a "Winchester PS").
 */
export function findExcludedSchool(input: string): { boardId: string; school: string; calendar: string } | null {
  const t = norm(input);
  const area = areaOf(t);
  for (const b of ONTARIO_BOARDS.boards) {
    if (area && area !== b.area) continue;
    for (const s of b.excluded_schools) {
      const m = norm(s.name).trim().match(/^(.*) (ps|hs|ss|dhs)$/);
      if (!m) continue;
      if (SUFFIX_FORMS[m[2]].some((suf) => has(t, `${m[1]} ${suf}`))) return { boardId: b.id, school: s.name, calendar: s.calendar };
    }
  }
  return null;
}

export function matchSchool(input: string, region: string): SchoolMatch | null {
  if (region.toUpperCase() !== ONTARIO_BOARDS.region || !input?.trim()) return null;
  const boards = ONTARIO_BOARDS.boards;
  const t = norm(input);
  const pick = (b: BoardCalendar, confidence: SchoolMatch["confidence"]): SchoolMatch => ({ boardId: b.id, boardName: b.name, confidence });

  // 1. Board named directly: full name (longest first, so "Toronto Catholic…" beats "Toronto District…"), then acronym.
  for (const b of [...boards].sort((x, y) => y.name.length - x.name.length)) if (has(t, norm(b.name).trim())) return pick(b, "exact");
  for (const b of boards) if (has(t, b.acronym.toLowerCase())) return pick(b, "exact");

  // 2. Special-calendar schools are not on the board calendar: refuse rather than mislead.
  if (findExcludedSchool(input)) return null;

  // 3. Area hint → public board, or its Catholic counterpart when the name looks Catholic.
  const area = areaOf(t);
  if (!area) return null;
  const catholic = CATHOLIC_PATTERNS.some((re) => re.test(t));
  const b = boards.find((x) => x.area === area && x.type === (catholic ? "catholic" : "public"));
  return b ? pick(b, "board") : null;
}
