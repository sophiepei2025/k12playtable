/**
 * Break Planner calendar engine (PRD F2/F3/F4).
 *
 * Deterministic: public holidays come from rules (holidays.ts), school dates from
 * project-maintained board data (data/calendars/*.json), long weekends from a fixed rule.
 * Anything not taken from an official board calendar is certainty "estimated".
 */

import { addDays } from "./planner.js";
import { CA_PROVINCES, getHolidays, US_STATES, weekday, type Country } from "./holidays.js";
import { findExcludedSchool, matchSchool, ONTARIO_BOARDS, type BoardCalendar, type DatedField } from "./schools.js";

export type DayKind = "public_holiday" | "school_break" | "pa_day" | "long_weekend" | "user_block" | "deadline";
export type Certainty = "official" | "estimated" | "unverified";
export interface CalendarEvent {
  id: string; kind: DayKind; title: string;
  start: string; end: string; // ISO YYYY-MM-DD, inclusive
  certainty: Certainty;
  source?: string;
}
export interface CalendarQuery {
  country: "US" | "CA"; region: string;
  school?: string;
  panel?: "elementary" | "secondary"; // default secondary
  from: string; to: string;
}
export interface CalendarResult {
  events: CalendarEvent[];
  board: { id: string; name: string } | null;
  schoolMatch: "exact" | "board" | "none";
}
export interface UserBlock { id: string; title: string; start: string; end: string; hoursPerWeek?: number }

const US_NAMES: Record<string, string> = {
  AL: "Alabama", AK: "Alaska", AZ: "Arizona", AR: "Arkansas", CA: "California", CO: "Colorado", CT: "Connecticut", DE: "Delaware",
  DC: "District of Columbia", FL: "Florida", GA: "Georgia", HI: "Hawaii", ID: "Idaho", IL: "Illinois", IN: "Indiana", IA: "Iowa",
  KS: "Kansas", KY: "Kentucky", LA: "Louisiana", ME: "Maine", MD: "Maryland", MA: "Massachusetts", MI: "Michigan", MN: "Minnesota",
  MS: "Mississippi", MO: "Missouri", MT: "Montana", NE: "Nebraska", NV: "Nevada", NH: "New Hampshire", NJ: "New Jersey",
  NM: "New Mexico", NY: "New York", NC: "North Carolina", ND: "North Dakota", OH: "Ohio", OK: "Oklahoma", OR: "Oregon",
  PA: "Pennsylvania", RI: "Rhode Island", SC: "South Carolina", SD: "South Dakota", TN: "Tennessee", TX: "Texas", UT: "Utah",
  VT: "Vermont", VA: "Virginia", WA: "Washington", WV: "West Virginia", WI: "Wisconsin", WY: "Wyoming",
};
const CA_NAMES: Record<string, string> = {
  AB: "Alberta", BC: "British Columbia", MB: "Manitoba", NB: "New Brunswick", NL: "Newfoundland and Labrador", NS: "Nova Scotia",
  NT: "Northwest Territories", NU: "Nunavut", ON: "Ontario", PE: "Prince Edward Island", QC: "Quebec", SK: "Saskatchewan", YT: "Yukon",
};

export const REGIONS: { country: "US" | "CA"; code: string; name: string }[] = [
  ...US_STATES.map((code) => ({ country: "US" as const, code, name: US_NAMES[code] })),
  ...CA_PROVINCES.map((code) => ({ country: "CA" as const, code, name: CA_NAMES[code] })),
];

/** Default query window: today .. today + 3 months (PRD §3). */
export function defaultRange(today = new Date().toISOString().slice(0, 10)): { from: string; to: string } {
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 3);
  return { from: today, to: d.toISOString().slice(0, 10) };
}

// ---------- long weekends ----------

/** Runs longer than this are breaks (winter / March), not long weekends. */
const MAX_LONG_WEEKEND_DAYS = 5;

