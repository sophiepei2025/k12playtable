/**
 * TEMPORARY local stubs for the WS-A / WS-C contracts in docs/ORCHESTRATION.md.
 *
 * Signatures and types mirror the contract exactly so that src/web/core-api.ts
 * can be repointed to ../core/calendar.js, ../core/schools.js,
 * ../core/recommend.js and ../core/homepage.js without touching any caller.
 * The logic here is deliberately small and fake-but-plausible; delete this
 * file once the real modules are merged.
 */
import type { Activity } from "../core/schema.js";
import { addDays, getDeadlines, type Conflict, type DeadlineEvent } from "../core/planner.js";

// ---------------- src/core/calendar.ts (WS-A) ----------------
export type DayKind = "public_holiday" | "school_break" | "pa_day" | "long_weekend" | "user_block" | "deadline";
export type Certainty = "official" | "estimated" | "unverified";
export interface CalendarEvent {
  id: string;
  kind: DayKind;
  title: string;
  start: string;
  end: string;
  certainty: Certainty;
  source?: string;
}
export interface CalendarQuery {
  country: "US" | "CA";
  region: string;
  school?: string;
  panel?: "elementary" | "secondary";
  from: string;
  to: string;
}
export interface CalendarResult {
  events: CalendarEvent[];
  board: { id: string; name: string } | null;
  schoolMatch: "exact" | "board" | "none";
}
export interface UserBlock {
  id: string;
  title: string;
  start: string;
  end: string;
  hoursPerWeek?: number;
}

export const REGIONS: { country: "US" | "CA"; code: string; name: string }[] = [
  { country: "CA", code: "ON", name: "Ontario" },
  { country: "CA", code: "BC", name: "British Columbia" },
  { country: "CA", code: "AB", name: "Alberta" },
  { country: "CA", code: "QC", name: "Quebec" },
  { country: "US", code: "CA", name: "California" },
  { country: "US", code: "NY", name: "New York" },
  { country: "US", code: "TX", name: "Texas" },
  { country: "US", code: "MA", name: "Massachusetts" },
  { country: "US", code: "WA", name: "Washington" },
  { country: "US", code: "NJ", name: "New Jersey" },
  { country: "US", code: "IL", name: "Illinois" },
];

const HOLIDAYS: Record<"US" | "CA", [string, string][]> = {
  CA: [
    ["2026-09-07", "Labour Day"],
    ["2026-10-12", "Thanksgiving"],
    ["2026-12-25", "Christmas Day"],
    ["2026-12-26", "Boxing Day"],
    ["2027-01-01", "New Year's Day"],
    ["2027-02-15", "Family Day"],
    ["2027-03-26", "Good Friday"],
    ["2027-05-24", "Victoria Day"],
    ["2027-07-01", "Canada Day"],
    ["2027-09-06", "Labour Day"],
  ],
  US: [
    ["2026-09-07", "Labor Day"],
    ["2026-11-26", "Thanksgiving"],
    ["2026-12-25", "Christmas Day"],
    ["2027-01-01", "New Year's Day"],
    ["2027-01-18", "Martin Luther King Jr. Day"],
    ["2027-02-15", "Presidents' Day"],
    ["2027-05-31", "Memorial Day"],
    ["2027-06-18", "Juneteenth (observed)"],
    ["2027-07-05", "Independence Day (observed)"],
    ["2027-09-06", "Labor Day"],
  ],
};

const BREAKS: Record<"US" | "CA", [string, string, string][]> = {
  CA: [
    ["2026-12-21", "2027-01-01", "Winter break"],
    ["2027-03-15", "2027-03-19", "March break"],
  ],
  US: [
    ["2026-11-25", "2026-11-27", "Thanksgiving break"],
    ["2026-12-21", "2027-01-01", "Winter break"],
    ["2027-03-22", "2027-03-26", "Spring break"],
  ],
};

const inRange = (s: string, e: string, from: string, to: string) => s <= to && e >= from;
const isWeekend = (d: string) => {
  const w = new Date(`${d}T00:00:00Z`).getUTCDay();
  return w === 0 || w === 6;
};

