/**
 * Import field-verification results produced outside the pipeline (e.g. DeepSeek with web
 * search, prompt: docs/prompts/deepseek-data-verification.md) into data/review/.
 *
 *   npx tsx scripts/import-external.ts results-batch1.json [more.json ...] [--source deepseek-web]
 *
 * Nothing is trusted on the model's word: every quote is re-checked verbatim against a fresh
 * fetch of its source_url (same verifyQuotes / evidence-strength rules as `npm run extract`),
 * only official-looking URLs on the record's own domain family are accepted, and the result is a
 * normal review file → `npm run review -- show/approve <id>`.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { Extracted, type ExtractedT, fetchPage, toPatch, verifyQuotes } from "./extract-fields.js";
import { ACTIVITIES } from "../src/core/data.js";
import { getById } from "../src/core/search.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const p = (...s: string[]) => path.join(ROOT, ...s);
const args = process.argv.slice(2);
const SOURCE = args.includes("--source") ? args[args.indexOf("--source") + 1] : "deepseek-web";
const files = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--source");

const Ev = z.object({ value: z.unknown().optional(), quote: z.string().nullable().optional(), source_url: z.string().url().nullable().optional(), year_inferred: z.boolean().optional() }).nullable().optional();
export const ExternalRecord = z.object({
  id: z.string(),
  checked_at: z.string().optional(),
  status: z.enum(["active", "paused", "discontinued", "unknown"]).optional(),
  status_evidence: z.object({ quote: z.string(), source_url: z.string().url() }).nullable().optional(),
  organizer_name: Ev,
  fields: z.record(Ev).default({}),
  not_stated: z.array(z.string()).default([]),
  sources_checked: z.array(z.string()).default([]),
  notes: z.string().nullable().optional(),
});
export type ExternalRecordT = z.infer<typeof ExternalRecord>;

/** Registrable-ish domain: last two labels (three for co.uk-style). Good enough to stop third-party sources. */
export function baseDomain(url: string): string {
  const h = new URL(url).hostname.replace(/^www\./, "");
  const parts = h.split(".");
  const n = /\.(co|org|ac|gov|edu)\.[a-z]{2}$/.test(h) ? 3 : 2;
  return parts.slice(-n).join(".");
}

const THIRD_PARTY = /(wikipedia|reddit|quora|medium\.com|substack|linkedin|facebook|instagram|youtube|collegevine|niche\.com|prepscholar|ivywise|crimsoneducation|polygence|lumiere|blog\.|news\.|google\.com\/search)/i;

/** A source is acceptable if it's on the record's own site, or a different domain the reviewer will see flagged. */
export function classifySource(recordLink: string, url: string): "own" | "other_official" | "third_party" {
  if (THIRD_PARTY.test(url)) return "third_party";
  return baseDomain(url) === baseDomain(recordLink) ? "own" : "other_official";
}

