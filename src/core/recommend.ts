import type { Activity } from "./schema.js";
import { search, type ActivitySummary, type SearchFilters } from "./search.js";
import { checkConflicts, getDeadlines, PLANNING_DEFAULTS, type Conflict, type DeadlineEvent, type PlanItem } from "./planner.js";

/**
 * Break Planner v1 — paid "Fill this break with programs" (PRD F5/F6).
 *
 * Deterministic: filtering and ranking reuse search.ts (matches + signal-first
 * sort), checks reuse planner.ts (checkConflicts, getDeadlines). Rules follow
 * skills/extracurricular-schedule-planner/SKILL.md (H1–H5, S1, S4, S5).
 * Unknown stays unknown: nothing unverified becomes a dated reminder.
 */

/**
 * Local copy of WS-A's `UserBlock` (src/core/calendar.ts), structurally
 * identical to the ORCHESTRATION.md contract. Orchestrator: replace with
 * `import type { UserBlock } from "./calendar.js"` on merge.
 */
export interface UserBlock {
  id: string;
  title: string;
  start: string; // YYYY-MM-DD inclusive
  end: string; // YYYY-MM-DD inclusive
  hoursPerWeek?: number;
}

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

export interface RecommendOptions {
  /** YYYY-MM-DD; defaults to the current date. */
  today?: string;
  /** Upper bound on plan entries (default MAX_PLAN_ENTRIES). */
  maxEntries?: number;
}

/**
 * AcademicGoal → `subjects` values that exist in data/activities.json
 * (checked 2026-11-27). search.matches does case-insensitive substring any-match.
 * "All STEM" maps to Math & Science only; "All Subjects" maps nowhere: broad
 * tags would otherwise pull every general program into every goal.
 */
export const GOAL_SUBJECTS: Record<Exclude<AcademicGoal, "undecided">, string[]> = {
  cs: ["Software Development", "All Programming", "Machine Learning/AI", "Cybersecurity", "Competitive Programming"],
  math_science: ["Mathematics", "Physics", "Chemistry", "Biology", "Astronomy", "Environmental Science", "All Math + Science", "All STEM"],
  medicine_health: ["Medicine", "Biology", "Chemistry"],
  business_econ: ["Business", "Economics", "Entrepreneurship", "Marketing"],
  writing_journalism: ["Writing", "Literature and Language", "Debate"],
  arts: ["Art/Design", "Photography", "Film and Video Production", "Music", "Theatre and Drama"],
};

export const GOAL_LABEL: Record<AcademicGoal, string> = {
  cs: "Computer Science",
  math_science: "Math & Science",
  medicine_health: "Medicine & Health",
  business_econ: "Business & Economics",
  writing_journalism: "Writing & Journalism",
  arts: "Arts",
  undecided: "Undecided",
};

/** Plan size cap when weekly hours are unknown (S1 cannot be summed). */
export const MAX_PLAN_ENTRIES = 5;
/** S4: undecided / 9–10 exploration tries 2–3 directions. */
export const MAX_EXPLORATION_DIRECTIONS = 3;
/** S4 "low cost": a verified cost at or below this counts as low cost for exploration. */
export const EXPLORATION_MAX_COST = 500;

const EXPLORATION_EXCLUDED_CATEGORIES = new Set(["academic research"]);
/** Internships, fellowships and scholarships are selective applications, not open exploration. */
const NOT_EXPLORATION_NAME = /\b(intern(ship)?s?|fellowship|scholars?(hip)?s?|academ(y|ies)|degree)\b/i;

const DAY = 86_400_000;
const todayISO = () => new Date().toISOString().slice(0, 10);

/** A field counts as verified only if it is listed in verified_fields and last_verified is within H5's window. */
export function isFieldVerified(a: Activity, field: string, today: string): boolean {
  if (!a.verified_fields.includes(field) || !a.last_verified) return false;
  const age = (Date.parse(`${today}T00:00:00Z`) - Date.parse(`${a.last_verified}T00:00:00Z`)) / DAY;
  return age <= PLANNING_DEFAULTS.stale_after_days;
}

