/**
 * Stages 3 & 4: Chunk-selected LLM extraction (4 field groups) + rule/LLM merge & confidence.
 */
import { z } from "zod";
import type { LlmClient } from "../../src/core/llm.js";
import { Extracted, normalizeGrades, toPatch, verifyQuotes, type ExtractedT, type WeakEvidenceItem } from "../extract-fields.js";
import { crawlActivityPages, type FetchMethod, type FetchedPage } from "./fetch.js";
import { extractRulesMultiPage, normalizeProposedDate, pageRelevance, type RuleEvidence, type RuleResultMap } from "./rules.js";

export interface PageChunk {
  source_url: string;
  text: string;
}

export interface FieldGroupSpec {
  id: "dates" | "cost" | "eligibility" | "format";
  fields: Array<keyof ExtractedT>;
  keywords: RegExp[];
  promptHint: string;
}

export const FIELD_GROUPS: FieldGroupSpec[] = [
  {
    id: "dates",
    fields: ["app_open", "app_deadline", "start", "end"],
    keywords: [
      /\b(deadline|apply by|due|closes?|opens?|application|date|dates|timeline|schedule|session)\b/i,
      /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|202\d)\b/i,
    ],
    promptHint: `- app_open, app_deadline, start, end: dates as YYYY-MM-DD for the NEXT upcoming cycle; if year is omitted on the page, infer the next upcoming year.
- A date with an explicit year that is already past belongs to an earlier cycle: return null for it.
- app_deadline is the deadline to APPLY or SUBMIT an entry — not reference letters, payments, deposits, housing or a scholarship.
- If the page lists several deadlines (rounds, contests, regions), return the earliest upcoming one and quote it.`,
  },
  {
    id: "cost",
    fields: ["fee_type", "cost", "aid"],
    keywords: [
      /\b(tuition|fee|fees|cost|pricing|free|stipend|paid|scholarship|financial aid|need-based|funded|usd|cad)\b/i,
      /\$\d+/,
    ],
    promptHint: `- fee_type: free (no program fee for the student) | paid (the family pays a program fee or tuition) | stipend (the student is paid a wage or stipend to take part)
  Prize money, scholarships awarded to winners, and "free to apply" do NOT decide fee_type: a contest that is free to enter is "free"; a camp that is free to apply but charges a program fee is "paid".
- cost: {min, max, currency USD|CAD} program fee the family pays; never a prize, scholarship amount, wage or college tuition
- aid: none | need_based | full_for_low_income (only if page explicitly states full/100%/no cost) | merit`,
  },
  {
    id: "eligibility",
    fields: ["grades", "citizenship", "international_ok", "selectivity", "acceptance_rate"],
    keywords: [
      /\b(grade|grades|eligible|eligibility|citizen|citizenship|resident|international|junior|senior|sophomore|freshman|selective|acceptance|admit)\b/i,
      /%/,
    ],
    promptHint: `- grades: list of eligible school grades as integers 6..12 (e.g. [9,10,11,12])
- citizenship: country codes only, e.g. ["US"], ["CA"], ["US","CA"], only if explicitly restricted (US permanent residents count as "US")
- international_ok: true/false only if explicitly stated
- selectivity: open | selective | highly_selective
- acceptance_rate: 0-1 only if the page states a percentage/rate`,
  },
  {
    id: "format",
    fields: ["hours_per_week", "total_weeks", "sessions_per_week", "residential", "city", "outputs", "discontinued"],
    keywords: [
      /\b(week|weeks|hour|hours|session|residential|dorm|housing|campus|online|virtual|city|certificate|award|stipend|discontinued|ended)\b/i,
    ],
    promptHint: `- hours_per_week, total_weeks, sessions_per_week: numbers (quote must include number + unit)
- residential: true if students live on site, false if commuter/day-only
- city: city where in-person sessions happen, null if online-only or not stated
- outputs: subset of [award, paper, college_credit, rec_letter, portfolio, certificate, stipend]
- discontinued: true only if the page says the program ended`,
  },
];

export function chunkPages(pages: Array<{ url: string; text: string }>, chunkSize = 600): PageChunk[] {
  const chunks: PageChunk[] = [];
  for (const pg of pages) {
    const lines = pg.text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
    let buf = "";
    for (const line of lines) {
      if (buf.length + line.length + 1 > chunkSize && buf.length >= 150) {
        chunks.push({ source_url: pg.url, text: buf.trim() });
        buf = line;
      } else {
        buf = buf ? `${buf}\n${line}` : line;
      }
      while (buf.length > chunkSize * 1.4) {
        chunks.push({ source_url: pg.url, text: buf.slice(0, chunkSize).trim() });
        buf = buf.slice(chunkSize - 80).trim();
      }
    }
    if (buf.trim()) chunks.push({ source_url: pg.url, text: buf.trim() });
  }
  return chunks;
}

