import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  extractLinksFromHtml,
  extractUrlsFromSitemap,
  isAllowedByRobots,
  scoreUrl,
  selectTopUrls,
} from "../scripts/crawl/discover.js";
import { extractRulesFromPage } from "../scripts/crawl/rules.js";
import { chunkPages, FIELD_GROUPS, mergeRuleAndLlm, selectTopChunks } from "../scripts/crawl/v2.js";
import { evaluateRecheckHash, isUnhealthyLink, recordRecheckFailure } from "../scripts/crawl/recheck.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const readFixture = (name: string) => readFileSync(path.join(ROOT, "data/cache/pages", name), "utf8");

test("discover: scores official subpages, drops third-party/assets, and respects robots.txt", () => {
  const html = `
    <a href="/apply">How to Apply</a>
    <a href="/tuition-and-financial-aid">Tuition & Financial Aid</a>
    <a href="/news/2021/old-post">Old News</a>
    <a href="/banner.jpg">Banner</a>
    <a href="https://reddit.com/r/applyingtocollege">Reddit</a>
    <a href="https://www.example.org/deadlines">Dates and Deadlines</a>
  `;
  const links = extractLinksFromHtml(html, "https://www.example.org/");
  const sitemap = extractUrlsFromSitemap(`<urlset><url><loc>https://www.example.org/faq</loc></url><url><loc>https://www.example.org/eligibility</loc></url></urlset>`);
  const top = selectTopUrls("https://www.example.org/", links, sitemap, 6);

  assert.equal(top[0]?.url, "https://www.example.org/");
  const urls = top.map((x) => x.url);
  assert.ok(urls.includes("https://www.example.org/apply"));
  assert.ok(urls.includes("https://www.example.org/tuition-and-financial-aid"));
  assert.ok(urls.includes("https://www.example.org/deadlines"));
  assert.ok(urls.includes("https://www.example.org/eligibility"));
  assert.ok(!urls.some((u) => u.includes("reddit.com") || u.includes("banner.jpg") || u.includes("/news/2021/")));
  assert.ok(scoreUrl("https://www.example.org/apply", "Apply now") > scoreUrl("https://www.example.org/about", "About"));

  const robots = "User-agent: *\nDisallow: /private/\nAllow: /private/public-faq\n";
  assert.equal(isAllowedByRobots("https://www.example.org/apply", robots), true);
  assert.equal(isAllowedByRobots("https://www.example.org/private/admin", robots), false);
  assert.equal(isAllowedByRobots("https://www.example.org/private/public-faq", robots), true);
});

test("rules: extracts dates, cost, free/stipend, grades, eligibility, and JSON-LD offline", () => {
  const cosmosText = readFixture("cosmos.txt");
  const rCosmos = extractRulesFromPage(cosmosText, "https://cosmos-ucop.ucdavis.edu/app/main/", "", "2026-11-23");
  assert.equal(rCosmos.app_open?.value, "2027-01-06");
  assert.equal(rCosmos.app_open?.year_inferred, undefined);
  assert.equal(rCosmos.app_deadline?.value, "2027-02-05");
  assert.equal(rCosmos.total_weeks?.value, 4);

  const cmuText = readFixture("carnegie_mellon_cs_scholars.txt");
  const rCmu = extractRulesFromPage(cmuText, "https://www.cmu.edu/pre-college/academic-programs/computer-science-scholars.html", "", "2026-11-23");
  assert.equal(rCmu.fee_type?.value, "free");
  assert.equal(rCmu.total_weeks?.value, 4);
  assert.deepEqual(rCmu.citizenship?.value, ["US"]);

  const html = `
    <script type="application/ld+json">
      {"@type":"Event","startDate":"2027-07-05","endDate":"2027-08-01","offers":{"@type":"Offer","price":1500,"priceCurrency":"CAD"}}
    </script>
  `;
  const syntheticText = `
    Applications close on January 15 for the upcoming summer cohort.
    Participants receive a paid internship stipend of $20/hr during the 8-week program.
    Open to students in grades 10-12 and open to international students worldwide.
  `;
  const rSyn = extractRulesFromPage(syntheticText, "https://example.ca/program", html, "2026-11-23");
  assert.equal(rSyn.start?.value, "2027-07-05");
  assert.equal(rSyn.end?.value, "2027-08-01");
  assert.deepEqual(rSyn.cost?.value, { min: 1500, max: 1500, currency: "CAD" });
  assert.equal(rSyn.app_deadline?.value, "2027-01-15");
  assert.equal(rSyn.app_deadline?.year_inferred, true);
  assert.equal(rSyn.fee_type?.value, "stipend");
  assert.deepEqual(rSyn.grades?.value, [10, 11, 12]);
  assert.equal(rSyn.international_ok?.value, true);
});

