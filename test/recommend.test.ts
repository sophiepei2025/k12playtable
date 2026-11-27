import { test } from "node:test";
import assert from "node:assert/strict";
import { ACTIVITIES } from "../src/core/data.js";
import type { Activity } from "../src/core/schema.js";
import { ActivitySchema } from "../src/core/schema.js";
import { basicOverlaps, directionsOf, GOAL_SUBJECTS, recommendPlan, type RecommendInput } from "../src/core/recommend.js";
import { bigCompanyWall, freeAtHomeCount, isWallEligible, brandOf } from "../src/core/homepage.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createExtracurricularMcpServer } from "../src/mcp/server.js";

const TODAY = "2026-11-27";
const SUMMER = { start: "2027-06-28", end: "2027-08-31" };
const base: RecommendInput = { grade: 10, goal: "cs", country: "US", region: "NY", window: SUMMER };
const byId = new Map(ACTIVITIES.map((a) => [a.id, a]));
const rec = (over: Partial<RecommendInput>, list: Activity[] = ACTIVITIES, maxEntries?: number) =>
  recommendPlan(list, { ...base, ...over }, { today: TODAY, maxEntries });

/** Build a schema-valid activity for synthetic cases. */
const mk = (p: Partial<Activity> & { id: string }): Activity =>
  ActivitySchema.parse({
    name: p.id,
    description: "",
    link: `https://example.org/${p.id}`,
    category: "Program",
    audience: ["high_school"],
    region: { country: "US" },
    organizer: { type: "nonprofit" },
    environment: "online",
    subjects: ["Software Development"],
    ...p,
  });

test("goal mapping: every mapped subject exists in the dataset; picks match the goal", () => {
  const present = new Set(ACTIVITIES.flatMap((a) => a.subjects));
  for (const subs of Object.values(GOAL_SUBJECTS)) for (const s of subs) assert.ok(present.has(s), `subject "${s}" not in data`);
  for (const goal of ["cs", "writing_journalism", "arts", "business_econ"] as const) {
    const r = rec({ goal });
    assert.ok(r.plan.length > 0, goal);
    for (const p of r.plan) assert.ok(directionsOf(byId.get(p.activityId)!).includes(goal), `${p.activityId} not ${goal}`);
  }
});

test("dated, verified program in the window ranks first (Shad for CA grade 10 math & science)", () => {
  const r = rec({ goal: "math_science", country: "CA", region: "ON" });
  assert.equal(r.plan[0].activityId, "shad-canada");
  assert.equal(r.plan[0].deadlineCertainty, "verified");
  assert.equal(r.plan[0].appDeadline, "2027-01-06");
  // reminders: 30/7/1 days before + the deadline itself, from getDeadlines
  const shad = r.reminders.filter((e) => e.id === "shad-canada").map((e) => e.date);
  assert.deepEqual(shad, ["2026-12-07", "2026-12-30", "2027-01-05", "2027-01-06"]);
  // Shad is grade 10–11 only (H1)
  assert.ok(!rec({ goal: "math_science", country: "CA", grade: 12 }).plan.some((p) => p.activityId === "shad-canada"));
  // outside the window → excluded with a note
  const winter = rec({ goal: "math_science", country: "CA", window: { start: "2026-12-19", end: "2027-01-04" } });
  assert.ok(!winter.plan.some((p) => p.activityId === "shad-canada"));
  assert.ok(winter.notes.some((n) => /do not overlap/.test(n)));
});

test("undecided → exploration only, at most 3 distinct directions", () => {
  for (const grade of [9, 10, 11, 12] as const) {
    const r = rec({ goal: "undecided", grade });
    assert.ok(r.plan.length > 0 && r.plan.length <= 3);
    for (const p of r.plan) {
      const a = byId.get(p.activityId)!;
      assert.notEqual(a.category, "Academic Research");
      assert.doesNotMatch(a.name, /intern|fellowship|scholarship/i);
      assert.ok(a.selectivity === null || a.selectivity === "open");
    }
    const dirs = r.notes.filter((n) => /exploration direction/.test(n)).map((n) => n.split("exploration direction: ")[1]);
    assert.equal(new Set(dirs).size, r.plan.length);
  }
  const sel = mk({ id: "sel", selectivity: "highly_selective" });
  const open = mk({ id: "open", selectivity: "open" });
  assert.deepEqual(rec({ goal: "undecided" }, [sel, open]).plan.map((p) => p.activityId), ["open"]);
});

