/**
 * Stage 2: Deterministic rule + JSON-LD extraction (zero LLM calls).
 * Every extracted field carries { value, quote, source_url, year_inferred? }
 * where quote is a full sentence (>= 20 chars) from the page.
 *
 * v2.1 (2026-12-14), from the pilot's 37 rule/LLM disagreements:
 * - dates are labelled per date token by the nearest keyword ("opened Nov 19 and close Jan 12"
 *   gives open=Nov 19, deadline=Jan 12), ranges ("Dec 14 through Feb 15", "July 4–30") are paired;
 * - past-cycle dates are dropped (explicit year before today, or a yearless date in a sentence
 *   that names an older year), and several upcoming deadlines are kept as `alternatives`;
 * - inferred years are made consistent: open <= deadline <= start <= end;
 * - prize, scholarship and award money never makes a program "paid";
 * - grades come from eligibility wording, unioned across levels on the best page;
 * - citizenship lists every country in the sentence;
 * - pages that are not about the program (same domain, other program) are ignored.
 */
import type { ExtractedT } from "../extract-fields.js";
import { scoreUrl } from "./discover.js";

export interface RuleEvidence {
  value: unknown;
  quote: string;
  source_url: string;
  year_inferred?: boolean;
  from_json_ld?: boolean;
  /** Other upcoming values found for the same field (e.g. several contest deadlines). */
  alternatives?: unknown[];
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
const MONTH_NAMES = "january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec";

const pad2 = (n: number) => String(n).padStart(2, "0");
const isoOf = (y: number, m: number, d: number) => `${y}-${pad2(m)}-${pad2(d)}`;
const addYears = (iso: string, n: number) => `${Number(iso.slice(0, 4)) + n}${iso.slice(4)}`;

/** Extract the full sentence/line around `idx` (at least 20 chars if available). */
export function extractSentence(text: string, idx: number, maxLen = 280): string {
  let start = idx;
  while (start > 0 && idx - start < maxLen / 2) {
    const ch = text[start - 1];
    if (ch === "\n") break;
    if ((ch === "." || ch === "!" || ch === "?") && /\s/.test(text[start] ?? " ")) {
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
  const isoMatch = raw.match(/\b(20\d\d)-(\d{2})-(\d{2})\b/);
  if (isoMatch) return { iso: `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`, year_inferred: false };
  const mdy = raw.match(new RegExp(`\\b(${MONTH_NAMES})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d\\d))?\\b`, "i"));
  if (!mdy) return null;
  const month = MONTHS[mdy[1]!.toLowerCase()];
  const day = Number(mdy[2]);
  if (!month || day < 1 || day > 31) return null;
  if (mdy[3]) return { iso: isoOf(Number(mdy[3]), month, day), year_inferred: false };
  const tYear = Number(today.slice(0, 4));
  const candidateThis = isoOf(tYear, month, day);
  return { iso: candidateThis >= today ? candidateThis : isoOf(tYear + 1, month, day), year_inferred: true };
}

/**
 * Make an LLM-proposed date follow the same cycle rules as the rules:
 * explicit year in the quote and before today → stale (null); no year in the quote → next upcoming.
 */
export function normalizeProposedDate(
  value: string,
  quote: string,
  today = new Date().toISOString().slice(0, 10),
): { iso: string; year_inferred: boolean } | { stale: true } | null {
  if (!/^20\d\d-\d{2}-\d{2}$/.test(value)) return null;
  const quoteHasYear = /\b20\d\d\b/.test(quote);
  if (value >= today) return { iso: value, year_inferred: !quoteHasYear };
  if (quoteHasYear) return { stale: true };
  let iso = value;
  while (iso < today) iso = addYears(iso, 1);
  return { iso, year_inferred: true };
}

// ---------------------------------------------------------------- JSON-LD
function extractJsonLd(html: string, sourceUrl: string, today: string): RuleResultMap {
  const out: RuleResultMap = {};
  if (!html) return out;
  const re = /<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  const targetTypes = new Set(["Event", "Course", "EducationalOccupationalProgram", "Offer"]);
  const upcoming = (raw: string) => {
    const d = parseDateStr(raw, today);
    return d && d.iso >= today ? d : null;
  };

  const visit = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const obj = node as Record<string, unknown>;
    if (Array.isArray(obj["@graph"])) for (const item of obj["@graph"]) visit(item);
    const t = obj["@type"];
    const types = Array.isArray(t) ? t : typeof t === "string" ? [t] : [];
    if (!types.some((x) => targetTypes.has(String(x)))) return;
    const dates: Array<["start" | "end" | "app_deadline", string]> = [
      ["start", "startDate"],
      ["end", "endDate"],
      ["app_deadline", "applicationDeadline"],
    ];
    for (const [field, key] of dates) {
      if (typeof obj[key] === "string" && !out[field]) {
        const d = upcoming(obj[key] as string);
        if (d) out[field] = { value: d.iso, quote: `JSON-LD ${key}: ${obj[key]}`, source_url: sourceUrl, year_inferred: d.year_inferred, from_json_ld: true };
      }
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
  };

  for (const m of html.matchAll(re)) {
    try {
      visit(JSON.parse(m[1]!));
    } catch {
      /* ignore invalid JSON-LD */
    }
  }
  return out;
}

// ---------------------------------------------------------------- dates
type DateField = "app_open" | "app_deadline" | "start" | "end";

const DATE_TOKEN_RE = new RegExp(
  `\\b(?:20\\d\\d-\\d{2}-\\d{2}|(?:${MONTH_NAMES})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+20\\d\\d)?)\\b`,
  "gi",
);
/** Second half of a range: "– July 30", "to Aug 2, 2027", or a bare day "–30" after "July 4". */
const RANGE_TAIL_RE = new RegExp(
  `^\\s*,?\\s*(?:-|–|—|to|through|thru|until)\\s*(?:((?:${MONTH_NAMES})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s+20\\d\\d)?)|(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(20\\d\\d))?)\\b`,
  "i",
);

/** Deadlines that are not the application deadline. */
const OTHER_DEADLINE_RE = /\b(reference|recommendation|letters?|payments?|deposits?|tuition|housing|refunds?|withdraw\w*|transcripts?|scholarships?|bursar\w*|financial aid|ordering deadline for schools in)\b/i;
/** Org-wide pages: their grade range and "free" claims describe the organisation, not this program. */
const ORG_PAGE_RE = /\/(about|about[-_]us|who[-_]we[-_]are|mission|our[-_]story|history|impact)(\/|$)/i;
/** Pages whose dates belong to something else on the same site (a scholarship, donations, jobs). */
const OFF_TOPIC_DATE_PAGE_RE = /\/(scholarships?|awards?|donat\w*|give|giving|volunteer\w*|careers?|jobs?|news|events?\/past|alumni|financial[-_]?aid|cost[-_]?financial[-_]?aid)(\/|$)/i;
const PAST_TENSE_RE = /^(closed|opened|ended|was due|were due)$/i;
const SESSION_CTX_RE = /\b(sessions?|program|camp|course|dates?|weeks?|residential|commuter|cohort|term|live-in|on campus|days on)\b/i;

const APP_CTX_RE = /\b(applications?|apply|applying|registration|register|submissions?|submit|nominations?|entries|entry)\b/i;
const KW: Array<{ kind: "open" | "deadline" | "start" | "end"; re: RegExp }> = [
  { kind: "deadline", re: /\b(deadlines?|due|closes?|closed|closing|close on|apply by|submit by|until|no later than|last day to (?:apply|register|submit)|postmarked by)\b/gi },
  { kind: "open", re: /\b(opens?|opened|opening|now open|available|launch(?:es|ed)?|begins? accepting|starts? accepting|accepting applications)\b/gi },
  { kind: "start", re: /\b(program dates?|camp dates?|session dates?|starts?|begins?|kick-?off|first day|arrival|move-in|runs? from|takes place|held on)\b/gi },
  { kind: "end", re: /\b(ends?|concludes?|final day|departure|closing ceremony)\b/gi },
];

interface KwHit { kind: "open" | "deadline" | "start" | "end"; pos: number; end: number }
function keywordHits(s: string): KwHit[] {
  const hits: KwHit[] = [];
  for (const { kind, re } of KW) for (const m of s.matchAll(re)) hits.push({ kind, pos: m.index ?? 0, end: (m.index ?? 0) + m[0].length });
  return hits.sort((a, b) => a.pos - b.pos);
}

function toField(kind: KwHit["kind"], appCtx: boolean): DateField {
  if (kind === "deadline") return "app_deadline";
  if (kind === "open") return appCtx ? "app_open" : "start";
  if (kind === "start") return "start";
  return "end";
}

export interface DateCandidate {
  field: DateField;
  iso: string;
  year_inferred: boolean;
  quote: string;
  source_url: string;
}

/**
 * Label every date token in a line by the closest keyword on its left (same clause, up to 70 chars,
 * not crossing another date) or, for table rows like "September 16 | Submission Window Opens",
 * the first keyword within 40 chars on its right.
 */
export function dateCandidatesFromText(text: string, sourceUrl: string, today: string): { candidates: DateCandidate[]; stale: string[] } {
  const candidates: DateCandidate[] = [];
  const stale: string[] = [];
  const tYear = Number(today.slice(0, 4));
  const lines = text.split(/\n+/);
  for (let li = 0; li < lines.length; li++) {
    const line = lines[li]!;
    if (!DATE_TOKEN_RE.test(line)) continue;
    DATE_TOKEN_RE.lastIndex = 0;
    const tokens = [...line.matchAll(DATE_TOKEN_RE)].map((m) => ({ s: m[0], pos: m.index ?? 0, end: (m.index ?? 0) + m[0].length }));
    const hits = keywordHits(line);
    const consumed = new Set<number>();
    for (let i = 0; i < tokens.length; i++) {
      if (consumed.has(i)) continue;
      const tok = tokens[i]!;
      const sent = extractSentence(line, tok.pos);
      if (sent.length < 20) continue;
      const appCtx = APP_CTX_RE.test(sent);
      const prevEnd = i > 0 ? tokens[i - 1]!.end : 0;
      const leftFrom = Math.max(prevEnd, tok.pos - 70);
      const left = hits.filter((h) => h.pos >= leftFrom && h.end <= tok.pos).pop();
      const nextStart = i + 1 < tokens.length ? tokens[i + 1]!.pos : line.length;
      const right = hits.find((h) => h.pos >= tok.end && h.pos <= Math.min(tok.end + 40, nextStart));

      // An older year named in the sentence with a yearless date = last cycle's page.
      const named = [...sent.matchAll(/\b(20\d\d)\b/g)].map((m) => Number(m[1]));
      const p1 = parseDateStr(tok.s, today);
      if (!p1) continue;
      const pastCycle = (p: { iso: string; year_inferred: boolean }) =>
        (!p.year_inferred && p.iso < today) || (p.year_inferred && named.length > 0 && Math.max(...named) < tYear);

      // Range: "<date> – <date|day>"
      const tail = line.slice(tok.end).match(RANGE_TAIL_RE);
      if (tail) {
        const yearInTail = tail[3] ?? tail[1]?.match(/20\d\d/)?.[0];
        let secondRaw = tail[1] ?? `${tok.s.match(new RegExp(MONTH_NAMES, "i"))?.[0] ?? ""} ${tail[2]}`;
        if (yearInTail && !/20\d\d/.test(secondRaw)) secondRaw += `, ${yearInTail}`;
        let first = p1;
        if (yearInTail && first.year_inferred) first = parseDateStr(`${tok.s}, ${yearInTail}`, today) ?? first;
        const second = parseDateStr(secondRaw, today);
        if (second) {
          const j = tokens.findIndex((t, k) => k > i && t.pos >= tok.end && t.pos <= tok.end + tail[0].length);
          if (j > i) consumed.add(j);
          let a = first;
          let b = second;
          if (b.iso < a.iso && b.year_inferred) b = { ...b, iso: addYears(b.iso, 1) };
          if (pastCycle(b)) {
            stale.push(sent);
            continue;
          }
          const prevLine = li > 0 && i === 0 ? lines[li - 1]!.trim() : "";
          const prevCtx = prevLine.length <= 60 && !/\d{4}-\d{2}|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d/i.test(prevLine) ? prevLine : "";
          const kind = left?.kind ?? right?.kind ?? (prevCtx ? keywordHits(prevCtx).pop()?.kind : undefined);
          // a bare "May 6 - May 21, 2027" with no keyword or session word nearby says nothing
          if (!kind && !appCtx && !SESSION_CTX_RE.test(sent) && !SESSION_CTX_RE.test(prevCtx)) continue;
          if (appCtx && OTHER_DEADLINE_RE.test(sent)) continue;
          const pair: [DateField, DateField] =
            appCtx && kind !== "start" ? ["app_open", "app_deadline"] : ["start", "end"];
          candidates.push({ field: pair[0], iso: a.iso, year_inferred: a.year_inferred, quote: sent, source_url: sourceUrl });
          candidates.push({ field: pair[1], iso: b.iso, year_inferred: b.year_inferred, quote: sent, source_url: sourceUrl });
          continue;
        }
      }

      // Label on the line above ("Application deadline:" / "January 6, 2027"): only for the line's first date.
      // ...or on the line below, for timelines laid out as "November 1" / "Submission deadline".
      let above: { kind: KwHit["kind"]; word: string; line: string } | undefined;
      if (!left && !right && i === 0 && tok.pos < 20) {
        for (const near of [lines[li - 1], tokens.length === 1 && line.trim().length <= 40 ? lines[li + 1] : undefined]) {
          const t = near?.trim() ?? "";
          if (!t || t.length > 60) continue;
          DATE_TOKEN_RE.lastIndex = 0;
          if (DATE_TOKEN_RE.test(t)) continue;
          const h = keywordHits(t).pop();
          if (h) {
            above = { kind: h.kind, word: t.slice(h.pos, h.end), line: t };
            break;
          }
        }
        DATE_TOKEN_RE.lastIndex = 0;
      }
      const hit = left ?? right ?? (above ? { kind: above.kind, pos: 0, end: 0 } : undefined);
      if (!hit) continue;
      const field = toField(hit.kind, appCtx);
      const word = above ? above.word : line.slice(hit.pos, hit.end);
      const ctxSent = above ? `${above.line} ${sent}` : sent;
      // "The Summer Challenge closed August 31." — a yearless date in the past tense is last cycle's.
      if (p1.year_inferred && PAST_TENSE_RE.test(word) && field !== "app_open") {
        stale.push(sent);
        continue;
      }
      // An open date already past is normal while applications are open (the deadline decides),
      // but not when the sentence itself names an older cycle ("Our 2024 ... opened January 8th").
      const namesOlderCycle = p1.year_inferred && named.length > 0 && Math.max(...named) < tYear;
      if ((field !== "app_open" && pastCycle(p1)) || (field === "app_open" && namesOlderCycle)) {
        stale.push(sent);
        continue;
      }
      if (field === "app_deadline" && OTHER_DEADLINE_RE.test(sent)) continue;
      candidates.push({ field: above && APP_CTX_RE.test(ctxSent) && field === "start" && above.kind === "open" ? "app_open" : field, iso: p1.iso, year_inferred: p1.year_inferred, quote: sent, source_url: sourceUrl });
    }
  }
  return { candidates, stale };
}

/** Pick one value per date field and make inferred years consistent (open <= deadline <= start <= end). */
export function chooseDates(all: DateCandidate[], today: string): RuleResultMap {
  const out: RuleResultMap = {};
  const onTopic = all.filter((c) => !OFF_TOPIC_DATE_PAGE_RE.test(new URL(c.source_url, "https://x.invalid").pathname));
  const candidates = onTopic.length ? onTopic : all;
  const by = (f: DateField) => candidates.filter((c) => c.field === f).sort((a, b) => a.iso.localeCompare(b.iso));
  const upcoming = (f: DateField) => by(f).filter((c) => c.iso >= today);
  const pick = (c: DateCandidate | undefined, all: DateCandidate[]): RuleEvidence | undefined => {
    if (!c) return undefined;
    const alts = [...new Set(all.map((x) => x.iso).filter((iso) => iso !== c.iso))];
    return {
      value: c.iso,
      quote: c.quote,
      source_url: c.source_url,
      ...(c.year_inferred ? { year_inferred: true } : {}),
      ...(alts.length ? { alternatives: alts } : {}),
    };
  };

  const deadlines = upcoming("app_deadline");
  const deadline = deadlines[0];
  if (deadline) out.app_deadline = pick(deadline, deadlines);

  // open: the latest open date on or before the chosen deadline (it may already be past); else earliest upcoming
  const opens = by("app_open");
  const open = deadline ? opens.filter((c) => c.iso <= deadline.iso).pop() ?? undefined : opens.find((c) => c.iso >= today);
  if (open) out.app_open = pick(open, opens);

  const starts = upcoming("start").filter((c) => !deadline || c.iso >= deadline.iso);
  const start = starts[0] ?? (deadline ? undefined : upcoming("start")[0]);
  if (start) out.start = pick(start, starts);

  const ends = upcoming("end").filter((c) => !start || c.iso >= start.iso);
  if (ends[0]) out.end = pick(ends[0], ends);
  return out;
}

// ---------------------------------------------------------------- money
const NOT_A_FEE_RE = /\b(prizes?|awards?|awarded|scholarships?|winners?|grants?|stipends?|salary|wages?|earn|per hour|\/hr|hourly|paid internship|cash|donat\w*|raised?|funding of|covers?|toward(?:s)? the cost|offset|reimburs\w*)\b/i;
const FEE_CTX_RE = /\b(tuition|program fee|registration fee|participation fee|application fee|course fee|camp fee|costs?|fees?|price)\b/i;
const COST_RE = /(?:C?\$|USD\s*|CAD\s*)(\d{1,3}(?:,\d{3})*(?:\.\d{2})?)(?:\s*(?:-|–|—|to)\s*(?:C?\$|USD\s*|CAD\s*)?(\d{1,3}(?:,\d{3})*(?:\.\d{2})?))?/gi;
const STIPEND_RE = /\b(?:paid internship|receives? a stipend|stipend of|students (?:are|will be) paid|(?:paid|earn|earns|earning) \$?\d+(?:\.\d+)?\s*(?:\/|per|an)\s*(?:hr|hour))\b|\$\d+(?:\.\d+)?\s*(?:\/|per)\s*(?:hr|hour)\b/i;
// "free to apply" / "no application fee" only says the application is free, not the program.
const FREE_RE = /\b(free of charge|tuition[- ]free|at no cost|no cost to (?:students|participants|families)|zero cost|no (?:program|registration|participation|tuition) fee|completely free|free to (?:participate|attend|enter|join)|fully funded|there is no (?:cost|fee|charge) to (?:participate|attend|enter|join))\b/i;

// ---------------------------------------------------------------- grades
const GRADE_ELIG_RE = /\b(eligib\w*|open to|students? in grades?|must be|currently|entering|rising|completing|applicants?|for students|participants?|who are in|enrolled in|levels?|during program participation|designed for|intended for)\b/i;
function gradesFromSentence(s: string): number[] {
  const out = new Set<number>();
  const add = (a: number, b: number) => {
    for (let g = Math.min(a, b); g <= Math.max(a, b); g++) out.add(g);
  };
  for (const m of s.matchAll(/\bgrades?\s+(\d{1,2})\s*(?:-|–|—|to|through|thru)\s*(\d{1,2})\b/gi)) add(Number(m[1]), Number(m[2]));
  for (const m of s.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s*(?:-|–|—|to|through)\s*(\d{1,2})(?:st|nd|rd|th)\s+grades?\b/gi)) add(Number(m[1]), Number(m[2]));
  for (const m of s.matchAll(/\bgrades?\s+((?:\d{1,2}\s*(?:,|\/|and|or|&)\s*)+\d{1,2})\b/gi)) for (const n of m[1]!.match(/\d{1,2}/g) ?? []) out.add(Number(n));
  for (const m of s.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)\s+(?:or|and|&|,)\s+(\d{1,2})(?:st|nd|rd|th)\s+grades?\b/gi)) {
    out.add(Number(m[1]));
    out.add(Number(m[2]));
  }
  for (const m of s.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)\s+grade(?:rs)?\b/gi)) out.add(Number(m[1]));
  for (const m of s.matchAll(/\bgrade\s+(\d{1,2})\b(?!\s*(?:-|–|—|to|through))/gi)) out.add(Number(m[1]));
  if (out.size === 0) {
    // Class names: "junior or senior" = 11, 12. "Rising juniors" (= finishing grade 10) only when no plain class word is given.
    const CLASS: Record<string, number> = { freshman: 9, freshmen: 9, sophomore: 10, sophomores: 10, junior: 11, juniors: 11, senior: 12, seniors: 12 };
    const plain = [...s.matchAll(/\b(?<!rising\s)(?<!rising high school\s)(freshm[ae]n|sophomores?|juniors?|seniors?)\b/gi)].map((m) => CLASS[m[1]!.toLowerCase()]!);
    if (plain.length && /\bhigh school\b|\b(?:junior|senior|sophomore|freshman)s?\s+(?:or|and|&)\s+(?:junior|senior|sophomore)/i.test(s)) {
      for (const g of plain) out.add(g);
    } else {
      for (const m of s.matchAll(/\brising\s+(?:high school\s+)?(freshm[ae]n|sophomores?|juniors?|seniors?)\b/gi)) out.add(CLASS[m[1]!.toLowerCase()]! - 1);
    }
  }
  return [...out].filter((g) => g >= 6 && g <= 12).sort((a, b) => a - b);
}