export function costStatusOf(a: Activity, today: string): PlanEntry["costStatus"] {
  const feeVerified = isFieldVerified(a, "fee_type", today);
  const costVerified = isFieldVerified(a, "cost", today);
  if (a.fee_type === "free" && feeVerified) return "free";
  if (costVerified && a.cost?.max === 0) return "free";
  return feeVerified || costVerified ? "verified" : "unverified";
}

/** Known cost floor (0 for verified free), or null when unknown. */
function knownCost(a: Activity, today: string): number | null {
  const s = costStatusOf(a, today);
  if (s === "free") return 0;
  if (s === "verified" && a.cost) return a.cost.min;
  return null;
}

const overlapsWindow = (a: Activity, w: { start: string; end: string }) =>
  !!a.dates.start && !!a.dates.end && a.dates.start <= w.end && a.dates.end >= w.start;

function envFilter(e: RecommendInput["environment"]): SearchFilters["environment"] {
  if (e === "online") return ["online"];
  if (e === "in_person") return ["in_person", "hybrid"];
  return undefined;
}

/** Which goal directions an activity covers (used for undecided exploration spread). */
export function directionsOf(a: Activity): Exclude<AcademicGoal, "undecided">[] {
  const subj = a.subjects.map((s) => s.toLowerCase());
  return (Object.keys(GOAL_SUBJECTS) as Exclude<AcademicGoal, "undecided">[]).filter((g) =>
    GOAL_SUBJECTS[g].some((s) => subj.some((x) => x.includes(s.toLowerCase()))),
  );
}

/** S4 exploration: open (not selective), low or unknown cost, not research/internship/scholarship. */
export function isExploration(a: Activity, today: string): boolean {
  if (a.selectivity === "selective" || a.selectivity === "highly_selective") return false;
  if (EXPLORATION_EXCLUDED_CATEGORIES.has(a.category.toLowerCase())) return false;
  if (NOT_EXPLORATION_NAME.test(a.name)) return false;
  const c = knownCost(a, today);
  return c === null || c <= EXPLORATION_MAX_COST;
}

export interface Candidate {
  activity: Activity;
  summary: ActivitySummary;
  datesKnown: boolean;
  flags: string[];
}

/**
 * Eligible candidates in S5 "signal first" order (search.ts sort=signal),
 * before plan-size and budget caps. Exported for scripts/data-gate.ts.
 */