export async function importOne(rec: ExternalRecordT, pages: Map<string, string | Error>) {
  const a = getById(ACTIVITIES, rec.id);
  if (!a) return { id: rec.id, error: "unknown id" };
  const all: Record<string, NonNullable<z.infer<typeof Ev>>> = { ...(rec.fields as Record<string, NonNullable<z.infer<typeof Ev>>>) };
  // Group fields by their page, verify each group against that page's text.
  const byUrl = new Map<string, Record<string, unknown>>();
  const rejected_source: Array<{ field: string; url: string; reason: string }> = [];
  for (const [k, v] of Object.entries(all)) {
    if (!v || v.value === null || v.value === undefined) continue;
    const url = v.source_url;
    if (!url) {
      rejected_source.push({ field: k, url: "", reason: "no source_url" });
      continue;
    }
    if (classifySource(a.link, url) === "third_party") {
      rejected_source.push({ field: k, url, reason: "third-party source" });
      continue;
    }
    const g = byUrl.get(url) ?? {};
    g[k] = { value: v.value, quote: v.quote };
    byUrl.set(url, g);
  }
  const kept: Record<string, unknown> = {};
  const evidence: Record<string, unknown> = {};
  const dropped_unquoted: string[] = [];
  const dropped_weak_evidence: unknown[] = [];
  const unreachable: string[] = [];
  for (const [url, group] of byUrl) {
    if (!pages.has(url)) pages.set(url, await fetchPage(url).catch((e: Error) => e));
    const text = pages.get(url)!;
    if (text instanceof Error) {
      unreachable.push(`${url} (${text.message})`);
      dropped_unquoted.push(...Object.keys(group));
      continue;
    }
    const parsed = Extracted.safeParse(group);
    if (!parsed.success) {
      dropped_weak_evidence.push(...Object.keys(group).map((field) => ({ field, reason: `invalid value: ${parsed.error.issues[0]?.message}` })));
      continue;
    }
    const r = verifyQuotes(parsed.data, text);
    for (const [k, v] of Object.entries(r.kept)) {
      kept[k] = v;
      evidence[k] = { ...(v as object), source_url: url, source_kind: classifySource(a.link, url) };
    }
    dropped_unquoted.push(...r.dropped_unquoted);
    dropped_weak_evidence.push(...r.dropped_weak_evidence);
  }
  const { patch, fields } = toPatch(kept as ExtractedT);
  // organizer.name: verified the same way (quote must be on the page and contain the name).
  const on = rec.organizer_name;
  if (on && typeof on.value === "string" && on.value.trim() && on.quote && on.source_url && classifySource(a.link, on.source_url) !== "third_party") {
    if (!pages.has(on.source_url)) pages.set(on.source_url, await fetchPage(on.source_url).catch((e: Error) => e));
    const text = pages.get(on.source_url)!;
    const sq = (s: string) => s.toLowerCase().replace(/\s+/g, " ").replace(/[’‘]/g, "'").trim();
    if (!(text instanceof Error) && sq(text).includes(sq(on.quote)) && sq(on.quote).includes(sq(on.value))) {
      patch.organizer = { name: on.value.trim() };
      fields.push("organizer.name");
      evidence.organizer_name = { value: on.value, quote: on.quote, source_url: on.source_url };
    } else dropped_unquoted.push("organizer_name");
  }
  const sources = [...new Set([a.link, ...Object.values(evidence).map((e) => (e as { source_url: string }).source_url)])];
  const today = new Date().toISOString().slice(0, 10);
  const review = {
    id: a.id,
    name: a.name,
    url: a.link,
    candidate: false,
    fetched_at: today,
    provider: SOURCE,
    model: SOURCE,
    proposed_patch: fields.length ? { ...patch, last_verified: today, sources, verified_fields: fields } : { verified_fields: [] },
    evidence,
    dropped_unquoted,
    dropped_weak_evidence,
    external: {
      status_claimed: rec.status ?? null,
      status_evidence: rec.status_evidence ?? null,
      not_stated: rec.not_stated,
      sources_checked: rec.sources_checked,
      notes: rec.notes ?? null,
      rejected_source,
      unreachable,
    },
  };
  mkdirSync(p("data/review"), { recursive: true });
  writeFileSync(p("data/review", `${a.id}.json`), JSON.stringify(review, null, 2) + "\n");
  return { id: a.id, kept: fields.length, dropped: dropped_unquoted.length + dropped_weak_evidence.length + rejected_source.length, status: rec.status, unreachable: unreachable.length };
}

/** Accept a raw JSON array, or text containing a ```json block (pasted chat output). */
export function parseExternal(text: string): ExternalRecordT[] {
  const m = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const data = JSON.parse((m ? m[1] : text).trim());
  return z.array(ExternalRecord).parse(Array.isArray(data) ? data : [data]);
}

async function main() {
  if (!files.length) {
    console.error("usage: npx tsx scripts/import-external.ts <results.json|.md> [...] [--source deepseek-web]");
    process.exit(1);
  }
  const pages = new Map<string, string | Error>();
  let n = 0;
  for (const f of files) {
    if (!existsSync(f)) throw new Error(`not found: ${f}`);
    for (const rec of parseExternal(readFileSync(f, "utf8"))) {
      const r = await importOne(rec, pages);
      n++;
      if ("error" in r) console.log(`  ✗ ${r.id}: ${r.error}`);
      else console.log(`  ${r.kept ? "✓" : "·"} ${r.id}: ${r.kept} field(s) passed re-check, ${r.dropped} dropped${r.status && r.status !== "active" ? ` · claimed status: ${r.status}` : ""}${r.unreachable ? ` · ${r.unreachable} page(s) unreachable` : ""}`);
    }
  }
  console.log(`\n${n} record(s) imported → data/review/. Next: npm run review -- list`);
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) main().catch((e) => { console.error(e); process.exit(1); });
