import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync, rmSync } from "node:fs";
import { importOne, parseExternal, classifySource, baseDomain } from "../scripts/import-external.js";

const PAGE = `<html><body><h1>Ocean Awareness Contest</h1>
<p>The 2027 Contest deadline is June 13, 2027 at 11:59 PM ET.</p>
<p>The contest is free to enter and open to students worldwide in grades 6-12.</p>
<p>Presented by the Bow Seat Ocean Awareness Programs.</p></body></html>`;

test("source classification and domain base", () => {
  assert.equal(baseDomain("https://www.bowseat.org/a"), "bowseat.org");
  assert.equal(baseDomain("https://foo.example.co.uk/x"), "example.co.uk");
  assert.equal(classifySource("https://bowseat.org/x", "https://apply.bowseat.org/y"), "own");
  assert.equal(classifySource("https://bowseat.org/x", "https://en.wikipedia.org/wiki/Bow"), "third_party");
  assert.equal(classifySource("https://bowseat.org/x", "https://www.collegevine.com/x"), "third_party");
});

test("parseExternal accepts pasted chat output with a json block", () => {
  const r = parseExternal('第 1 批：1 个项目\n```json\n[{"id":"x","fields":{}}]\n```');
  assert.equal(r[0].id, "x");
});

test("import re-checks quotes against a fresh fetch; fabricated and third-party evidence dropped", async () => {
  const srv = createServer((_q, res) => { res.setHeader("Content-Type", "text/html"); res.end(PAGE); });
  await new Promise<void>((r) => srv.listen(0, r));
  const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/contest`;
  try {
    const r = await importOne(
      {
        id: "bow-seat-ocean-awareness-contest",
        status: "active",
        organizer_name: { value: "Bow Seat", quote: "Presented by the Bow Seat Ocean Awareness Programs.", source_url: url },
        fields: {
          app_deadline: { value: "2027-06-13", quote: "The 2027 Contest deadline is June 13, 2027 at 11:59 PM ET.", source_url: url },
          fee_type: { value: "free", quote: "The contest is free to enter and open to students worldwide in grades 6-12.", source_url: url },
          // fabricated: not on the page
          hours_per_week: { value: 5, quote: "Students spend about 5 hours per week on their entries.", source_url: url },
          // third-party source
          selectivity: { value: "open", quote: "Anyone can enter this contest, it is open to all.", source_url: "https://www.collegevine.com/x" },
        },
        not_stated: [],
        sources_checked: [url],
      },
      new Map(),
    );
    assert.ok(!("error" in r));
    const rev = JSON.parse(readFileSync("data/review/bow-seat-ocean-awareness-contest.json", "utf8"));
    assert.deepEqual(rev.proposed_patch.dates, { app_deadline: "2027-06-13" });
    assert.equal(rev.proposed_patch.fee_type, "free");
    assert.equal(rev.proposed_patch.organizer.name, "Bow Seat");
    assert.equal(rev.proposed_patch.hours_per_week, undefined);
    assert.ok(rev.dropped_unquoted.includes("hours_per_week"));
    assert.ok(rev.external.rejected_source.some((x: { field: string }) => x.field === "selectivity"));
    assert.equal(rev.evidence.app_deadline.source_kind, "other_official");
  } finally {
    srv.close();
    rmSync("data/review/bow-seat-ocean-awareness-contest.json", { force: true });
  }
});

test("unknown id is reported, not written", async () => {
  const r = await importOne({ id: "nope-xyz", fields: {}, not_stated: [], sources_checked: [] }, new Map());
  assert.ok("error" in r);
});