test("discontinued (Google Code-In) and non-high-school programs are never recommended", () => {
  assert.equal(byId.get("google_codein"), undefined, "discontinued records are removed from the dataset");
  const nonHs = new Set(ACTIVITIES.filter((a) => !a.audience.includes("high_school")).map((a) => a.id));
  for (const goal of Object.keys(GOAL_SUBJECTS).concat("undecided") as RecommendInput["goal"][])
    for (const country of ["US", "CA"] as const) {
      const r = rec({ goal, country }, ACTIVITIES, 50);
      for (const p of r.plan) {
        assert.notEqual(p.activityId, "google_codein");
        assert.ok(!nonHs.has(p.activityId), p.activityId);
        assert.equal(byId.get(p.activityId)!.status, "active");
      }
    }
  const synthetic = [mk({ id: "uni", audience: ["undergraduate"] }), mk({ id: "gone", status: "discontinued" }), mk({ id: "ok" })];
  assert.deepEqual(rec({}, synthetic).plan.map((p) => p.activityId), ["ok"]);
});

test("budget filter (H4): verified cost over budget excluded, unknown cost kept and flagged", () => {
  const v = { last_verified: "2026-11-01", verified_fields: ["cost"] };
  const pricey = mk({ id: "pricey", cost: { min: 2000, max: 2000, currency: "USD", includes: [] }, ...v });
  const cheap = mk({ id: "cheap", cost: { min: 100, max: 100, currency: "USD", includes: [] }, ...v });
  const unknown = mk({ id: "unknown" });
  const r = rec({ budget: 500 }, [pricey, cheap, unknown]);
  assert.deepEqual(r.plan.map((p) => p.activityId).sort(), ["cheap", "unknown"]);
  assert.equal(r.plan.find((p) => p.activityId === "cheap")!.costStatus, "verified");
  assert.equal(r.plan.find((p) => p.activityId === "unknown")!.costStatus, "unverified");
  assert.ok(r.notes.some((n) => /exceed the budget/.test(n)));
  assert.ok(r.notes.some((n) => /verified costs only/.test(n)));
});

test("costStatus: free only when fee_type=free AND verified", () => {
  // Bennington / Foyle say free but the fee is not verified
  const w = rec({ goal: "writing_journalism", country: "US" }, ACTIVITIES, 50);
  const ben = w.plan.find((p) => p.activityId === "bennington-young-writers-awards");
  assert.equal(ben?.costStatus, "unverified");
  const vf = mk({ id: "vf", fee_type: "free", last_verified: "2026-10-01", verified_fields: ["fee_type"] });
  const stale = mk({ id: "stale", fee_type: "free", last_verified: "2024-01-01", verified_fields: ["fee_type"] });
  const r = rec({}, [vf, stale]);
  assert.equal(r.plan.find((p) => p.activityId === "vf")!.costStatus, "free");
  assert.equal(r.plan.find((p) => p.activityId === "stale")!.costStatus, "unverified");
});

test("unverified flags; no reminders for unverified dates (H5)", () => {
  const unverified = mk({ id: "u", dates: { app_open: null, app_deadline: "2027-02-01", start: "2027-07-01", end: "2027-07-20", decision: null } });
  const r = rec({}, [unverified]);
  assert.equal(r.plan[0].deadlineCertainty, "unverified");
  assert.equal(r.plan[0].appDeadline, "2027-02-01");
  assert.equal(r.reminders.length, 0);
  assert.ok(r.notes.some((n) => /deadline unverified/.test(n)));
  assert.ok(r.notes.some((n) => /no reminders/.test(n)));
  assert.ok(r.notes.some((n) => /Hours per week unknown/.test(n)));
  // undated in-person programs cannot be placed in a break
  const ip = mk({ id: "ip", environment: "in_person" });
  assert.equal(rec({}, [ip]).plan.length, 0);
  // undated online programs are allowed but flagged
  const on = rec({}, [mk({ id: "on" })]);
  assert.equal(on.plan.length, 1);
  assert.ok(on.notes.some((n) => /dates unknown/.test(n)));
});

test("S1 hours cap and plan-size cap", () => {
  const h = (id: string, hours: number) =>
    mk({ id, hours_per_week: hours, dates: { app_open: null, app_deadline: null, start: "2027-07-01", end: "2027-07-31", decision: null } });
  const r = rec({}, [h("a", 25), h("b", 20), h("c", 10)]);
  assert.deepEqual(r.plan.map((p) => p.activityId).sort(), ["a", "c"]); // 25 + 10 ≤ 40; +20 would exceed
  const many = Array.from({ length: 12 }, (_, i) => mk({ id: `x${i}` }));
  assert.equal(rec({}, many).plan.length, 5);
});