export function candidatePool(list: Activity[], input: RecommendInput, opts: RecommendOptions = {}): { candidates: Candidate[]; notes: string[] } {
  const today = opts.today ?? todayISO();
  const notes: string[] = [];
  const byId = new Map(list.map((a) => [a.id, a]));
  const filters: SearchFilters = {
    audience: ["high_school"],
    grade: input.grade,
    country: [input.country, "Global"],
    environment: envFilter(input.environment),
    subjects: input.goal === "undecided" ? undefined : GOAL_SUBJECTS[input.goal],
    home_city: input.homeCity,
    sort: "signal",
    limit: 200,
  };
  // Page through search() so ranking is exactly the public signal-first order.
  const ranked: ActivitySummary[] = [];
  for (let offset = 0; ; offset += 200) {
    const r = search(list, { ...filters, offset });
    ranked.push(...r.results);
    if (offset + 200 >= r.total) break;
  }

  let paused = 0, notInWindow = 0, deadlinePassed = 0, inPersonUndated = 0, notExploration = 0;
  const candidates: Candidate[] = [];
  for (const s of ranked) {
    const a = byId.get(s.id)!;
    if (a.status !== "active") { paused++; continue; }
    const flags: string[] = [];
    const datesKnown = !!a.dates.start && !!a.dates.end;
    if (datesKnown) {
      if (!overlapsWindow(a, input.window)) { notInWindow++; continue; }
      if (!isFieldVerified(a, "dates.start", today) || !isFieldVerified(a, "dates.end", today)) flags.push("program dates unverified");
    } else if (a.environment === "online") {
      flags.push("dates unknown (online; confirm it runs during this break)");
    } else {
      inPersonUndated++;
      continue;
    }
    // H3: passed deadlines are not recommended for this break.
    if (a.dates.app_deadline && a.dates.app_deadline < today) { deadlinePassed++; continue; }
    if (input.goal === "undecided" && !isExploration(a, today)) { notExploration++; continue; }
    if (costStatusOf(a, today) === "unverified") flags.push("cost unverified");
    if (a.dates.app_deadline && !isFieldVerified(a, "dates.app_deadline", today)) flags.push("deadline unverified");
    candidates.push({ activity: a, summary: s, datesKnown, flags });
  }

  notes.push(
    `Searched high-school programs for grade ${input.grade}, ${input.country} or global, goal ${GOAL_LABEL[input.goal]}: ${ranked.length} matched before date and status checks.`,
  );
  if (paused) notes.push(`${paused} paused program(s) excluded.`);
  if (notInWindow) notes.push(`${notInWindow} program(s) excluded: their dates do not overlap ${input.window.start} to ${input.window.end}.`);
  if (inPersonUndated) notes.push(`${inPersonUndated} in-person or hybrid program(s) excluded: dates unknown, so we cannot place them in this break.`);
  if (deadlinePassed) notes.push(`${deadlinePassed} program(s) excluded: application deadline already passed (look at next year's cycle).`);
  if (notExploration) notes.push(`${notExploration} selective, research, internship or scholarship program(s) left out: "Undecided" shows open, low-cost exploration only.`);
  // Programs confirmed to run inside the break come before undated "maybe" picks;
  // within each group the search.ts signal-first order is kept (stable sort).
  candidates.sort((x, y) => Number(y.datesKnown) - Number(x.datesKnown));
  return { candidates, notes };
}

