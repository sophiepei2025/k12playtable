import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { LlmClient, LlmError, safeJson, type LlmUsage } from "../src/core/llm.js";
import { parseQuery } from "../src/core/nlquery.js";
import { ACTIVITIES } from "../src/core/data.js";
import { verifyQuotes, toPatch, htmlToText, Extracted } from "../scripts/extract-fields.js";

function mockFetch(replies: string[], seen: Array<{ url: string; body: Record<string, unknown> }> = []) {
  return async (url: string, init: RequestInit) => {
    seen.push({ url, body: JSON.parse(String(init.body)) });
    const content = replies.shift() ?? "{}";
    return new Response(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 1000, completion_tokens: 100 } }), { status: 200 });
  };
}

test("MVP default is qwen-cn (Beijing endpoint), split keys, thinking off, CNY prices logged in USD", async () => {
  const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
  const usage: LlmUsage[] = [];
  const c = new LlmClient({ env: { DASHSCOPE_API_KEY_CN: "k" }, fetchImpl: mockFetch(['{"a":1}'], seen), onUsage: (u) => usage.push(u) });
  assert.equal(c.provider, "qwen-cn");
  assert.equal(c.familyDataOk, false, "mainland endpoint not approved for family data by default");
  await c.chatJson("nl_search", "s", "u", z.object({ a: z.number() }));
  assert.equal(seen[0].url, "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions");
  assert.equal(seen[0].body.model, "qwen3.7-flash");
  assert.equal(seen[0].body.enable_thinking, false);
  assert.deepEqual(seen[0].body.response_format, { type: "json_object" });
  assert.ok(Math.abs((usage[0].cost_usd ?? 0) - (1000 * 0.2 + 100 * 0.8) / 7.1 / 1e6) < 1e-12);
  assert.equal(c.modelFor("plan"), "qwen3.7-plus");
  assert.ok(new LlmClient({ env: { DASHSCOPE_API_KEY: "legacy" } }).configured, "old single key name still works");
});

test("US is reserved: switching is env-only, own key, approved for family data", async () => {
  const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
  const us = new LlmClient({ env: { LLM_PROVIDER: "qwen-us", DASHSCOPE_API_KEY_US: "k", DASHSCOPE_API_KEY_CN: "cn" }, fetchImpl: mockFetch(['{"a":1}'], seen) });
  assert.ok(us.familyDataOk);
  await us.chat("nl_search", [{ role: "user", content: "x" }], { containsFamilyData: true });
  assert.equal(seen[0].url, "https://dashscope-us.aliyuncs.com/compatible-mode/v1/chat/completions");
  assert.equal(new LlmClient({ env: { LLM_PROVIDER: "qwen-us", DASHSCOPE_API_KEY_CN: "cn" } }).configured, false, "CN key is not used for US");
});

test("family data on qwen-cn needs explicit opt-in", async () => {
  const blocked = new LlmClient({ env: { DASHSCOPE_API_KEY_CN: "k" }, fetchImpl: mockFetch(["{}"]) });
  await assert.rejects(blocked.chat("nl_search", [{ role: "user", content: "x" }], { containsFamilyData: true }), /LLM_ALLOW_FAMILY_DATA_ON=qwen-cn/);
  const allowed = new LlmClient({ env: { DASHSCOPE_API_KEY_CN: "k", LLM_ALLOW_FAMILY_DATA_ON: "qwen-cn" }, fetchImpl: mockFetch(["{}"]) });
  assert.ok(allowed.familyDataOk);
  await allowed.chat("nl_search", [{ role: "user", content: "x" }], { containsFamilyData: true });
});

test("env overrides model per task; mainland providers refuse family data", async () => {
  const c = new LlmClient({ env: { DASHSCOPE_API_KEY_CN: "k", LLM_MODEL_NL_SEARCH: "qwen3.8-flash" } });
  assert.equal(c.modelFor("nl_search"), "qwen3.8-flash");
  const ds = new LlmClient({ env: { LLM_PROVIDER: "deepseek", DEEPSEEK_API_KEY: "k" }, fetchImpl: mockFetch(["{}"]) });
  await assert.rejects(ds.chat("plan", [{ role: "user", content: "x" }], { containsFamilyData: true }), LlmError);
  assert.throws(() => new LlmClient({ env: { LLM_PROVIDER: "nope" } }), LlmError);
});

