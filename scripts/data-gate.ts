/**
 * Break Planner launch gates (PRD §6) → data/reports/data-gate.md
 * Usage: npx tsx scripts/data-gate.ts [--today=YYYY-MM-DD]
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Activity } from "../src/core/schema.js";
import { search } from "../src/core/search.js";
import { GOAL_SUBJECTS, costStatusOf, isFieldVerified, type AcademicGoal } from "../src/core/recommend.js";
import { bigCompanyWall, brandOf, freeAtHomeCount, hasFreeEvidence, isFreeAtHome, isWallEligible, FREE_AT_HOME_MIN } from "../src/core/homepage.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const list = JSON.parse(readFileSync(path.join(ROOT, "data/activities.json"), "utf8")) as Activity[];
const today = process.argv.find((x) => x.startsWith("--today="))?.slice(8) ?? new Date().toISOString().slice(0, 10);

/** Gate 1 target. PRD §6 leaves the number open ("具体数值待定"); 80% is a placeholder. */
const POOL_TARGET = 0.8;
/** Gate 3 target from STATUS.md (20+ Canadian records). */
const CANADA_TARGET = 20;
/** data/cleaning-report.md §5.1: confirmed discontinued but still status=active in activities.json. */
// td-community-leadership-scholarship was checked 2026-11-27: still running (2025-10 deadline), not discontinued.
const REPORTED_DISCONTINUED = new Set(["google-cs-first", "cyberstart", "national_cyber_scholarship_competition"]);

const pct = (n: number, d: number) => (d ? `${((100 * n) / d).toFixed(1)}%` : "n/a");
const pass = (ok: boolean) => (ok ? "PASS" : "FAIL");

// ---- Gate 1: HS recommend pool with verified application window + cost ----
const pool = list.filter((a) => a.audience.includes("high_school") && a.status === "active");
const winVerified = (a: Activity) =>
  (!!a.dates.app_deadline && isFieldVerified(a, "dates.app_deadline", today)) || (!!a.dates.app_open && isFieldVerified(a, "dates.app_open", today));
const costVerified = (a: Activity) => costStatusOf(a, today) !== "unverified";
const nWin = pool.filter(winVerified).length;
const nCost = pool.filter(costVerified).length;
const nBoth = pool.filter((a) => winVerified(a) && costVerified(a)).length;
const gate1 = pool.length > 0 && nBoth / pool.length >= POOL_TARGET;

// ---- Gate 2: name wall ----
const wall = bigCompanyWall(list);
const eligible = list.filter(isWallEligible);
const byBrand = new Map<string, Activity[]>();
for (const a of eligible) {
  const b = brandOf(a);
  if (b) byBrand.set(b, [...(byBrand.get(b) ?? []), a]);
}
const emptyNames = wall.filter((w) => !(byBrand.get(w.name)?.length));
const atRiskNames = wall.filter((w) => (byBrand.get(w.name) ?? []).every((a) => REPORTED_DISCONTINUED.has(a.id)));
const titleOnly = wall.filter((w) => (byBrand.get(w.name) ?? []).every((a) => !a.organizer.name));
const unbranded = eligible.filter((a) => !brandOf(a));
const reportedButActive = list.filter((a) => REPORTED_DISCONTINUED.has(a.id) && a.status === "active");
const gate2 = emptyNames.length === 0 && atRiskNames.length === 0;

// ---- Gate 3: Canada ----
const caAll = list.filter((a) => a.region.country === "CA");
const caHs = caAll.filter((a) => a.audience.includes("high_school") && a.status === "active");
const gate3 = caHs.length >= CANADA_TARGET;

// ---- Gate 4: free at home ----
const fah = freeAtHomeCount(list);
const fahHits = list.filter(isFreeAtHome);
const gate4 = fah.showOnHomepage;