export function detectLongWeekends(offDays: string[], from: string, to: string): CalendarEvent[] {
  const off = new Set(offDays);
  const out: CalendarEvent[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length >= 3 && run.length <= 4 && run.some((d) => off.has(d))) {
      out.push({ id: `lw-${run[0]}`, kind: "long_weekend", title: "Long weekend", start: run[0]!, end: run[run.length - 1]!, certainty: "official" });
    }
    run = [];
  };
  for (let d = addDays(from, -3); d <= addDays(to, 3); d = addDays(d, 1)) {
    if (isWeekend(d) || off.has(d)) run.push(d);
    else flush();
  }
  flush();
  return out.filter((e) => inRange(e.start, e.end, from, to));
}

export function buildCalendar(q: CalendarQuery): CalendarResult {
  const match = q.school ? matchSchool(q.school, q.region) : null;
  const events: CalendarEvent[] = [];
  for (const [d, title] of HOLIDAYS[q.country])
    if (inRange(d, d, q.from, q.to)) events.push({ id: `ph-${d}`, kind: "public_holiday", title, start: d, end: d, certainty: "official" });
  for (const [s, e, title] of BREAKS[q.country])
    if (inRange(s, e, q.from, q.to))
      events.push({ id: `sb-${s}`, kind: "school_break", title, start: s, end: e, certainty: match ? "official" : "estimated" });
  if (match && inRange("2027-01-29", "2027-01-29", q.from, q.to))
    events.push({ id: "pa-2027-01-29", kind: "pa_day", title: "PA day", start: "2027-01-29", end: "2027-01-29", certainty: "unverified" });

  const offDays: string[] = [];
  for (const e of events) for (let d = e.start; d <= e.end; d = addDays(d, 1)) offDays.push(d);
  events.push(...detectLongWeekends(offDays, q.from, q.to));
  events.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  return {
    events,
    board: match ? { id: match.boardId, name: match.boardName } : null,
    schoolMatch: match ? match.confidence : "none",
  };
}