test("basicOverlaps: pure date overlap pairs (inclusive)", () => {
  const blocks = [
    { id: "a", title: "A", start: "2027-03-10", end: "2027-03-15" },
    { id: "b", title: "B", start: "2027-03-15", end: "2027-03-20" },
    { id: "c", title: "C", start: "2027-03-21", end: "2027-03-22" },
    { id: "d", title: "D", start: "2027-03-01", end: "2027-03-31", hoursPerWeek: 2 },
  ];
  assert.deepEqual(basicOverlaps(blocks), [
    { a: "a", b: "b" },
    { a: "a", b: "d" },
    { a: "b", b: "d" },
    { a: "c", b: "d" },
  ]);
  assert.deepEqual(basicOverlaps([]), []);
});

test("bigCompanyWall: only active, high-school, big-company records; each name backed by ≥1 record", () => {
  const wall = bigCompanyWall(ACTIVITIES);
  assert.ok(wall.length > 0);
  assert.equal(wall[0].name, "Google");
  for (let i = 1; i < wall.length; i++) assert.ok(wall[i - 1].count >= wall[i].count);
  const eligible = ACTIVITIES.filter(isWallEligible);
  for (const w of wall) assert.equal(eligible.filter((a) => brandOf(a) === w.name).length, w.count);
  assert.equal(wall.reduce((s, w) => s + w.count, 0), eligible.filter((a) => brandOf(a)).length);
  // Google Code-In (discontinued) is not counted
  const google = wall.find((w) => w.name === "Google")!;
  assert.equal(google.count, ACTIVITIES.filter((a) => isWallEligible(a) && brandOf(a) === "Google").length);
  assert.ok(!ACTIVITIES.filter((a) => isWallEligible(a)).some((a) => a.id === "google_codein"));
  const synthetic = [
    mk({ id: "g1", name: "Google Thing", organizer: { name: null, type: "company", is_big_company: true } }),
    mk({ id: "g2", name: "Google Old", status: "discontinued", organizer: { name: null, type: "company", is_big_company: true } }),
    mk({ id: "g3", name: "Google Intern", audience: ["undergraduate"], organizer: { name: null, type: "company", is_big_company: true } }),
    mk({ id: "x", name: "Mystery Corp Challenge", organizer: { name: null, type: "company", is_big_company: true } }),
    mk({ id: "n", name: "Something", organizer: { name: "Acme", type: "company", is_big_company: true } }),
  ];
  assert.deepEqual(bigCompanyWall(synthetic), [{ name: "Acme", count: 1 }, { name: "Google", count: 1 }]);
});

test("freeAtHomeCount: gate is false on current data", () => {
  const r = freeAtHomeCount(ACTIVITIES);
  assert.equal(r.count, 2);
  assert.equal(r.showOnHomepage, false);
  const verified = Array.from({ length: 10 }, (_, i) => mk({ id: `f${i}`, fee_type: "free", last_verified: "2026-11-01", verified_fields: ["fee_type"] }));
  assert.deepEqual(freeAtHomeCount(verified), { count: 10, showOnHomepage: true });
  assert.equal(freeAtHomeCount([...verified, mk({ id: "nv", fee_type: "free" })]).showOnHomepage, false);
});

test("MCP: recommend_break_plan is paid-only; get_homepage_highlights is free", async () => {
  const connect = async (paid: boolean) => {
    const server = createExtracurricularMcpServer({ paid, today: TODAY });
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "0" });
    await Promise.all([server.connect(a), client.connect(b)]);
    return client;
  };
  const parse = (r: unknown) => JSON.parse((r as { content: Array<{ text: string }> }).content[0].text);
  const free = await connect(false);
  const names = (await free.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes("get_homepage_highlights") && !names.includes("recommend_break_plan"));
  const h = parse(await free.callTool({ name: "get_homepage_highlights", arguments: {} }));
  assert.equal(h.free_at_home.showOnHomepage, false);
  assert.equal(h.big_company_wall[0].name, "Google");
  const paid = await connect(true);
  const r = parse(
    await paid.callTool({ name: "recommend_break_plan", arguments: { grade: 10, goal: "math_science", country: "CA", region: "ON", window: SUMMER } }),
  );
  assert.equal(r.plan[0].activityId, "shad-canada");
  assert.ok(Array.isArray(r.notes) && Array.isArray(r.reminders));
});
