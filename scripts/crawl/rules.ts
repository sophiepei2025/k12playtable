/**
 * Stage 2: Deterministic rule + JSON-LD extraction (zero LLM calls).
 * Every extracted field carries { value, quote, source_url, year_inferred? }
 * where quote is a full sentence (>= 20 chars) from the page.
 */
import type { ExtractedT } from "../extract-fields.js";

export interface RuleEvidence {
  value: unknown;
  quote: string;
  source_url: string;
  year_inferred?: boolean;
  from_json_ld?: boolean;
}

export type RuleResultMap = Partial<Record<keyof ExtractedT, RuleEvidence>>;

const MONTHS: Record<string, number> = {
  january: 1, jan: 1,
  february: 2, feb: 2,
  march: 3, mar: 3,
  april: 4, apr: 4,
  may: 5,
  june: 6, jun: 6,
  july: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sep: 9, sept: 9,
  october: 10, oct: 10,
  november: 11, nov: 11,
  december: 12, dec: 12,
};

const pad2 = (n: number) => String(n).padStart(2, "0");

/** Extract the full sentence/line around `idx` (at least 20 chars if available). */
export function extractSentence(text: string, idx: number, maxLen = 280): string {
  // Split boundaries: newline, or `. ` / `! ` / `? ` followed by space/EOL
  let start = idx;
  while (start > 0 && idx - start < maxLen / 2) {
    const ch = text[start - 1];
    if (ch === "\n") break;
    if ((ch === "." || ch === "!" || ch === "?") && /\s/.test(text[start] ?? " ")) {
      // Avoid breaking on `p.m.`, `a.m.`, `U.S.`, `Dr.`
      const before = text.slice(Math.max(0, start - 4), start);
      if (!/(?:p\.m|a\.m|u\.s|dr|st|vs)$/i.test(before)) break;
    }
    start--;
  }
  let end = idx;
  while (end < text.length && end - start < maxLen) {
    const ch = text[end];
    if (ch === "\n") break;
    if ((ch === "." || ch === "!" || ch === "?") && (end + 1 >= text.length || /\s/.test(text[end + 1]!))) {
      const before = text.slice(Math.max(0, end - 3), end + 1);
      if (!/(?:p\.m\.|a\.m\.|u\.s\.)$/i.test(before)) {
        end++;
        break;
      }
    }
    end++;
  }
  return text.slice(start, end).replace(/\s+/g, " ").trim();
}

export function parseDateStr(
  raw: string,
  today = new Date().toISOString().slice(0, 10),
): { iso: string; year_inferred: boolean } | null {
  const isoMatch = raw.match(/\b(202\d)-(\d{2})-(\d{2})\b/);
  if (isoMatch) {
    return { iso: `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`, year_inferred: false };
  }
  const mdy = raw.match(
    /\b(january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(202\d))?\b/i,
  );
  if (!mdy) return null;
  const month = MONTHS[mdy[1].toLowerCase()];
  const day = Number(mdy[2]);
  if (!month || day < 1 || day > 31) return null;
  if (mdy[3]) {
    return { iso: `${mdy[3]}-${pad2(month)}-${pad2(day)}`, year_inferred: false };
  }
  // Infer next upcoming year >= today
  const tYear = Number(today.slice(0, 4));
  const candidateThis = `${tYear}-${pad2(month)}-${pad2(day)}`;
  const iso = candidateThis >= today ? candidateThis : `${tYear + 1}-${pad2(month)}-${pad2(day)}`;
  return { iso, year_inferred: true };
}

function extractJsonLd(html: string, sourceUrl: string, today: string): RuleResultMap {
  const out: RuleResultMap = {};
  if (!html) return out;
  const re = /<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  const targetTypes = new Set(["Event", "Course", "EducationalOccupationalProgram", "Offer"]);

  const visit = (node: unknown, rawSnippet: string) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item, rawSnippet);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (Array.isArray(obj["@graph"])) {
      for (const item of obj["@graph"]) visit(item, rawSnippet);
    }
    const t = obj["@type"];
    const types = Array.isArray(t) ? t : typeof t === "string" ? [t] : [];
    if (types.some((x) => targetTypes.has(String(x)))) {
      if (typeof obj.startDate === "string" && !out.start) {
        const d = parseDateStr(obj.startDate, today);
        if (d) out.start = { value: d.iso, quote: `JSON-LD startDate: ${obj.startDate}`, source_url: sourceUrl, year_inferred: d.year_inferred, from_json_ld: true };
      }
      if (typeof obj.endDate === "string" && !out.end) {
        const d = parseDateStr(obj.endDate, today);
        if (d) out.end = { value: d.iso, quote: `JSON-LD endDate: ${obj.endDate}`, source_url: sourceUrl, year_inferred: d.year_inferred, from_json_ld: true };
      }
      if (typeof obj.applicationDeadline === "string" && !out.app_deadline) {
        const d = parseDateStr(obj.applicationDeadline, today);
        if (d) out.app_deadline = { value: d.iso, quote: `JSON-LD applicationDeadline: ${obj.applicationDeadline}`, source_url: sourceUrl, year_inferred: d.year_inferred, from_json_ld: true };
      }
      const offer = obj.offers as Record<string, unknown> | undefined;
      if (offer && typeof offer === "object" && offer.price !== undefined && !out.cost) {
        const price = Number(offer.price);
        const cur = offer.priceCurrency === "CAD" ? "CAD" : "USD";
        if (Number.isFinite(price)) {
          if (price === 0 && !out.fee_type) {
            out.fee_type = { value: "free", quote: `JSON-LD Offer price: 0 ${cur}`, source_url: sourceUrl, from_json_ld: true };
          } else if (price > 0) {
            out.cost = { value: { min: price, max: price, currency: cur }, quote: `JSON-LD Offer price: ${price} ${cur}`, source_url: sourceUrl, from_json_ld: true };
          }
        }
      }
    }
  };

  for (const m of html.matchAll(re)) {
    try {
      const json = JSON.parse(m[1]);
      visit(json, m[1].slice(0, 200));
    } catch {
      // ignore invalid JSON-LD
    }
  }
  return out;
}

