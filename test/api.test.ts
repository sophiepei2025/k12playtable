import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { handleRecommend, parseRecommendInput } from "../src/api/handlers.js";

const BODY = { grade: 10, goal: "cs", country: "CA", region: "ON", environment: "any", window: { start: "2026-12-19", end: "2027-01-03" } };

async function withServer(fn: (url: string) => Promise<void>) {
  const prev = process.env.PAID_ACCESS_TOKENS;
  process.env.PAID_ACCESS_TOKENS = "tok-a, tok-b";
  const srv: Server = createServer((req, res) => void handleRecommend(req, res));
  await new Promise<void>((r) => srv.listen(0, r));
  try {
    await fn(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/api/recommend`);
  } finally {
    srv.close();
    if (prev === undefined) delete process.env.PAID_ACCESS_TOKENS;
    else process.env.PAID_ACCESS_TOKENS = prev;
  }
}

const post = (url: string, body: unknown, token?: string) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });

test("/api/recommend: 401 without or with a wrong token, no plan leaked", async () => {
  await withServer(async (url) => {
    for (const tok of [undefined, "nope"]) {
      const r = await post(url, BODY, tok);
      assert.equal(r.status, 401);
      const j = (await r.json()) as Record<string, unknown>;
      assert.equal(j.plan, undefined);
    }
  });
});

test("/api/recommend: 200 with a valid token returns a plan", async () => {
  await withServer(async (url) => {
    const r = await post(url, BODY, "tok-b");
    assert.equal(r.status, 200);
    const j = (await r.json()) as { plan: unknown[]; notes: unknown[] };
    assert.ok(Array.isArray(j.plan));
    assert.ok(Array.isArray(j.notes));
  });
});

test("/api/recommend: 400 on bad input, GET is 405", async () => {
  await withServer(async (url) => {
    assert.equal((await post(url, { ...BODY, grade: 7 }, "tok-a")).status, 400);
    assert.equal((await fetch(url)).status, 405);
  });
});

test("parseRecommendInput validates fields", () => {
  assert.equal(typeof parseRecommendInput({ ...BODY, goal: "astrology" }), "string");
  assert.equal(typeof parseRecommendInput({ ...BODY, window: { start: "2027-01-03", end: "2026-12-19" } }), "string");
  assert.equal(typeof parseRecommendInput({ ...BODY, region: "<script>" }), "string");
  const ok = parseRecommendInput({ ...BODY, region: "on" });
  assert.ok(typeof ok === "object" && ok.region === "ON");
});