const isWeekend = (s: string) => { const w = weekday(s); return w === 0 || w === 6; };

/**
 * Deterministic rule (PRD F2): a run of ≥3 consecutive non-school days containing at least
 * one weekday off is a long weekend. Weekends are added automatically, so `offDays` only
 * needs holidays / PA days / break days (passing weekends too is harmless). Runs longer than
 * 5 days, or overlapping a range in `breaks`, are school breaks and are not tagged.
 * Runs are found over all given days, then kept if they touch [from, to] and clipped to it.
 */
export function detectLongWeekends(offDays: string[], from: string, to: string, breaks: { start: string; end: string }[] = []): CalendarEvent[] {
  const off = new Set(offDays);
  const all = [...offDays, from, to].sort();
  const lo = addDays(all[0], -7), hi = addDays(all[all.length - 1], 7);
  const out: CalendarEvent[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length >= 3 && run.length <= MAX_LONG_WEEKEND_DAYS && run.some((d) => !isWeekend(d))) {
      const start = run[0], end = run[run.length - 1];
      const inBreak = breaks.some((b) => start <= b.end && b.start <= end);
      if (!inBreak && start <= to && end >= from) {
        const s = start < from ? from : start, e = end > to ? to : end;
        out.push({ id: `long_weekend-${start}`, kind: "long_weekend", title: "Long weekend", start: s, end: e, certainty: "official" });
      }
    }
    run = [];
  };
  for (let d = lo; d <= hi; d = addDays(d, 1)) {
    if (isWeekend(d) || off.has(d)) run.push(d);
    else flush();
  }
  flush();
  return out;
}

// ---------- calendar ----------

const rank: Record<Certainty, number> = { official: 0, unverified: 1, estimated: 2 };
const worst = (cs: Certainty[]): Certainty => cs.reduce<Certainty>((a, c) => (rank[c] > rank[a] ? c : a), "official");