// ---------------------------------------------------------------- citizenship
const US_CIT_RE = /\b(U\.\s?S\.|US|United States|American)\s+(?:or\s+\w+\s+)?citizens?|\bU\.\s?S\.\s+(?:citizens?\s+or\s+)?(?:legal\s+)?permanent\s+residents?|\bU\.S\.\s+or\s+Canadian\s+citizens?/i;
const CA_CIT_RE = /\bCanadian\s+citizens?|\bcitizens?\s+(?:or\s+permanent\s+residents?\s+)?of\s+Canada|\bpermanent\s+residents?\s+of\s+Canada|\b(?:U\.\s?S\.|United States)\s+or\s+Canadian\b/i;

/** Rule extraction for one page. Later pages never overwrite earlier ones; use extractRulesMultiPage for ranking. */
export function extractRulesFromPage(
  text: string,
  sourceUrl: string,
  html = "",
  today = new Date().toISOString().slice(0, 10),
): RuleResultMap {
  const out: RuleResultMap = extractJsonLd(html, sourceUrl, today);

  // 1. dates
  const { candidates } = dateCandidatesFromText(text, sourceUrl, today);
  for (const [k, v] of Object.entries(chooseDates(candidates, today)) as Array<[keyof ExtractedT, RuleEvidence]>) {
    if (!out[k]) out[k] = v;
  }

  // 2. cost: money in a sentence that talks about a fee, and not about prizes/scholarships/wages
  for (const m of text.matchAll(COST_RE)) {
    if (out.cost) break;
    const idx = m.index ?? 0;
    const sent = extractSentence(text, idx);
    if (sent.length < 20 || !FEE_CTX_RE.test(sent) || NOT_A_FEE_RE.test(sent)) continue;
    const min = Number(m[1]!.replace(/,/g, ""));
    const max = m[2] ? Number(m[2].replace(/,/g, "")) : min;
    if (!Number.isFinite(min) || min <= 0 || max < min || max > 100_000) continue;
    const cur = /\bCAD\b|C\$/i.test(sent) ? "CAD" : "USD";
    out.cost = { value: { min, max, currency: cur }, quote: sent, source_url: sourceUrl };
    if (!out.fee_type) out.fee_type = { value: "paid", quote: sent, source_url: sourceUrl };
  }

  // 3. stipend before free: a paid internship that is also "free" is a stipend
  if (!out.fee_type) {
    const stipM = text.match(STIPEND_RE);
    if (stipM?.index !== undefined) {
      const sent = extractSentence(text, stipM.index);
      if (sent.length >= 20) out.fee_type = { value: "stipend", quote: sent, source_url: sourceUrl };
    }
  }
  if (!out.fee_type) {
    const freeM = text.match(FREE_RE);
    if (freeM?.index !== undefined) {
      const sent = extractSentence(text, freeM.index);
      if (sent.length >= 20 && !/\bteachers?\b/i.test(sent)) out.fee_type = { value: "free", quote: sent, source_url: sourceUrl };
    }
  }

  // 4. grades: union of the eligibility sentences on this page
  const gradeSents = new Map<string, number[]>();
  for (const m of text.matchAll(/\b(grades?|\d{1,2}(?:st|nd|rd|th)\s+grade|rising\s+(?:high school\s+)?(?:freshm[ae]n|sophomores?|juniors?|seniors?)|high school\s+(?:freshm[ae]n|sophomores?|juniors?|seniors?))\b/gi)) {
    const sent = extractSentence(text, m.index ?? 0);
    if (sent.length < 20 || gradeSents.has(sent)) continue;
    const g = gradesFromSentence(sent);
    const ordinalList = (sent.match(/\b\d{1,2}(?:st|nd|rd|th)\s+grade\b/gi) ?? []).length >= 2;
    if (!GRADE_ELIG_RE.test(sent) && !ordinalList) continue;
    if (g.length) gradeSents.set(sent, g);
  }
  if (gradeSents.size && !out.grades) {
    const union = [...new Set([...gradeSents.values()].flat())].sort((a, b) => a - b);
    const [quote] = [...gradeSents.entries()].sort((a, b) => b[1].length - a[1].length)[0]!;
    out.grades = { value: union, quote, source_url: sourceUrl };
  }

  // 5. eligibility
  const intlOpenM = text.match(/\b(open to international students|international students are (?:welcome|eligible)|students worldwide|all nationalities|students from any country)\b/i);
  if (intlOpenM?.index !== undefined) {
    const sent = extractSentence(text, intlOpenM.index);
    if (sent.length >= 20) out.international_ok = { value: true, quote: sent, source_url: sourceUrl };
  } else {
    const citM = text.match(new RegExp(`${US_CIT_RE.source}|${CA_CIT_RE.source}`, "i"));
    if (citM?.index !== undefined) {
      const sent = extractSentence(text, citM.index);
      if (sent.length >= 20) {
        const codes = [...(US_CIT_RE.test(sent) ? ["US"] : []), ...(CA_CIT_RE.test(sent) ? ["CA"] : [])];
        if (codes.length) {
          out.citizenship = { value: codes, quote: sent, source_url: sourceUrl };
          if (!out.international_ok && /\b(only|must be|are eligible|is limited to|restricted to)\b/i.test(sent)) {
            out.international_ok = { value: false, quote: sent, source_url: sourceUrl };
          }
        }
      }
    }
  }

  // 6. durations
  const hrsM = text.match(/\b(\d{1,2})\s*(?:[-–—to]+\s*\d{1,2}\s*)?hours?\s*(?:per|a|\/)\s*week\b/i);
  if (hrsM?.index !== undefined) {
    const sent = extractSentence(text, hrsM.index);
    const val = Number(hrsM[1]);
    if (sent.length >= 20 && val > 0 && val <= 80) out.hours_per_week = { value: val, quote: sent, source_url: sourceUrl };
  }
  const WORD_TO_NUM: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
  const wksM = text.match(/\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*-?\s*weeks?\b/i);
  if (wksM?.index !== undefined) {
    const sent = extractSentence(text, wksM.index);
    const rawW = wksM[1]!.toLowerCase();
    const val = WORD_TO_NUM[rawW] ?? Number(rawW);
    if (sent.length >= 20 && val > 0 && val <= 52 && !/\b(weeks? (?:before|after|prior)|within \w+ weeks?)\b/i.test(sent)) {
      out.total_weeks = { value: val, quote: sent, source_url: sourceUrl };
    }
  }

  return out;
}