// ---- Enrichment priority: how often a record ranks in the top 20 across goal × grade × country ----
const TOP = 20;
const goals = Object.keys(GOAL_SUBJECTS) as Exclude<AcademicGoal, "undecided">[];
const hits = new Map<string, number>();
const combos: string[] = [];
for (const country of ["US", "CA"] as const)
  for (const grade of [9, 10, 11, 12])
    for (const goal of [...goals, "undecided" as const]) {
      combos.push(`${country}-${grade}-${goal}`);
      const r = search(list, {
        audience: ["high_school"],
        grade,
        country: [country, "Global"],
        subjects: goal === "undecided" ? undefined : GOAL_SUBJECTS[goal],
        sort: "signal",
        limit: TOP,
      });
      for (const s of r.results) if (list.find((a) => a.id === s.id)?.status === "active") hits.set(s.id, (hits.get(s.id) ?? 0) + 1);
    }
const gaps = (a: Activity): string[] => {
  const g: string[] = [];
  if (!winVerified(a)) g.push("app window");
  if (!a.dates.start || !isFieldVerified(a, "dates.start", today)) g.push("start/end");
  if (!costVerified(a)) g.push("cost");
  if (a.hours_per_week === null) g.push("hours/week");
  if (a.selectivity === null) g.push("selectivity");
  if (a.eligibility.international_ok === null) g.push("intl ok");
  if (a.environment !== "online" && !a.region.city) g.push("city");
  if (a.organizer.is_big_company && !a.organizer.name) g.push("organizer.name");
  return g;
};
const byId = new Map(list.map((a) => [a.id, a]));
const priority = [...hits.entries()]
  .map(([id, n]) => ({ a: byId.get(id)!, n }))
  .sort((x, y) => y.n - x.n || Number(y.a.organizer.is_big_company) - Number(x.a.organizer.is_big_company) || x.a.name.localeCompare(y.a.name))
  .slice(0, 50);

// ---- organizer.name gaps among big-company records ----
const bigNoName = list.filter((a) => a.organizer.is_big_company && !a.organizer.name);
const bigNoNameHs = bigNoName.filter((a) => a.audience.includes("high_school"));