function eachDay(start: string, end: string): string[] {
  const out: string[] = [];
  for (let d = start; d <= end; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Clip to [from, to]; returns null if outside. */
function clip(e: CalendarEvent, from: string, to: string): CalendarEvent | null {
  if (e.end < from || e.start > to) return null;
  return { ...e, start: e.start < from ? from : e.start, end: e.end > to ? to : e.end };
}

/** Merge consecutive dated fields with equal certainty into ranges. */
function mergeDates(fields: DatedField[], fallback: Certainty): { start: string; end: string; certainty: Certainty }[] {
  const sorted = [...fields].sort((a, b) => (a.date < b.date ? -1 : 1));
  const out: { start: string; end: string; certainty: Certainty }[] = [];
  for (const f of sorted) {
    const c = f.certainty ?? fallback;
    const last = out[out.length - 1];
    if (last && addDays(last.end, 1) === f.date && last.certainty === c) last.end = f.date;
    else out.push({ start: f.date, end: f.date, certainty: c });
  }
  return out;
}

interface SchoolDays { events: CalendarEvent[]; offDays: Map<string, Certainty>; breaks: { start: string; end: string }[] }

function boardEvents(b: BoardCalendar, panel: "elementary" | "secondary"): SchoolDays {
  const base: Certainty = b.default_certainty ?? "official";
  const p = b.panels[panel];
  const events: CalendarEvent[] = [];
  const offDays = new Map<string, Certainty>();
  const mark = (s: string, e: string, c: Certainty) => { for (const d of eachDay(s, e)) offDays.set(d, c); };
  const src = b.source;

  for (const r of mergeDates(p.pa_days, base)) {
    events.push({ id: `pa_day-${b.id}-${r.start}`, kind: "pa_day", title: r.start === r.end ? "PA day (no school)" : "PA days (no school)", ...r, source: src });
    mark(r.start, r.end, r.certainty);
  }
  for (const h of p.board_holidays ?? []) {
    const c = h.certainty ?? base;
    events.push({ id: `school_break-${b.id}-${h.date}`, kind: "school_break", title: `${h.label ?? "Board holiday"} (no school)`, start: h.date, end: h.date, certainty: c, source: src });
    mark(h.date, h.date, c);
  }
  const breaks = [
    { key: "winter", title: "Winter break", ...b.winter_break },
    { key: "march", title: "March break", ...b.march_break },
  ];
  for (const br of breaks) {
    events.push({ id: `school_break-${b.id}-${br.key}-${br.start}`, kind: "school_break", title: br.title, start: br.start, end: br.end, certainty: base, source: src });
    mark(br.start, br.end, base);
  }
  // Province-wide no-school days (Labour Day, Thanksgiving, Family Day, Good Friday, Easter Monday, Victoria Day).
  for (const h of ONTARIO_BOARDS.province_wide.school_holidays) if (!offDays.has(h.date)) offDays.set(h.date, base);

  // Summer: starts the day after the last day of school (and after trailing PA days). The return
  // date for 2027-28 is not published, so the event is estimated and ends on Labour Day.
  let summerStart = addDays(p.last_day.date, 1);
  while (offDays.has(summerStart)) summerStart = addDays(summerStart, 1);
  const year = Number(summerStart.slice(0, 4));
  const labourDay = getHolidays("CA", "ON", `${year}-09-01`, `${year}-09-07`).find((h) => h.id === "labour-day")?.date ?? `${year}-09-06`;
  events.push({ id: `school_break-${b.id}-summer-${summerStart}`, kind: "school_break", title: "Summer break (return date not yet published)", start: summerStart, end: labourDay, certainty: "estimated", source: src });
  breaks.push({ key: "summer", title: "Summer", start: summerStart, end: labourDay });
  mark(summerStart, labourDay, "estimated");
  return { events, offDays, breaks };
}

/** Typical breaks when the school is unknown. Always "estimated". */
function estimatedEvents(country: Country, region: string, from: string, to: string): SchoolDays {
  const events: CalendarEvent[] = [];
  const offDays = new Map<string, Certainty>();
  const breaks: { start: string; end: string }[] = [];
  const pw = ONTARIO_BOARDS.province_wide;
  const add = (id: string, title: string, start: string, end: string) => {
    events.push({ id, kind: "school_break", title, start, end, certainty: "estimated" });
    for (const d of eachDay(start, end)) offDays.set(d, "estimated");
    breaks.push({ start, end });
  };
  const yearStart = `${ONTARIO_BOARDS.school_year.slice(0, 4)}-09-01`, yearEnd = `${Number(ONTARIO_BOARDS.school_year.slice(0, 4)) + 1}-08-31`;
  if (country === "CA" && region === "ON" && from <= yearEnd && to >= yearStart) {
    // Shared Ontario dates (all 12 covered boards agree); used only within that school year.
    add(`school_break-on-winter-${pw.winter_break.start}`, "Winter break", pw.winter_break.start, pw.winter_break.end);
    add(`school_break-on-march-${pw.march_break.start}`, "March break", pw.march_break.start, pw.march_break.end);
    for (const h of pw.school_holidays) offDays.set(h.date, "estimated");
  }
  // Generic winter break Dec 21 – Jan 1 for every season touched by the window (skipping years covered above).
  for (let y = Number(from.slice(0, 4)) - 1; y <= Number(to.slice(0, 4)); y++) {
    const start = `${y}-12-21`, end = `${y + 1}-01-01`;
    if (breaks.some((b) => b.start <= end && start <= b.end)) continue;
    add(`school_break-${region.toLowerCase()}-winter-${start}`, "Winter break", start, end);
  }
  return { events, offDays, breaks };
}

export function buildCalendar(q: CalendarQuery): CalendarResult {
  const region = q.region.toUpperCase();
  const panel = q.panel ?? "secondary";
  const { from, to } = q;
  if (!(from <= to)) throw new RangeError(`buildCalendar: from (${from}) must be on or before to (${to})`);

  // Look a week beyond the window so runs crossing its edges are detected, then clip.
  const lo = addDays(from, -7), hi = addDays(to, 7);
  const holidays = getHolidays(q.country, region, lo, hi);

  const m = q.school ? matchSchool(q.school, region) : null;
  const board = m ? ONTARIO_BOARDS.boards.find((b) => b.id === m.boardId) ?? null : null;
  const school = board ? boardEvents(board, panel) : estimatedEvents(q.country, region, lo, hi);
  const fallback = !board;

  const events: CalendarEvent[] = [];
  const offDays = new Map(school.offDays);
  for (const h of holidays) {
    events.push({
      id: `public_holiday-${h.date}-${h.id}`, kind: "public_holiday",
      title: h.statutory ? h.name : `${h.name} (not a statutory holiday)`,
      start: h.date, end: h.date, certainty: "official",
    });
    // Statutory holidays close schools; non-statutory ones only if the school data says so.
    if (h.statutory && !offDays.has(h.date)) offDays.set(h.date, fallback ? "estimated" : "official");
  }
  events.push(...school.events);

  for (const lw of detectLongWeekends([...offDays.keys()], from, to, school.breaks)) {
    const days = eachDay(lw.start, lw.end).filter((d) => offDays.has(d)).map((d) => offDays.get(d)!);
    events.push({ ...lw, certainty: fallback ? "estimated" : worst(days), ...(board ? { source: board.source } : {}) });
  }

  const order: Record<DayKind, number> = { public_holiday: 0, long_weekend: 1, school_break: 2, pa_day: 3, user_block: 4, deadline: 5 };
  const clipped = events
    .map((e) => clip(e, from, to))
    .filter((e): e is CalendarEvent => e !== null)
    .sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : order[a.kind] - order[b.kind]));

  return {
    events: clipped,
    board: board ? { id: board.id, name: board.name } : null,
    schoolMatch: m ? m.confidence : "none",
  };
}