test("chatJson repairs once, then fails loudly", async () => {
  const ok = new LlmClient({ env: { DASHSCOPE_API_KEY: "k" }, fetchImpl: mockFetch(["not json", '```json\n{"a":2}\n```']) });
  assert.deepEqual(await ok.chatJson("extract", "s", "u", z.object({ a: z.number() })), { a: 2 });
  const bad = new LlmClient({ env: { DASHSCOPE_API_KEY: "k" }, fetchImpl: mockFetch(["x", "y"]) });
  await assert.rejects(bad.chatJson("extract", "s", "u", z.object({ a: z.number() })), /invalid JSON/);
  assert.deepEqual(safeJson('text {"b":1} tail'), { b: 1 });
});

test("parseQuery: LLM filters are validated; fallback without key", async () => {
  const c = new LlmClient({
    env: { DASHSCOPE_API_KEY_CN: "k", LLM_ALLOW_FAMILY_DATA_ON: "qwen-cn" },
    fetchImpl: mockFetch(['{"grade":10,"country":["CA"],"fee":"free","subjects":["Computer Science"],"q":null,"category":[]}']),
  });
  const r = await parseQuery("free CS programs for my grade 10 kid in Canada", ACTIVITIES, c, "2026-11-23");
  assert.equal(r.source, "llm");
  assert.deepEqual(r.filters, { grade: 10, country: ["CA"], fee: "free", subjects: ["Computer Science"], audience: ["high_school"] });
  const none = await parseQuery("robotics", ACTIVITIES, new LlmClient({ env: {} }));
  assert.deepEqual(none, { filters: { audience: ["high_school"], q: "robotics" }, source: "fallback", note: "LLM not configured; used keyword rules." });
  const badModel = new LlmClient({ env: { DASHSCOPE_API_KEY_CN: "k", LLM_ALLOW_FAMILY_DATA_ON: "qwen-cn" }, fetchImpl: mockFetch(['{"grade":99}', '{"grade":99}']) });
  assert.equal((await parseQuery("x", ACTIVITIES, badModel)).source, "fallback");
  const notAllowed = await parseQuery("grade 10 robotics", ACTIVITIES, new LlmClient({ env: { DASHSCOPE_API_KEY_CN: "k" }, fetchImpl: mockFetch(["{}"]) }));
  assert.equal(notAllowed.source, "fallback", "no opt-in → rules, nothing sent");
  assert.equal(notAllowed.filters.grade, 10);
});

test("extraction guard: values without a verbatim quote are dropped", () => {
  const page = htmlToText(`<html><script>var x=1</script><p>Final deadline is January&nbsp;6, 2027.</p><p>Open to students in Grade 10 or 11.</p><p>Tuition is completely free for all students.</p></html>`);
  assert.ok(!page.includes("var x"));
  const ex = Extracted.parse({
    app_deadline: { value: "2027-01-06", quote: "Final deadline is January 6, 2027" },
    grades: { value: [10, 11], quote: "Open to students in Grade 10   or 11." },
    fee_type: { value: "free", quote: "Tuition is completely free for all students." },
    selectivity: { value: "highly_selective", quote: "acceptance rate of 5%" }, // invented
    cost: { value: { min: 100, max: 100, currency: "USD" }, quote: null },
  });
  const { kept, dropped, dropped_weak_evidence } = verifyQuotes(ex, page);
  assert.deepEqual(dropped.sort(), ["cost", "selectivity"]);
  assert.equal(dropped_weak_evidence.length, 0);
  const { patch, fields } = toPatch(kept);
  assert.deepEqual(patch, { fee_type: "free", dates: { app_deadline: "2027-01-06" }, eligibility: { grades: [10, 11] }, grades: [10, 11] });
  assert.deepEqual(fields.sort(), ["dates.app_deadline", "eligibility.grades", "fee_type"]);
});