// ---- Render ----
const L: string[] = [];
const esc = (s: string) => s.replace(/\|/g, "\\|");
L.push("# Break Planner data gate (PRD §6)", "");
L.push(`Generated by \`npx tsx scripts/data-gate.ts\` on ${today} from \`data/activities.json\` (${list.length} records).`);
L.push("A field counts as verified only when it is listed in `verified_fields` and `last_verified` is within 365 days (rule H5). `sources` equals `link` on every record, so it is not treated as evidence.", "");
L.push("## Launch gates (paid Break Planner needs all four)", "");
L.push("| # | Gate | Current | Target | Status |", "| --- | --- | --- | --- | --- |");
L.push(`| 1 | HS recommend pool with verified application window **and** cost | ${nBoth} / ${pool.length} (${pct(nBoth, pool.length)}) | ≥ ${POOL_TARGET * 100}% (placeholder; PRD says TBD) | ${pass(gate1)} |`);
L.push(`| 2 | Every name-wall name has ≥ 1 active HS record (and not only records reported discontinued) | ${wall.length} names; ${emptyNames.length} empty; ${atRiskNames.length} at risk | 0 empty, 0 at risk | ${pass(gate2)} |`);
L.push(`| 3 | Canada coverage (HS, active, country = CA) | ${caHs.length} (${caAll.length} CA records total) | ≥ ${CANADA_TARGET} | ${pass(gate3)} → ${gate3 ? "Canada can launch" : "**show \"Coming soon\" for Canada**"} |`);
L.push(`| 4 | "Free at home" number (fee_type = free, online, every entry verified) | ${fah.count} counted, ${fahHits.filter(hasFreeEvidence).length} verified | ≥ ${FREE_AT_HOME_MIN}, all verified | ${pass(gate4)} → showOnHomepage = ${fah.showOnHomepage} |`);
L.push("");
L.push("### Gate 1 detail", "");
L.push(`- HS active pool: ${pool.length}`);
L.push(`- Verified application window (deadline or open date): ${nWin} (${pct(nWin, pool.length)})`);
L.push(`- Verified cost (cost or fee_type verified): ${nCost} (${pct(nCost, pool.length)})`);
L.push(`- Both: ${nBoth}${nBoth ? ` (${pool.filter((a) => winVerified(a) && costVerified(a)).map((a) => `\`${a.id}\``).join(", ")})` : ""}`);
L.push(`- Records with any verified window: ${pool.filter(winVerified).map((a) => `\`${a.id}\``).join(", ") || "none"}`);
L.push("");
L.push("### Gate 2 detail", "");
L.push(`Wall (name: records): ${wall.map((w) => `${w.name} ${w.count}`).join(", ")}.`, "");
L.push(`- Names that rely only on the title → brand map (organizer.name empty on every record): ${titleOnly.length} of ${wall.length}.`);
L.push(`- Names at risk (every record is reported discontinued in cleaning-report §5.1 but still \`status = active\`): ${atRiskNames.map((w) => w.name).join(", ") || "none"}.`);
L.push(`- Reported discontinued but still active in data (fix \`status\` in overrides): ${reportedButActive.map((a) => `\`${a.id}\``).join(", ") || "none"}.`);
L.push(`- Big-company HS records left off the wall (no organizer.name and no known brand in title): ${unbranded.map((a) => `\`${a.id}\` (${esc(a.name)})`).join(", ") || "none"}.`);
L.push("");
L.push("### Gate 3 detail", "");
for (const a of caAll) L.push(`- \`${a.id}\` ${esc(a.name)} — audience ${a.audience.join("/")}`);
L.push("");
L.push("### Gate 4 detail", "");
for (const a of fahHits) L.push(`- \`${a.id}\` ${esc(a.name)} — verified fee evidence: ${hasFreeEvidence(a) ? "yes" : "no"}`);
L.push("");
L.push("## Enrich first: top 50 HS records most likely to be recommended", "");
L.push(`Score = number of ${combos.length} searches (US/CA × grade 9–12 × 7 goals, signal-first order, as the planner ranks them) in which the record is in the top ${TOP}. Ties: big company first, then name.`, "");
L.push("| # | id | Name | Score | Format | Missing / unverified |", "| --- | --- | --- | --- | --- | --- |");
priority.forEach(({ a, n }, i) => L.push(`| ${i + 1} | \`${a.id}\` | ${esc(a.name)} | ${n} | ${a.environment ?? "?"} | ${gaps(a).join(", ") || "—"} |`));
L.push("");
L.push(`## organizer.name gaps among big-company records`, "");
L.push(`${bigNoName.length} of ${list.filter((a) => a.organizer.is_big_company).length} big-company records have no \`organizer.name\`; ${bigNoNameHs.length} of them are open to high school. Suggested name is from the title → brand map only; "—" means fill by hand.`, "");
L.push("| id | Name | HS | Suggested organizer.name |", "| --- | --- | --- | --- |");
for (const a of [...bigNoNameHs, ...bigNoName.filter((x) => !x.audience.includes("high_school"))])
  L.push(`| \`${a.id}\` | ${esc(a.name)} | ${a.audience.includes("high_school") ? "yes" : "no"} | ${brandOf(a) ?? "—"} |`);
L.push("");

const out = path.join(ROOT, "data/reports/data-gate.md");
mkdirSync(path.dirname(out), { recursive: true });
writeFileSync(out, L.join("\n"));
console.log(`Gates: 1 ${pass(gate1)} (${pct(nBoth, pool.length)}), 2 ${pass(gate2)}, 3 ${pass(gate3)} (${caHs.length}/${CANADA_TARGET}), 4 ${pass(gate4)} (${fah.count})`);
console.log(`Wrote ${path.relative(ROOT, out)}`);