// ---------------------------------------------------------------- page relevance
const GENERIC_NAME_WORDS = new Set(
  "the a an of for and in on at to program programs programme summer camp scholars scholar scholarship scholarships award awards challenge competition contest institute university college school high student students youth young research internship internships academy foundation canada canadian national international center centre".split(" "),
);

/** Distinctive words of a program name ("Bennington Young Writers Awards" → ["bennington", "writers"]); acronyms in brackets count. */
export function nameTokens(name: string): string[] {
  const acronyms = [...name.matchAll(/\(([A-Za-z0-9&.\- ]{2,12})\)/g)].map((m) => m[1]!.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const words = name.toLowerCase().replace(/\(.*?\)/g, " ").split(/[^a-z0-9]+/).filter((w) => w.length >= 3 && !GENERIC_NAME_WORDS.has(w));
  return [...new Set([...acronyms.filter((a) => a.length >= 2), ...words])];
}

/** Two-word phrases of the name, minus words that are just the site's own name ("bennington" on bennington.edu). */
function namePhrases(name: string, host: string): string[] {
  const words = name.toLowerCase().replace(/\(.*?\)/g, " ").split(/[^a-z0-9]+/).filter((w) => w && !host.includes(w));
  const out: string[] = [];
  for (let i = 0; i + 1 < words.length; i++) {
    if (GENERIC_NAME_WORDS.has(words[i]!) && GENERIC_NAME_WORDS.has(words[i + 1]!)) continue;
    if (["the", "of", "for", "and", "a", "an"].includes(words[i]!) || ["the", "of", "for", "and", "a", "an"].includes(words[i + 1]!)) continue;
    out.push(`${words[i]} ${words[i + 1]}`);
  }
  return out;
}

/**
 * How much a crawled page is about this program: 0 = skip it.
 * - the record's own page: 3;
 * - a record that is a whole site (link is the site root): every page on that host is about it (1);
 * - a record that is one section of a bigger site (bennington.edu/events/young-writers-awards): a page
 *   counts if it sits in the same first path segment (2) or names the program with a two-word phrase
 *   from its name (1); a college's tuition page, a lab's /about or a 404 page does not.
 */
export function pageRelevance(page: { url: string; text: string }, ctx: { name?: string; link?: string }): number {
  if (!ctx.link && !ctx.name) return 1;
  const norm = (u: string) => {
    try {
      const x = new URL(u);
      return { host: x.hostname.replace(/^www\./, ""), path: x.pathname.replace(/\/+$/, "") || "/" };
    } catch {
      return { host: "", path: u };
    }
  };
  const p = norm(page.url);
  if (/^\/(404|500|501|503|error|not[-_]found)(\/|$)/i.test(p.path)) return 0;
  if (ctx.link) {
    const l = norm(ctx.link);
    if (p.host === l.host && p.path === l.path) return 3;
    if (p.host === l.host && l.path === "/") return 1;
    // secwww.jhuapl.edu/stem/aspire → www.jhuapl.edu/education/stem-outreach/aspire/eligibility: same site, same program slug
    const base = (h: string) => h.split(".").slice(-2).join(".");
    const slug = l.path.split("/").filter(Boolean).pop() ?? "";
    if (base(p.host) === base(l.host) && slug.length >= 4 && p.path.split("/").includes(slug)) return 2;
    const seg = (x: string) => x.split("/").filter(Boolean)[0] ?? "";
    if (p.host === l.host && seg(l.path) && seg(p.path) === seg(l.path) && !/^(events?|news|programs?|en|fr)$/i.test(seg(l.path))) return 2;
    const lower = page.text.toLowerCase();
    if (ctx.name && namePhrases(ctx.name, l.host).some((ph) => lower.includes(ph))) return 1;
    if (p.host !== l.host && ctx.name && nameTokens(ctx.name).filter((t) => lower.includes(t)).length >= 2) return 1;
    return 0;
  }
  const tokens = ctx.name ? nameTokens(ctx.name) : [];
  if (!tokens.length) return 1;
  const lower = page.text.toLowerCase();
  return tokens.filter((t) => lower.includes(t)).length >= Math.ceil(tokens.length / 2) ? 1 : 0;
}

/**
 * Merge rule results across pages. Pages that aren't about the program are skipped; for each
 * field the hit from the most relevant page wins (record page > apply/dates/fees/eligibility page
 * by URL score > others), with date fields chosen across all pages so that open/deadline/start/end
 * stay consistent and several deadlines are kept as alternatives.
 */
export function extractRulesMultiPage(
  pages: Array<{ url: string; text: string; html?: string }>,
  today = new Date().toISOString().slice(0, 10),
  ctx: { name?: string; link?: string } = {},
): RuleResultMap {
  const ranked = pages
    .map((pg, i) => ({ pg, i, rel: pageRelevance(pg, ctx) }))
    .filter((x) => x.rel > 0)
    .sort((a, b) => b.rel - a.rel || scoreUrl(b.pg.url) - scoreUrl(a.pg.url) || a.i - b.i);

  const merged: RuleResultMap = {};
  const allDates: DateCandidate[] = [];
  const pathOf = (u: string) => {
    try {
      return new URL(u).pathname;
    } catch {
      return u;
    }
  };
  // A record that IS a scholarship (or lives on /about) keeps those pages.
  const recordPath = ctx.link ? pathOf(ctx.link) : "";
  const offTopic = (u: string) => OFF_TOPIC_DATE_PAGE_RE.test(pathOf(u)) && !OFF_TOPIC_DATE_PAGE_RE.test(recordPath);
  const orgPage = (u: string) => ORG_PAGE_RE.test(pathOf(u)) && !ORG_PAGE_RE.test(recordPath);
  for (const { pg } of ranked) {
    const res = extractRulesFromPage(pg.text, pg.url, pg.html ?? "", today);
    for (const [k, v] of Object.entries(res) as Array<[keyof ExtractedT, RuleEvidence]>) {
      if (["app_open", "app_deadline", "start", "end"].includes(k) && !v.from_json_ld) continue;
      if (offTopic(pg.url)) continue;
      if (orgPage(pg.url) && (k === "grades" || (k === "fee_type" && v.value === "free"))) continue;
      if (!merged[k]) merged[k] = v;
    }
    allDates.push(...dateCandidatesFromText(pg.text, pg.url, today).candidates);
  }
  for (const [k, v] of Object.entries(chooseDates(allDates, today)) as Array<[keyof ExtractedT, RuleEvidence]>) {
    if (!merged[k]) merged[k] = v;
  }
  return merged;
}
