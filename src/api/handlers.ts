import type { IncomingMessage, ServerResponse } from "node:http";
import { ACTIVITIES } from "../core/data.js";
import { getById, search, type SearchFilters } from "../core/search.js";
import { explainSignals } from "../core/signals.js";
import { parseQuery } from "../core/nlquery.js";
import { recommendPlan, type AcademicGoal, type RecommendInput } from "../core/recommend.js";
import { isPaid } from "./auth.js";

/** Public JSON API (no key). Same core as the MCP tools. */

function send(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    ...extra,
  });
  res.end(JSON.stringify(body));
}

const list = (v: string | null) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined);
const num = (v: string | null) => (v === null || v === "" ? undefined : Number(v));
const bool = (v: string | null) => (v === null ? undefined : v === "true" || v === "1");

export function filtersFromQuery(sp: URLSearchParams): SearchFilters {
  return {
    q: sp.get("q") ?? undefined,
    audience: list(sp.get("audience")) as SearchFilters["audience"],
    grade: num(sp.get("grade")),
    subjects: list(sp.get("subjects")),
    category: list(sp.get("category")),
    environment: list(sp.get("environment")) as SearchFilters["environment"],
    commitment: (sp.get("commitment") ?? undefined) as SearchFilters["commitment"],
    organizer_type: list(sp.get("organizer_type")) as SearchFilters["organizer_type"],
    big_company: bool(sp.get("big_company")),
    country: list(sp.get("country")) as SearchFilters["country"],
    fee: (sp.get("fee") ?? undefined) as SearchFilters["fee"],
    max_cost: num(sp.get("max_cost")),
    deadline_month: num(sp.get("deadline_month")),
    international_ok: bool(sp.get("international_ok")),
    selective_only: bool(sp.get("selective_only")),
    verified_only: bool(sp.get("verified_only")),
    include_discontinued: bool(sp.get("include_discontinued")),
    sort: (sp.get("sort") ?? undefined) as SearchFilters["sort"],
    limit: num(sp.get("limit")),
    offset: num(sp.get("offset")),
  };
}

/** GET /api/activities?q=&grade=…   ·   GET /api/activities?id=shad-canada */
export async function handleActivities(req: IncomingMessage, res: ServerResponse) {
  if (req.method === "OPTIONS") return send(res, 204, {});
  const url = new URL(req.url || "/", "http://x");
  const id = url.searchParams.get("id");
  if (id) {
    const a = getById(ACTIVITIES, id);
    return a ? send(res, 200, { activity: a, signals: explainSignals(a) }, { "Cache-Control": "public, max-age=300" }) : send(res, 404, { error: `No activity ${id}` });
  }
  return send(res, 200, search(ACTIVITIES, filtersFromQuery(url.searchParams)), { "Cache-Control": "public, max-age=300" });
}

async function readBody(req: IncomingMessage, max = 4_000): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw new Error("body too large");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** POST /api/parse-query {text} → {filters, source}. Qwen (US) when configured, keyword fallback otherwise. */
export async function handleParseQuery(req: IncomingMessage, res: ServerResponse) {
  if (req.method === "OPTIONS") return send(res, 204, {});
  if (req.method !== "POST") return send(res, 405, { error: "POST {text}" });
  try {
    const raw = (req as IncomingMessage & { body?: unknown }).body; // Vercel pre-parses JSON
    const body = (raw && typeof raw === "object" ? raw : JSON.parse((await readBody(req)) || "{}")) as { text?: string };
    const text = String(body.text ?? "").slice(0, 400);
    if (!text.trim()) return send(res, 400, { error: "text is required" });
    const out = await parseQuery(text, ACTIVITIES);
    return send(res, 200, out);
  } catch (e) {
    return send(res, 400, { error: (e as Error).message });
  }
}

const GOALS: AcademicGoal[] = ["cs", "math_science", "medicine_health", "business_econ", "writing_journalism", "arts", "undecided"];
const ISO = /^\d{4}-\d{2}-\d{2}$/;

/** Validate untrusted JSON into RecommendInput; returns an error string on bad input. */
export function parseRecommendInput(b: Record<string, unknown>): RecommendInput | string {
  const grade = Number(b.grade);
  if (![9, 10, 11, 12].includes(grade)) return "grade must be 9–12";
  const goal = String(b.goal ?? "") as AcademicGoal;
  if (!GOALS.includes(goal)) return `goal must be one of ${GOALS.join(", ")}`;
  const country = String(b.country ?? "");
  if (country !== "US" && country !== "CA") return "country must be US or CA";
  const region = String(b.region ?? "").toUpperCase().slice(0, 3);
  if (!/^[A-Z]{2,3}$/.test(region)) return "region must be a 2-letter state/province code";
  const w = (b.window ?? {}) as { start?: unknown; end?: unknown };
  const start = String(w.start ?? ""), end = String(w.end ?? "");
  if (!ISO.test(start) || !ISO.test(end) || start > end) return "window {start,end} must be YYYY-MM-DD with start <= end";
  const env = String(b.environment ?? "any");
  const environment = (["online", "in_person", "any"].includes(env) ? env : "any") as RecommendInput["environment"];
  const out: RecommendInput = { grade: grade as RecommendInput["grade"], goal, country, region, environment, window: { start, end } };
  if (b.budget !== undefined && b.budget !== null && Number.isFinite(Number(b.budget))) out.budget = Number(b.budget);
  if (typeof b.homeCity === "string" && b.homeCity) out.homeCity = b.homeCity.slice(0, 80);
  return out;
}

/** POST /api/recommend (paid) · Authorization: Bearer <token> · body RecommendInput → RecommendResult */
export async function handleRecommend(req: IncomingMessage, res: ServerResponse) {
  if (req.method === "OPTIONS") return send(res, 204, {});
  if (req.method !== "POST") return send(res, 405, { error: "POST RecommendInput" });
  if (!isPaid(req)) return send(res, 401, { error: "paid_access_required" }, { "Cache-Control": "no-store" });
  try {
    const raw = (req as IncomingMessage & { body?: unknown }).body;
    const body = (raw && typeof raw === "object" ? raw : JSON.parse((await readBody(req)) || "{}")) as Record<string, unknown>;
    const input = parseRecommendInput(body);
    if (typeof input === "string") return send(res, 400, { error: input });
    return send(res, 200, recommendPlan(ACTIVITIES, input), { "Cache-Control": "no-store" });
  } catch (e) {
    return send(res, 400, { error: (e as Error).message });
  }
}