test("extraction guard: weak evidence rules (Shad counterexamples + year_inferred)", () => {
  const shadPage = htmlToText(`
    <p>Canada’s launchpad for future innovators. Waterloo campus hosts summer sessions.</p>
    <p>1 in 3 students receive financial support.</p>
    <p>Apply by Jan 6 · 11:59 p.m. ET for 5 days a week over 5 weeks.</p>
    <p>Program fee is $7,500 CAD with 8% acceptance rate. Open to Canadian citizens and permanent residents.</p>
  `);
  const ex = Extracted.parse({
    // Rule 1: too short & pure digits (Shad counterexamples)
    total_weeks: { value: 5, quote: "5" },
    sessions_per_week: { value: 5, quote: "5" },
    // Rule 2: numeric field missing unit or number
    hours_per_week: { value: 40, quote: "Waterloo campus hosts summer sessions." },
    cost: { value: { min: 7500, max: 7500, currency: "CAD" }, quote: "Program fee is $7,500 CAD with 8% acceptance rate." },
    acceptance_rate: { value: 0.08, quote: "Program fee is $7,500 CAD with 8% acceptance rate." },
    // Rule 3: citizenship without qualifier (Shad counterexample) vs with qualifier
    citizenship: { value: ["CA"], quote: "Canada’s launchpad for future innovators." },
    international_ok: { value: false, quote: "Open to Canadian citizens and permanent residents." },
    // Rule 4: aid=full_for_low_income without full/100%/no cost (Shad counterexample)
    aid: { value: "full_for_low_income", quote: "1 in 3 students receive financial support." },
    // Rule 5: date without year in quote -> year_inferred: true
    app_deadline: { value: "2027-01-06", quote: "Apply by Jan 6 · 11:59 p.m. ET" },
  });

  const { kept, dropped_unquoted, dropped_weak_evidence } = verifyQuotes(ex, shadPage);
  assert.deepEqual(dropped_unquoted, []);

  const weakByField = Object.fromEntries(dropped_weak_evidence.map((w) => [w.field, w.reason]));
  assert.ok(weakByField.total_weeks?.includes("too short"));
  assert.ok(weakByField.sessions_per_week?.includes("too short"));
  assert.ok(weakByField.hours_per_week?.includes("missing unit keyword"));
  assert.ok(weakByField.citizenship?.includes("missing eligibility qualifier"));
  assert.ok(weakByField.aid?.includes("full_for_low_income"));

  assert.ok(kept.cost);
  assert.ok(kept.acceptance_rate);
  assert.ok(kept.international_ok);
  assert.equal((kept.app_deadline as { year_inferred?: boolean } | undefined)?.year_inferred, true);
});

test("keywordFilters: rules for grade, country, format, type; stopwords removed", async () => {
  const { keywordFilters } = await import("../src/core/nlquery.js");
  assert.deepEqual(keywordFilters("robotics competitions for my grade 10 kid in Canada"), {
    audience: ["high_school"], grade: 10, country: ["CA"], category: ["Competition"], q: "robotics",
  });
  assert.deepEqual(keywordFilters("online CS research for 11th grade"), { audience: ["high_school"], grade: 11, environment: ["online"], category: ["Academic Research"], q: "cs" });
  assert.equal(keywordFilters("十年级 多伦多 机器人").grade, 10);
});

test("deepseek / ark: thinking disabled, LLM_MODEL global override, per-task wins", async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const capture = (async (_u: string, init: RequestInit) => {
    bodies.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }], usage: { prompt_tokens: 1000, completion_tokens: 100 } }), { status: 200 });
  }) as unknown as (u: string, i: RequestInit) => Promise<Response>;
  const usages: Array<{ cost_usd: number | null }> = [];
  const ds = new LlmClient({ env: { LLM_PROVIDER: "deepseek", DEEPSEEK_API_KEY: "k" }, fetchImpl: capture, onUsage: (u) => usages.push(u) });
  assert.equal(ds.modelFor("extract"), "deepseek-flash");
  await ds.chat("extract", [{ role: "user", content: "x" }], { json: true });
  assert.deepEqual(bodies[0].thinking, { type: "disabled" });
  assert.equal(bodies[0].model, "deepseek-flash");
  assert.ok(usages[0].cost_usd !== null && usages[0].cost_usd > 0, "deepseek cost is logged");

  const ark = new LlmClient({ env: { LLM_PROVIDER: "ark", ARK_API_KEY: "k", LLM_MODEL: "ep-123", LLM_MODEL_PLAN: "doubao-x" }, fetchImpl: capture });
  assert.equal(ark.modelFor("extract"), "ep-123");
  assert.equal(ark.modelFor("plan"), "doubao-x");
  await ark.chat("extract", [{ role: "user", content: "x" }]);
  assert.deepEqual(bodies[1].thinking, { type: "disabled" });
  assert.equal(bodies[1].model, "ep-123");
});