const DATE_TOKEN_RE =
  /\b(?:202\d-\d{2}-\d{2}|(?:january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)\.?\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s+202\d)?)\b/gi;

const DATE_RULES: Array<{ field: "app_deadline" | "app_open" | "start" | "end"; ctxRe: RegExp }> = [
  { field: "app_deadline", ctxRe: /\b(deadline|apply by|due|closes?|closing date|submissions? close|application deadline)\b/i },
  { field: "app_open", ctxRe: /\b(applications?\s+(?:will\s+be\s+)?(?:open|available)|opens on|registration opens|apply starting)\b/i },
  { field: "start", ctxRe: /\b(program dates?|camp dates?|session dates?|starts on|begins on|opening day|runs from)\b/i },
];

export function extractRulesFromPage(
  text: string,
  sourceUrl: string,
  html = "",
  today = new Date().toISOString().slice(0, 10),
): RuleResultMap {
  const out: RuleResultMap = extractJsonLd(html, sourceUrl, today);

  // 1. Dates within same sentence / ±120 chars of context keywords (preferring immediate left context)
  for (const m of text.matchAll(DATE_TOKEN_RE)) {
    const idx = m.index ?? 0;
    const leftCtx = text.slice(Math.max(0, idx - 80), idx);
    const window = text.slice(Math.max(0, idx - 120), Math.min(text.length, idx + m[0].length + 120));
    const parsed = parseDateStr(m[0], today);
    if (!parsed) continue;
    const sent = extractSentence(text, idx);
    if (sent.length < 20) continue;

    // Check immediate sentence / left context first so adjacent lines don't steal the label
    let matchedRule = DATE_RULES.find((rule) => !out[rule.field] && (rule.ctxRe.test(leftCtx) || rule.ctxRe.test(sent)));
    if (!matchedRule) {
      matchedRule = DATE_RULES.find((rule) => !out[rule.field] && rule.ctxRe.test(window));
    }
    if (matchedRule) {
      out[matchedRule.field] = {
        value: parsed.iso,
        quote: sent,
        source_url: sourceUrl,
        ...(parsed.year_inferred ? { year_inferred: true } : {}),
      };
    }
  }

  // 2. Cost ($ / USD / CAD) near tuition/fee/cost
  const COST_RE = /(?:\$|USD\s*|CAD\s*)(\d{1,3}(?:,\d{3})*(?:\.\d{2})?)(?:\s*(?:[-–—to]+)\s*(?:\$|USD\s*|CAD\s*)?(\d{1,3}(?:,\d{3})*(?:\.\d{2})?))?/gi;
  const COST_CTX_RE = /\b(tuition|program fee|registration fee|cost|fee)\b/i;
  for (const m of text.matchAll(COST_RE)) {
    if (out.cost) break;
    const idx = m.index ?? 0;
    const window = text.slice(Math.max(0, idx - 120), Math.min(text.length, idx + m[0].length + 120));
    if (!COST_CTX_RE.test(window)) continue;
    const sent = extractSentence(text, idx);
    if (sent.length < 20) continue;
    const min = Number(m[1].replace(/,/g, ""));
    const max = m[2] ? Number(m[2].replace(/,/g, "")) : min;
    if (!Number.isFinite(min) || min <= 0 || max < min || max > 100_000) continue;
    // Ignore hourly wages / scholarships / prizes
    if (/\b(per hour|\/hr|hourly|prize|scholarship|award|stipend|grant)\b/i.test(sent)) continue;
    const cur = /\bCAD\b|C\$/i.test(sent) ? "CAD" : "USD";
    out.cost = { value: { min, max, currency: cur }, quote: sent, source_url: sourceUrl };
    if (!out.fee_type) {
      out.fee_type = { value: "paid", quote: sent, source_url: sourceUrl };
    }
  }

  // 3. Free / Stipend
  if (!out.fee_type) {
    const stipM = text.match(/\b(paid internship|receives? a stipend|stipend of \$?\d+|paid \$?\d+ per hour|\$\d+\/hr)\b/i);
    if (stipM && stipM.index !== undefined) {
      const sent = extractSentence(text, stipM.index);
      if (sent.length >= 20) out.fee_type = { value: "stipend", quote: sent, source_url: sourceUrl };
    }
  }
  if (!out.fee_type) {
    const freeM = text.match(/\b(free of charge|tuition[- ]free|no cost|zero cost|no application fee|no program fee|completely free|free to participate|free to attend|fully funded)\b/i);
    if (freeM && freeM.index !== undefined) {
      const sent = extractSentence(text, freeM.index);
      if (sent.length >= 20) out.fee_type = { value: "free", quote: sent, source_url: sourceUrl };
    }
  }

  // 4. Grades ("grades 9-12", "rising juniors", etc.)
  if (!out.grades) {
    const grRange = text.match(/\bgrades?\s+(\d{1,2})\s*(?:-|–|—|to|through)\s*(\d{1,2})\b/i);
    if (grRange && grRange.index !== undefined) {
      const a = Number(grRange[1]);
      const b = Number(grRange[2]);
      const grades = [];
      for (let g = Math.max(6, Math.min(a, b)); g <= Math.min(12, Math.max(a, b)); g++) grades.push(g);
      const sent = extractSentence(text, grRange.index);
      if (grades.length && sent.length >= 20) {
        out.grades = { value: grades, quote: sent, source_url: sourceUrl };
      }
    } else {
      const risingM = text.match(/\b(rising\s+(?:high school\s+)?(freshmen|sophomores|juniors|seniors)|high school\s+(juniors|seniors))\b/i);
      if (risingM && risingM.index !== undefined) {
        const sent = extractSentence(text, risingM.index);
        const s = risingM[0].toLowerCase();
        const grades: number[] = [];
        if (s.includes("rising") && s.includes("junior")) grades.push(10);
        else if (s.includes("rising") && s.includes("senior")) grades.push(11);
        else if (s.includes("junior")) grades.push(11);
        else if (s.includes("senior")) grades.push(12);
        if (grades.length && sent.length >= 20) {
          out.grades = { value: grades, quote: sent, source_url: sourceUrl };
        }
      }
    }
  }

  // 5. Eligibility: international_ok & citizenship
  const intlOpenM = text.match(/\b(open to international students|international students are welcome|students worldwide|all nationalities)\b/i);
  if (intlOpenM && intlOpenM.index !== undefined) {
    const sent = extractSentence(text, intlOpenM.index);
    if (sent.length >= 20) out.international_ok = { value: true, quote: sent, source_url: sourceUrl };
  } else {
    const citM = text.match(/\b(?:U\.S\.|US|United States|Canadian)\s+citizens?(?:\s+or\s+(?:legal\s+)?permanent\s+residents?)?/i);
    if (citM && citM.index !== undefined) {
      const sent = extractSentence(text, citM.index);
      if (sent.length >= 20) {
        const isCA = /canadian/i.test(citM[0]);
        out.citizenship = { value: [isCA ? "CA" : "US"], quote: sent, source_url: sourceUrl };
        if (!out.international_ok && /\b(only|must be)\b/i.test(sent)) {
          out.international_ok = { value: false, quote: sent, source_url: sourceUrl };
        }
      }
    }
  }

  // 6. Numeric durations (hours_per_week, total_weeks)
  const hrsM = text.match(/\b(\d{1,2})\s*(?:[-–—to]+\s*\d{1,2}\s*)?hours?\s*(?:per|a|\/)\s*week\b/i);
  if (hrsM && hrsM.index !== undefined) {
    const sent = extractSentence(text, hrsM.index);
    const val = Number(hrsM[1]);
    if (sent.length >= 20 && val > 0 && val <= 80) {
      out.hours_per_week = { value: val, quote: sent, source_url: sourceUrl };
    }
  }
  const WORD_TO_NUM: Record<string, number> = {
    one: 1, two: 2, three: 3, four: 4, five: 5, six: 6,
    seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  };
  const wksM = text.match(/\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*-?\s*weeks?\b/i);
  if (wksM && wksM.index !== undefined) {
    const sent = extractSentence(text, wksM.index);
    const rawW = wksM[1].toLowerCase();
    const val = WORD_TO_NUM[rawW] ?? Number(rawW);
    if (sent.length >= 20 && val > 0 && val <= 52) {
      out.total_weeks = { value: val, quote: sent, source_url: sourceUrl };
    }
  }

  return out;
}

/** Merge rule results across multiple crawled pages (homepage + subpages), keeping first high-quality hit per field. */
export function extractRulesMultiPage(
  pages: Array<{ url: string; text: string; html?: string }>,
  today = new Date().toISOString().slice(0, 10),
): RuleResultMap {
  const merged: RuleResultMap = {};
  for (const pg of pages) {
    const res = extractRulesFromPage(pg.text, pg.url, pg.html ?? "", today);
    for (const [k, v] of Object.entries(res) as Array<[keyof ExtractedT, RuleEvidence]>) {
      if (!merged[k]) merged[k] = v;
    }
  }
  return merged;
}