/** Explain why a school name was not matched (special calendar), for the UI. */
export { findExcludedSchool };

// ---------- ICS ----------

const icsEscape = (s: string) => s.replace(/[\\;,]/g, (m) => `\\${m}`).replace(/\r?\n/g, "\\n");
/** RFC 5545 §3.1: fold lines longer than 75 octets. */
function fold(line: string): string {
  const bytes = new TextEncoder().encode(line);
  if (bytes.length <= 75) return line;
  const parts: string[] = [];
  let cur = "", len = 0, limit = 75;
  for (const ch of line) {
    const n = new TextEncoder().encode(ch).length;
    if (len + n > limit) { parts.push(cur); cur = ""; len = 0; limit = 74; }
    cur += ch; len += n;
  }
  parts.push(cur);
  return parts.join("\r\n ");
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** iCalendar export of the user's own blocks (PRD F4): all-day events, DTEND exclusive. */
export function userBlocksToICS(blocks: UserBlock[]): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Edmoat//Break Planner//EN", "CALSCALE:GREGORIAN", "X-WR-CALNAME:My break plan"];
  for (const b of blocks) {
    if (!ISO.test(b.start) || !ISO.test(b.end) || b.end < b.start) throw new RangeError(`userBlocksToICS: invalid dates for block "${b.id}" (${b.start}..${b.end})`);
    lines.push(
      "BEGIN:VEVENT",
      `UID:${icsEscape(b.id)}@breakplanner.edmoat`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${b.start.replace(/-/g, "")}`,
      `DTEND;VALUE=DATE:${addDays(b.end, 1).replace(/-/g, "")}`,
      `SUMMARY:${icsEscape(b.title)}`,
      ...(b.hoursPerWeek != null ? [`DESCRIPTION:${icsEscape(`About ${b.hoursPerWeek} hours per week`)}`] : []),
      "TRANSP:TRANSPARENT",
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
