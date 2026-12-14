/**
 * Stage 5: Re-check verified_fields source URLs for content-hash changes or broken links.
 *   npx tsx scripts/crawl/recheck.ts              # dry run / check hashes
 *   npx tsx scripts/crawl/recheck.ts --yes        # re-extract changed pages into data/review/
 *
 * Writes 404 or >=3 consecutive failures to data/reports/link-health.md.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Activity } from "../../src/core/schema.js";
import { LlmClient } from "../../src/core/llm.js";
import { closeCrawlerBrowser, fetchOneUrl, readCachedPage, writeCachedPage, type CachedPageMeta } from "./fetch.js";
import { runV2Extraction } from "./v2.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const p = (...s: string[]) => path.join(ROOT, ...s);

export interface RecheckOutcome {
  id: string;
  url: string;
  status: "unchanged" | "changed" | "new_baseline" | "broken";
  consecutive_failures: number;
  error?: string;
}

export function evaluateRecheckHash(
  prevMeta: CachedPageMeta | null,
  newHash: string,
): "unchanged" | "changed" | "new_baseline" {
  if (!prevMeta) return "new_baseline";
  return prevMeta.content_hash === newHash ? "unchanged" : "changed";
}

export function recordRecheckFailure(prevMeta: CachedPageMeta | null, errorMsg: string, url: string): CachedPageMeta {
  const prevFails = prevMeta?.consecutive_failures ?? 0;
  const is404 = /\b404\b|\b410\b/.test(errorMsg);
  return {
    url,
    final_url: prevMeta?.final_url ?? null,
    status: is404 ? 404 : 0,
    fetched_at: new Date().toISOString(),
    content_hash: prevMeta?.content_hash ?? "",
    method: prevMeta?.method ?? "fetch",
    consecutive_failures: prevFails + 1,
  };
}

export function isUnhealthyLink(meta: CachedPageMeta): boolean {
  return meta.status === 404 || meta.status === 410 || (meta.consecutive_failures ?? 0) >= 3;
}

async function main() {
  try {
    process.loadEnvFile?.(p(".env"));
  } catch {
    /* ignore */
  }
  const YES = process.argv.includes("--yes");
  const activities = JSON.parse(readFileSync(p("data/activities.json"), "utf8")) as Activity[];
  const verifiedList = activities.filter((a) => a.last_verified && a.verified_fields.length > 0 && a.status === "active");

  console.log(`recheck: ${verifiedList.length} verified active record(s)`);
  const outcomes: RecheckOutcome[] = [];
  const unhealthy: Array<{ id: string; name: string; url: string; status: number; failures: number; error: string }> = [];
  const changedIds = new Set<string>();

  try {
    for (const a of verifiedList) {
      const urls = [...new Set(a.sources.length ? a.sources : [a.link])];
      for (const url of urls) {
        const prev = readCachedPage(a.id, url);
        try {
          const res = await fetchOneUrl(a.id, url, { force: true });
          const state = evaluateRecheckHash(prev?.meta ?? null, res.meta.content_hash);
          outcomes.push({ id: a.id, url, status: state, consecutive_failures: 0 });
          if (state === "changed") changedIds.add(a.id);
          console.log(`  ${state === "changed" ? "↻" : "✓"} ${a.id} (${url}): ${state}`);
        } catch (e) {
          const msg = (e as Error).message;
          const failMeta = recordRecheckFailure(prev?.meta ?? null, msg, url);
          writeCachedPage(a.id, url, prev?.html ?? "", prev?.text ?? "", failMeta);
          outcomes.push({ id: a.id, url, status: "broken", consecutive_failures: failMeta.consecutive_failures ?? 1, error: msg });
          if (isUnhealthyLink(failMeta)) {
            unhealthy.push({
              id: a.id,
              name: a.name,
              url,
              status: failMeta.status,
              failures: failMeta.consecutive_failures ?? 1,
              error: msg,
            });
          }
          console.log(`  ✗ ${a.id} (${url}): ${msg} (failures=${failMeta.consecutive_failures})`);
        }
      }
    }

    if (YES && changedIds.size > 0) {
      const client = new LlmClient();
      for (const id of changedIds) {
        const a = verifiedList.find((x) => x.id === id)!;
        const r = await runV2Extraction(client.configured ? client : null, { id: a.id, name: a.name, link: a.link, candidate: false }, { force: false });
        mkdirSync(p("data/review"), { recursive: true });
        writeFileSync(p("data/review", `${a.id}.json`), JSON.stringify(r.review, null, 2) + "\n");
        console.log(`  → re-extracted ${a.id} into data/review/${a.id}.json`);
      }
    }
  } finally {
    await closeCrawlerBrowser();
  }

  mkdirSync(p("data/reports"), { recursive: true });
  const lines = [
    "# Link Health Report (crawl:recheck)",
    "",
    `Generated on ${new Date().toISOString().slice(0, 10)} · Checked ${outcomes.length} URL(s) across ${verifiedList.length} verified record(s).`,
    "",
    "| id | name | url | status | consecutive_failures | error |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  if (unhealthy.length === 0) {
    lines.push("| — | All verified links healthy (no 404 or ≥3 consecutive failures) | — | — | 0 | — |");
  } else {
    for (const u of unhealthy) {
      lines.push(`| \`${u.id}\` | ${u.name} | ${u.url} | ${u.status} | ${u.failures} | ${u.error.replace(/\|/g, "\\|")} |`);
    }
  }
  writeFileSync(p("data/reports/link-health.md"), lines.join("\n") + "\n");
  console.log(`Saved data/reports/link-health.md (${unhealthy.length} unhealthy)`);
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