export function selectTopChunks(chunks: PageChunk[], group: FieldGroupSpec, topK = 4): PageChunk[] {
  const scored = chunks.map((c, idx) => {
    let score = 0;
    for (const re of group.keywords) {
      const matches = c.text.match(new RegExp(re.source, re.flags.includes("g") ? re.flags : `${re.flags}g`));
      if (matches) score += Math.min(matches.length, 4) * 2;
    }
    return { c, score, idx };
  });
  return scored
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .slice(0, topK)
    .map((x) => x.c);
}

const GroupItemSchema = z
  .object({
    value: z.unknown().nullable().optional(),
    quote: z.string().nullable().optional(),
    source_url: z.string().nullable().optional(),
  })
  .nullable()
  .optional();

export type ConfidenceLevel = "high" | "medium" | "conflict";

const DATE_FIELDS = new Set(["app_open", "app_deadline", "start", "end"]);

/** Country codes from LLM text like ["US", "permanent resident", "Canadian citizens"]. */
export function normalizeCitizenship(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const out = new Set<string>();
  for (const x of v) {
    const t = String(x);
    if (/\b(US|U\.S\.|USA|United States|American)\b/i.test(t)) out.add("US");
    if (/\b(CA|Canada|Canadian)\b/i.test(t)) out.add("CA");
  }
  return out.size ? [...out].sort() : null;
}

/**
 * Put an LLM value on the same footing as the rules before comparing or keeping it.
 * Returns { drop: reason } for a value that must not be proposed (e.g. a past-cycle date).
 */
export function normalizeLlmField(
  field: string,
  value: unknown,
  quote: string,
  today: string,
): { value: unknown; year_inferred?: boolean } | { drop: string } {
  if (DATE_FIELDS.has(field) && typeof value === "string") {
    const n = normalizeProposedDate(value, quote, today);
    if (!n) return { drop: "not a YYYY-MM-DD date" };
    if ("stale" in n) {
      // an open date may lie in the past while applications are open
      if (field === "app_open") return { value };
      return { drop: "past cycle: the quoted date has already passed" };
    }
    return { value: n.iso, ...(n.year_inferred ? { year_inferred: true } : {}) };
  }
  if (field === "citizenship") {
    const c = normalizeCitizenship(value);
    return c ? { value: c } : { drop: "no country in citizenship value" };
  }
  if (field === "grades" && Array.isArray(value)) {
    const g = normalizeGrades(value as Array<number | string>);
    return g.length ? { value: g } : { drop: "no grade between 6 and 12" };
  }
  return { value };
}

export interface MergedEvidenceItem {
  value: unknown;
  quote: string;
  source_url: string;
  method?: FetchMethod;
  year_inferred?: boolean;
  confidence: ConfidenceLevel;
  note?: string;
  rule_value?: unknown;
  rule_quote?: string;
  rule_source_url?: string;
  llm_value?: unknown;
  llm_quote?: string;
  llm_source_url?: string;
}

export function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    const sa = [...a].map(String).sort();
    const sb = [...b].map(String).sort();
    return sa.length === sb.length && sa.every((v, i) => v === sb[i]);
  }
  if (typeof a === "object" && a !== null && typeof b === "object" && b !== null) {
    const oa = a as Record<string, unknown>;
    const ob = b as Record<string, unknown>;
    const ka = Object.keys(oa).sort();
    const kb = Object.keys(ob).sort();
    return ka.length === kb.length && ka.every((k, i) => k === kb[i] && valuesEqual(oa[k], ob[k]));
  }
  return false;
}