export function userBlocksToICS(blocks: UserBlock[]): string {
  const esc = (s: string) => s.replace(/[\\;,]/g, (m) => `\\${m}`).replace(/\n/g, "\\n");
  const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15) + "Z";
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Edmoat//Break Planner//EN", "X-WR-CALNAME:My break plan"];
  for (const b of blocks) {
    lines.push(
      "BEGIN:VEVENT",
      `UID:${b.id}@edmoat`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${b.start.replace(/-/g, "")}`,
      `DTEND;VALUE=DATE:${addDays(b.end, 1).replace(/-/g, "")}`,
      `SUMMARY:${esc(b.title)}`,
      ...(b.hoursPerWeek ? [`DESCRIPTION:${b.hoursPerWeek} h/week`] : []),
      "END:VEVENT",
    );
  }
  lines.push("END:VCALENDAR");
  return lines.join("\r\n") + "\r\n";
}

// ---------------- src/core/schools.ts (WS-A) ----------------
const BOARDS: { id: string; name: string; keys: string[] }[] = [
  { id: "tdsb", name: "Toronto District School Board", keys: ["tdsb", "toronto district"] },
  { id: "tcdsb", name: "Toronto Catholic District School Board", keys: ["tcdsb", "toronto catholic"] },
  { id: "yrdsb", name: "York Region District School Board", keys: ["yrdsb", "york region", "markham", "richmond hill"] },
  { id: "pdsb", name: "Peel District School Board", keys: ["pdsb", "peel", "mississauga", "brampton"] },
  { id: "wrdsb", name: "Waterloo Region District School Board", keys: ["wrdsb", "waterloo", "kitchener"] },
];

export function matchSchool(input: string, region: string): { boardId: string; boardName: string; confidence: "exact" | "board" } | null {
  if (region !== "ON") return null;
  const s = input.trim().toLowerCase();
  if (!s) return null;
  for (const b of BOARDS) {
    if (s === b.id || s === b.name.toLowerCase()) return { boardId: b.id, boardName: b.name, confidence: "board" };
    if (b.keys.some((k) => s.includes(k))) return { boardId: b.id, boardName: b.name, confidence: "exact" };
  }
  return null;
}

// ---------------- src/core/recommend.ts (WS-C) ----------------
export type AcademicGoal = "cs" | "math_science" | "medicine_health" | "business_econ" | "writing_journalism" | "arts" | "undecided";
export interface RecommendInput {
  grade: 9 | 10 | 11 | 12;
  goal: AcademicGoal;
  country: "US" | "CA";
  region: string;
  environment?: "online" | "in_person" | "any";
  window: { start: string; end: string };
  budget?: number;
  homeCity?: string;
}
export interface PlanEntry {
  activityId: string;
  name: string;
  start: string | null;
  end: string | null;
  hoursPerWeek: number | null;
  costStatus: "verified" | "unverified" | "free";
  appDeadline: string | null;
  deadlineCertainty: "verified" | "unverified";
}
export interface RecommendResult {
  plan: PlanEntry[];
  conflicts: Conflict[];
  notes: string[];
  reminders: DeadlineEvent[];
}

const GOAL_WORDS: Record<AcademicGoal, string[]> = {
  cs: ["computer", "coding", "programming", "software", "ai", "data"],
  math_science: ["math", "science", "physics", "chemistry", "biology", "engineering"],
  medicine_health: ["medic", "health", "biology", "neuro"],
  business_econ: ["business", "econom", "finance", "entrepreneur"],
  writing_journalism: ["writing", "journalism", "english", "literature"],
  arts: ["art", "music", "design", "film", "theatre", "theater"],
  undecided: [],
};

export function recommendPlan(list: Activity[], input: RecommendInput): RecommendResult {
  const words = GOAL_WORDS[input.goal];
  const picked = list
    .filter((a) => a.status === "active" && a.audience.includes("high_school"))
    .filter((a) => !a.grades.length || a.grades.includes(input.grade))
    .filter((a) => a.region.country === input.country || a.region.country === "Global" || a.environment === "online")
    .filter((a) => !input.environment || input.environment === "any" || a.environment === input.environment)
    .filter((a) => (input.goal === "undecided" ? a.selectivity !== "highly_selective" : a.subjects.some((s) => words.some((w) => s.toLowerCase().includes(w)))))
    .slice(0, 6);
  const plan: PlanEntry[] = picked.map((a) => ({
    activityId: a.id,
    name: a.name,
    start: a.dates.start,
    end: a.dates.end,
    hoursPerWeek: a.hours_per_week,
    costStatus: a.fee_type === "free" ? "free" : a.cost && a.verified_fields.includes("cost") ? "verified" : "unverified",
    appDeadline: a.dates.app_deadline,
    deadlineCertainty: a.verified_fields.includes("dates.app_deadline") ? "verified" : "unverified",
  }));
  const reminders = getDeadlines(picked.map((a) => ({ id: a.id, name: a.name, start: a.dates.start, end: a.dates.end, hours_per_week: a.hours_per_week, app_deadline: a.dates.app_deadline })));
  return { plan, conflicts: [], notes: [], reminders };
}

export function basicOverlaps(blocks: UserBlock[]): { a: string; b: string }[] {
  const out: { a: string; b: string }[] = [];
  for (let i = 0; i < blocks.length; i++)
    for (let j = i + 1; j < blocks.length; j++) {
      const x = blocks[i]!, y = blocks[j]!;
      if (x.start <= y.end && y.start <= x.end) out.push({ a: x.id, b: y.id });
    }
  return out;
}

// ---------------- src/core/homepage.ts (WS-C) ----------------
const KNOWN_COMPANIES = ["Google", "Microsoft", "Amazon", "Apple", "Meta", "IBM", "Intel", "NVIDIA", "Adobe", "Salesforce", "Bloomberg", "Shopify", "RBC"];

export function bigCompanyWall(list: Activity[]): { name: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const a of list) {
    if (!a.organizer.is_big_company || !a.audience.includes("high_school") || a.status !== "active") continue;
    const name = a.organizer.name ?? KNOWN_COMPANIES.find((c) => a.name.toLowerCase().includes(c.toLowerCase()));
    if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export function freeAtHomeCount(list: Activity[]): { count: number; showOnHomepage: boolean } {
  const count = list.filter((a) => a.fee_type === "free" && a.environment === "online" && a.status === "active").length;
  return { count, showOnHomepage: count >= 20 };
}
