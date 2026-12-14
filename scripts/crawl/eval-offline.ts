/**
 * Offline regression check for the rule extractor — no network, no LLM spend.
 *
 *   npx tsx scripts/crawl/eval-offline.ts [--today YYYY-MM-DD] [--json]
 *
 * For every v2 review file in data/review/ it re-runs the rules on that record's cached pages
 * (data/cache/pages/<id>/) and compares each field with the LLM value already recorded in the
 * review (evidence[field].llm_value, or the value of an LLM-only field). Reports, per field:
 *   agree    — rule value equals the LLM value (after date-year normalisation)
 *   disagree — both present, different
 *   rule_only / llm_only — one side present
 * Use it before and after any change to rules.ts to see whether agreement went up.
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractRulesMultiPage } from "./rules.js";
import { normalizeLlmField, valuesEqual } from "./v2.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const args = process.argv.slice(2);
const today = args.includes("--today") ? args[args.indexOf("--today") + 1]! : "2026-12-14";
const asJson = args.includes("--json");

interface Row { id: string; field: string; rule?: unknown; llm?: unknown; outcome: "agree" | "disagree" | "rule_only" | "llm_only" | "llm_dropped" }

export function loadCachedPages(id: string, cacheRoot = path.join(ROOT, "data/cache/pages")) {
  const dir = path.join(cacheRoot, id);
  if (!existsSync(dir)) return [];
  const pages: Array<{ url: string; text: string; html: string }> = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
    const base = f.slice(0, -5);
    try {
      const meta = JSON.parse(readFileSync(path.join(dir, f), "utf8")) as { url: string; final_url?: string; status?: number };
      if (meta.status && meta.status >= 400) continue;
      const txtPath = path.join(dir, `${base}.txt`);
      if (!existsSync(txtPath)) continue;
      const htmlPath = path.join(dir, `${base}.html`);
      pages.push({
        url: meta.url,
        text: readFileSync(txtPath, "utf8"),
        html: existsSync(htmlPath) ? readFileSync(htmlPath, "utf8") : "",
      });
    } catch {
      /* skip unreadable cache entries */
    }
  }
  return pages;
}

function llmValueOf(ev: Record<string, unknown>): unknown {
  if ("llm_value" in ev) return ev.llm_value;
  // medium items with no rule_* keys came from the LLM only when the rule side was empty;
  // we can't tell for sure, so callers treat them as "llm or rule" and compare anyway.
  return undefined;
}

export function evaluate(reviewDir = path.join(ROOT, "data/review")) {
  const rows: Row[] = [];
  for (const f of readdirSync(reviewDir).filter((x) => x.endsWith(".json"))) {
    const review = JSON.parse(readFileSync(path.join(reviewDir, f), "utf8")) as {
      id: string; name?: string; url?: string; v2?: boolean; evidence?: Record<string, Record<string, unknown>>;
    };
    if (!review.v2 || !review.evidence) continue;
    const pages = loadCachedPages(review.id);
    if (!pages.length) continue;
    const rules = extractRulesMultiPage(pages, today, { name: review.name, link: review.url }) as Record<string, { value: unknown } | undefined>;
    for (const [field, ev] of Object.entries(review.evidence)) {
      const raw = llmValueOf(ev);
      if (raw === undefined) continue; // only score fields where the LLM side is known
      const n = normalizeLlmField(field, raw, String(ev.llm_quote ?? ev.quote ?? ""), today);
      if ("drop" in n) {
        rows.push({ id: review.id, field, llm: raw, rule: rules[field]?.value, outcome: "llm_dropped" });
        continue;
      }
      const llm = n.value;
      const r = rules[field]?.value;
      if (r === undefined) rows.push({ id: review.id, field, llm, outcome: "llm_only" });
      else rows.push({ id: review.id, field, rule: r, llm, outcome: valuesEqual(r, llm) ? "agree" : "disagree" });
    }
  }
  const count = (o: Row["outcome"]) => rows.filter((r) => r.outcome === o).length;
  return { rows, agree: count("agree"), disagree: count("disagree"), llm_only: count("llm_only"), llm_dropped: count("llm_dropped"), scored: rows.length };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const res = evaluate();
  if (asJson) {
    console.log(JSON.stringify(res, null, 2));
  } else {
    console.log(`today=${today} scored=${res.scored} agree=${res.agree} disagree=${res.disagree} llm_only=${res.llm_only} llm_dropped(past cycle etc.)=${res.llm_dropped}`);
    for (const r of res.rows.filter((x) => x.outcome === "disagree")) {
      console.log(`  ✗ ${r.id}.${r.field}: rule=${JSON.stringify(r.rule)} llm=${JSON.stringify(r.llm)}`);
    }
  }
}