export function mergeRuleAndLlm(
  rules: RuleResultMap,
  llm: Record<string, { value: unknown; quote: string; source_url: string; year_inferred?: boolean }>,
  methodByUrl: Map<string, FetchMethod>,
): {
  mergedKept: ExtractedT;
  evidence: Record<string, MergedEvidenceItem>;
  conflicts: string[];
} {
  const allFields = new Set([...Object.keys(rules), ...Object.keys(llm)]);
  const mergedKept: Record<string, unknown> = {};
  const evidence: Record<string, MergedEvidenceItem> = {};
  const conflicts: string[] = [];

  for (const k of allFields) {
    const r = rules[k as keyof ExtractedT];
    const l = llm[k];
    if (r && l) {
      const inAlternatives = !valuesEqual(r.value, l.value) && (r.alternatives ?? []).some((a) => valuesEqual(a, l.value));
      if (inAlternatives) {
        // e.g. a page listing several contest deadlines: both sides are right, a person picks one
        mergedKept[k] = { value: l.value, quote: l.quote };
        evidence[k] = {
          value: l.value,
          quote: l.quote,
          source_url: l.source_url,
          method: methodByUrl.get(l.source_url),
          ...(l.year_inferred ? { year_inferred: true } : {}),
          confidence: "medium",
          note: `several values on the page: ${[r.value, ...(r.alternatives ?? [])].map(String).join(", ")}`,
          rule_value: r.value,
          rule_quote: r.quote,
          rule_source_url: r.source_url,
          llm_value: l.value,
          llm_quote: l.quote,
          llm_source_url: l.source_url,
        };
      } else if (valuesEqual(r.value, l.value)) {
        const chosenUrl = l.source_url || r.source_url;
        mergedKept[k] = { value: l.value, quote: l.quote };
        evidence[k] = {
          value: l.value,
          quote: l.quote,
          source_url: chosenUrl,
          method: methodByUrl.get(chosenUrl) ?? methodByUrl.get(r.source_url),
          ...(r.year_inferred || l.year_inferred ? { year_inferred: true } : {}),
          confidence: "high",
          rule_value: r.value,
          rule_quote: r.quote,
          rule_source_url: r.source_url,
          llm_value: l.value,
          llm_quote: l.quote,
          llm_source_url: l.source_url,
        };
      } else {
        conflicts.push(k);
        evidence[k] = {
          value: null,
          quote: l.quote,
          source_url: l.source_url,
          method: methodByUrl.get(l.source_url),
          confidence: "conflict",
          rule_value: r.value,
          rule_quote: r.quote,
          rule_source_url: r.source_url,
          llm_value: l.value,
          llm_quote: l.quote,
          llm_source_url: l.source_url,
        };
      }
    } else if (r) {
      mergedKept[k] = { value: r.value, quote: r.quote };
      evidence[k] = {
        value: r.value,
        quote: r.quote,
        source_url: r.source_url,
        method: methodByUrl.get(r.source_url),
        ...(r.year_inferred ? { year_inferred: true } : {}),
        confidence: "medium",
        ...(r.alternatives?.length ? { note: `several values on the page: ${[r.value, ...r.alternatives].map(String).join(", ")}` } : {}),
      };
    } else if (l) {
      mergedKept[k] = { value: l.value, quote: l.quote };
      evidence[k] = {
        value: l.value,
        quote: l.quote,
        source_url: l.source_url,
        method: methodByUrl.get(l.source_url),
        ...(l.year_inferred ? { year_inferred: true } : {}),
        confidence: "medium",
      };
    }
  }

  return { mergedKept: mergedKept as ExtractedT, evidence, conflicts };
}