export function recommendPlan(list: Activity[], input: RecommendInput, opts: RecommendOptions = {}): RecommendResult {
  const today = opts.today ?? todayISO();
  const maxEntries = opts.maxEntries ?? MAX_PLAN_ENTRIES;
  const { candidates, notes } = candidatePool(list, input, { ...opts, today });
  notes.push("Discontinued programs and programs not open to high school students are never recommended.");
  if (input.grade === 12 && input.window.start.slice(5) >= "09-01" && input.window.start.slice(5) <= "12-31")
    notes.push("Grade 12, September–December is application season (S4): keep new commitments light.");

  // S1 cap for the window's season.
  const sStart = PLANNING_DEFAULTS.summer_start, sEnd = PLANNING_DEFAULTS.summer_end;
  const md = input.window.start.slice(5);
  const summer = md >= sStart && md <= sEnd;
  const hourCap = summer ? PLANNING_DEFAULTS.summer_max_hours : PLANNING_DEFAULTS.school_term_max_hours;

  const chosen: Candidate[] = [];
  const usedDirections = new Set<string>();
  let hours = 0, spent = 0, overBudget = 0, overHours = 0, unknownHours = 0, unknownCost = 0;
  const limit = input.goal === "undecided" ? Math.min(maxEntries, MAX_EXPLORATION_DIRECTIONS) : maxEntries;

  for (const c of candidates) {
    if (chosen.length >= limit) break;
    const a = c.activity;
    let direction: Exclude<AcademicGoal, "undecided"> | null = null;
    if (input.goal === "undecided") {
      // One pick per direction, at most 3 directions (S4).
      direction = directionsOf(a).find((d) => !usedDirections.has(d)) ?? null;
      if (!direction) continue;
    }
    // H4 budget: known cost must fit; unknown cost is allowed but flagged.
    const cost = knownCost(a, today);
    if (input.budget !== undefined && cost !== null && spent + cost > input.budget) { overBudget++; continue; }
    // S1: only known hours can be summed.
    if (a.hours_per_week !== null) {
      if (hours + a.hours_per_week > hourCap) { overHours++; continue; }
      hours += a.hours_per_week;
    } else unknownHours++;
    if (cost !== null) spent += cost; else unknownCost++;
    if (direction) {
      usedDirections.add(direction);
      c.flags.push(`exploration direction: ${GOAL_LABEL[direction]}`);
    }
    chosen.push(c);
  }

  if (overBudget) notes.push(`${overBudget} program(s) skipped: verified cost would exceed the budget of ${input.budget}.`);
  if (overHours) notes.push(`${overHours} program(s) skipped: would exceed the ${hourCap} h/week ${summer ? "summer" : "school-term"} cap.`);
  if (unknownHours) notes.push(`Hours per week unknown for ${unknownHours} pick(s); the ${hourCap} h/week cap was not checked for them. Plan limited to ${limit} programs.`);
  if (input.budget !== undefined && unknownCost) notes.push(`Cost unverified for ${unknownCost} pick(s); the budget check covers verified costs only.`);
  if (input.budget !== undefined) notes.push("Budget compares numbers as given; USD and CAD are not converted.");
  if (!chosen.length) notes.push("No program fits all conditions yet. Try another goal, format or break window; our database is still being verified.");
  for (const c of chosen) if (c.flags.length) notes.push(`${c.activity.name}: ${c.flags.join("; ")}.`);
  if (input.country === "CA") notes.push("Canada coverage is limited; most suggestions are online programs open worldwide.");

  const plan: PlanEntry[] = chosen.map(({ activity: a }) => {
    const deadlineVerified = !!a.dates.app_deadline && isFieldVerified(a, "dates.app_deadline", today);
    return {
      activityId: a.id,
      name: a.name,
      start: a.dates.start,
      end: a.dates.end,
      hoursPerWeek: a.hours_per_week,
      costStatus: costStatusOf(a, today),
      appDeadline: a.dates.app_deadline,
      deadlineCertainty: deadlineVerified ? "verified" : "unverified",
    };
  });

  const items: PlanItem[] = chosen.map(({ activity: a, summary }) => ({
    id: a.id,
    name: a.name,
    start: a.dates.start,
    end: a.dates.end,
    hours_per_week: a.hours_per_week,
    online: a.environment === "online",
    in_person: a.environment === "in_person" || a.environment === "hybrid",
    residential: a.residential ?? undefined,
    sessions_per_week: a.sessions_per_week,
    commute_minutes_one_way: summary.est_commute_minutes,
    // H5: only verified dates become reminders.
    app_deadline: isFieldVerified(a, "dates.app_deadline", today) ? a.dates.app_deadline : null,
    app_open: isFieldVerified(a, "dates.app_open", today) ? a.dates.app_open : null,
    decision: isFieldVerified(a, "dates.decision", today) ? a.dates.decision : null,
  }));
  const { conflicts } = items.length ? checkConflicts(items, { today }) : { conflicts: [] };
  const reminders = items.length ? getDeadlines(items, { today }) : [];
  const unverifiedDeadlines = plan.filter((p) => p.appDeadline && p.deadlineCertainty === "unverified").length;
  if (unverifiedDeadlines) notes.push(`${unverifiedDeadlines} deadline(s) unverified: no reminders created for them.`);

  return { plan, conflicts, notes, reminders };
}

/** Free tier: plain date-overlap pairs between the family's own blocks (no H/S rules). */
export function basicOverlaps(blocks: UserBlock[]): { a: string; b: string }[] {
  const out: { a: string; b: string }[] = [];
  for (let i = 0; i < blocks.length; i++)
    for (let j = i + 1; j < blocks.length; j++) {
      const x = blocks[i], y = blocks[j];
      if (x.start <= y.end && y.start <= x.end) out.push({ a: x.id, b: y.id });
    }
  return out;
}