test("chunks: splits pages into ~600-char chunks and selects relevant top chunks per group", () => {
  const cmuText = readFixture("carnegie_mellon_cs_scholars.txt");
  const chunks = chunkPages([{ url: "https://cmu.edu/css", text: cmuText }], 600);
  assert.ok(chunks.length >= 4);
  assert.ok(chunks.every((c) => c.source_url === "https://cmu.edu/css" && c.text.length > 0));

  const eligGroup = FIELD_GROUPS.find((g) => g.id === "eligibility")!;
  const topElig = selectTopChunks(chunks, eligGroup, 4);
  assert.ok(topElig.length > 0 && topElig.length <= 4);
  assert.ok(topElig.some((c) => /citizen|grade|eligible/i.test(c.text)));
});

test("merge: assigns high on agreement, medium on single-source, and conflict on disagreement", () => {
  const rules = {
    app_deadline: { value: "2027-01-06", quote: "Application deadline is January 6, 2027.", source_url: "https://example.org/apply" },
    total_weeks: { value: 4, quote: "This is a 4-week residential program.", source_url: "https://example.org/" },
    fee_type: { value: "free", quote: "The program is tuition-free for all admitted students.", source_url: "https://example.org/aid" },
  };
  const llm = {
    app_deadline: { value: "2027-01-06", quote: "Application deadline is January 6, 2027.", source_url: "https://example.org/apply" },
    total_weeks: { value: 6, quote: "Students attend for 6 weeks in summer.", source_url: "https://example.org/faq" },
    city: { value: "Toronto", quote: "Hosted on campus in Toronto, Ontario.", source_url: "https://example.org/" },
  };
  const methods = new Map<string, "fetch" | "browser" | "pdf">([
    ["https://example.org/apply", "fetch"],
    ["https://example.org/", "fetch"],
    ["https://example.org/aid", "browser"],
    ["https://example.org/faq", "fetch"],
  ]);

  const { mergedKept, evidence, conflicts } = mergeRuleAndLlm(rules, llm, methods);
  assert.equal(evidence.app_deadline?.confidence, "high");
  assert.equal(evidence.fee_type?.confidence, "medium");
  assert.equal(evidence.city?.confidence, "medium");
  assert.equal(evidence.total_weeks?.confidence, "conflict");
  assert.deepEqual(conflicts, ["total_weeks"]);
  assert.equal(evidence.total_weeks?.rule_value, 4);
  assert.equal(evidence.total_weeks?.llm_value, 6);
  assert.equal(mergedKept.total_weeks, undefined);
});

test("recheck: detects hash changes and tracks consecutive failures", () => {
  const baseMeta = {
    url: "https://example.org/",
    final_url: null,
    status: 200,
    fetched_at: "2026-11-01T00:00:00.000Z",
    content_hash: "abc123",
    method: "fetch" as const,
    consecutive_failures: 0,
  };
  assert.equal(evaluateRecheckHash(null, "abc123"), "new_baseline");
  assert.equal(evaluateRecheckHash(baseMeta, "abc123"), "unchanged");
  assert.equal(evaluateRecheckHash(baseMeta, "def456"), "changed");

  const f1 = recordRecheckFailure(baseMeta, "timeout", "https://example.org/");
  assert.equal(f1.consecutive_failures, 1);
  assert.equal(isUnhealthyLink(f1), false);

  const f3 = recordRecheckFailure({ ...f1, consecutive_failures: 2 }, "timeout", "https://example.org/");
  assert.equal(f3.consecutive_failures, 3);
  assert.equal(isUnhealthyLink(f3), true);

  const f404 = recordRecheckFailure(baseMeta, "HTTP 404", "https://example.org/");
  assert.equal(f404.status, 404);
  assert.equal(isUnhealthyLink(f404), true);
});