export async function runV2Extraction(
  client: LlmClient | null,
  target: { id: string; name: string; link: string; candidate: boolean },
  opts: { force?: boolean; today?: string; rulesOnly?: boolean } = {},
) {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const { pages, discovered, errors } = await crawlActivityPages(target.id, target.link, { force: opts.force });
  if (pages.length === 0) {
    throw new Error(errors.map((e) => `${e.url}: ${e.error}`).join("; ") || "No pages fetched");
  }

  const pageByUrl = new Map<string, FetchedPage>();
  const methodByUrl = new Map<string, FetchMethod>();
  const methodCounts: Record<FetchMethod, number> = { fetch: 0, browser: 0, pdf: 0 };
  for (const pg of pages) {
    pageByUrl.set(pg.url, pg);
    methodByUrl.set(pg.url, pg.meta.method);
    methodCounts[pg.meta.method]++;
  }

  // Stage 2: rules
  const rawRules = extractRulesMultiPage(
    pages.map((pg) => ({ url: pg.url, text: pg.text, html: pg.html })),
    today,
    { name: target.name, link: target.link },
  );
  // Validate non-JSON-LD rule quotes with verifyQuotes against their source page
  const rules: RuleResultMap = {};
  const dropped_weak_evidence: WeakEvidenceItem[] = [];
  for (const [field, ev] of Object.entries(rawRules) as Array<[keyof ExtractedT, RuleEvidence]>) {
    if (ev.from_json_ld) {
      rules[field] = ev;
      continue;
    }
    const pgText = pageByUrl.get(ev.source_url)?.text ?? "";
    const parsed = Extracted.safeParse({ [field]: { value: ev.value, quote: ev.quote } });
    if (!parsed.success) continue;
    const v = verifyQuotes(parsed.data, pgText);
    if (v.kept[field]) {
      rules[field] = { ...ev, ...((v.kept[field] as { year_inferred?: boolean }).year_inferred ? { year_inferred: true } : {}) };
    } else {
      dropped_weak_evidence.push(...v.dropped_weak_evidence);
    }
  }

  // Stage 3: chunk-selected LLM calls
  const llmVerified: Record<string, { value: unknown; quote: string; source_url: string; year_inferred?: boolean }> = {};
  const dropped_unquoted: string[] = [];

  if (client && client.configured && !opts.rulesOnly) {
    // Only pages about this program go to the model (not the college's tuition page or a 404).
    const relevant = pages.filter((pg) => pageRelevance(pg, { name: target.name, link: target.link }) > 0);
    const chunks = chunkPages((relevant.length ? relevant : pages).map((pg) => ({ url: pg.url, text: pg.text })));
    for (const group of FIELD_GROUPS) {
      const top = selectTopChunks(chunks, group, 4);
      if (top.length === 0) continue;

      const contextText = top.map((c, i) => `[CHUNK ${i + 1}] SOURCE_URL: ${c.source_url}\n${c.text}`).join("\n\n---\n\n");
      const sys = `Today is ${today}. You extract facts about "${target.name}" from the provided official web page chunks.
Return ONLY JSON with keys from [${group.fields.join(", ")}].
For each key, return {"value": ..., "quote": "...", "source_url": "..."} where quote is an EXACT verbatim substring (>= 20 chars) copied from that chunk, and source_url is the chunk's SOURCE_URL. Use null if not stated. Never guess.
${group.promptHint}`;

      const GroupSchema = z.record(GroupItemSchema);
      try {
        const res = await client.chatJson("extract", sys, contextText, GroupSchema, { maxTokens: 900 });
        for (const field of group.fields) {
          const item = res[field];
          if (!item || item.value === null || item.value === undefined) continue;
          const srcUrl = item.source_url && pageByUrl.has(item.source_url) ? item.source_url : top[0]!.source_url;
          const pgText = pageByUrl.get(srcUrl)?.text ?? "";
          const parsed = Extracted.safeParse({ [field]: { value: item.value, quote: item.quote ?? null } });
          if (!parsed.success) {
            dropped_weak_evidence.push({
              field,
              value: item.value,
              quote: String(item.quote ?? ""),
              reason: `schema mismatch: ${parsed.error.issues[0]?.message ?? "invalid"}`,
            });
            continue;
          }
          const v = verifyQuotes(parsed.data, pgText);
          if (v.kept[field]) {
            const kItem = v.kept[field] as { value: unknown; quote: string; year_inferred?: boolean };
            const norm = normalizeLlmField(field, kItem.value, kItem.quote, today);
            if ("drop" in norm) {
              dropped_weak_evidence.push({ field, value: kItem.value, quote: kItem.quote, reason: norm.drop });
              continue;
            }
            llmVerified[field] = {
              value: norm.value,
              quote: kItem.quote,
              source_url: srcUrl,
              ...(kItem.year_inferred || norm.year_inferred ? { year_inferred: true } : {}),
            };
          } else {
            dropped_unquoted.push(...v.dropped_unquoted);
            dropped_weak_evidence.push(...v.dropped_weak_evidence);
          }
        }
      } catch {
        // continue with remaining groups & rule results if one LLM group call fails
      }
    }
  }

  // Stage 4: merge & confidence
  const { mergedKept, evidence, conflicts } = mergeRuleAndLlm(rules, llmVerified, methodByUrl);
  const { patch, fields } = toPatch(mergedKept);
  const sources = [...new Set([target.link, ...Object.values(evidence).map((e) => e.source_url).filter(Boolean)])];

  const review = {
    id: target.id,
    name: target.name,
    url: target.link,
    candidate: target.candidate,
    fetched_at: today,
    provider: client?.configured ? client.provider : "rules-only",
    model: client?.configured ? client.modelFor("extract") : "rules-only",
    v2: true,
    crawl_stats: {
      discovered_count: discovered.length,
      fetched_count: pages.length,
      methods: methodCounts,
      failed_urls: errors,
    },
    proposed_patch: { ...patch, last_verified: today, sources, verified_fields: fields },
    evidence,
    conflicts,
    dropped_unquoted: [...new Set(dropped_unquoted)],
    dropped_weak_evidence,
  };

  return { review, rulesCount: Object.keys(rules).length, llmCount: Object.keys(llmVerified).length, conflictsCount: conflicts.length, methodCounts };
}
