/**
 * Stage 1b: Tiered page fetcher with 7-day SHA-1 cache, robots.txt & per-domain rate limit.
 *   Tier 1: native fetch (EdmoatActivitiesBot UA)
 *   Tier 2: Playwright headless Chromium when text < 500 chars or 403/429/empty shell
 *   Tier 3: unpdf for .pdf documents
 *
 * Cache layout: data/cache/pages/<id>/<sha1(url)>.{html,txt,json}
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser } from "playwright";
import { htmlToText } from "../extract-fields.js";
import {
  extractLinksFromHtml,
  extractUrlsFromSitemap,
  isAllowedByRobots,
  selectTopUrls,
  type DiscoveredUrl,
} from "./discover.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const p = (...s: string[]) => path.join(ROOT, ...s);

export const BOT_UA = "Mozilla/5.0 (compatible; EdmoatActivitiesBot/0.1; +https://edmoat.com)";
const MAX_TEXT_CHARS = 60_000;
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type FetchMethod = "fetch" | "browser" | "pdf";

export interface CachedPageMeta {
  url: string;
  final_url: string | null;
  status: number;
  fetched_at: string;
  content_hash: string;
  method: FetchMethod;
  consecutive_failures?: number;
}

export interface FetchedPage {
  url: string;
  text: string;
  html: string;
  meta: CachedPageMeta;
  fromCache: boolean;
  hashChanged: boolean;
}

export function sha1(s: string): string {
  return createHash("sha1").update(s).digest("hex");
}

// Per-domain >= 1s rate limiter
const lastDomainHit = new Map<string, number>();
export async function rateLimitDomain(url: string, minIntervalMs = 1000): Promise<void> {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return;
  }
  const now = Date.now();
  const prev = lastDomainHit.get(host) ?? 0;
  const wait = prev + minIntervalMs - now;
  lastDomainHit.set(host, Math.max(now, prev + minIntervalMs));
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
}

const robotsCache = new Map<string, string | null>();
async function getRobotsTxt(origin: string): Promise<string | null> {
  if (robotsCache.has(origin)) return robotsCache.get(origin) ?? null;
  try {
    await rateLimitDomain(origin);
    const res = await fetch(`${origin}/robots.txt`, {
      headers: { "User-Agent": BOT_UA },
      signal: AbortSignal.timeout(8_000),
    });
    const txt = res.ok ? await res.text() : null;
    robotsCache.set(origin, txt);
    return txt;
  } catch {
    robotsCache.set(origin, null);
    return null;
  }
}

let sharedBrowser: Browser | null = null;
async function getBrowser(): Promise<Browser> {
  if (sharedBrowser) return sharedBrowser;
  const { chromium } = await import("playwright");
  try {
    sharedBrowser = await chromium.launch({ headless: true });
    return sharedBrowser;
  } catch {
    const macChrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
    if (existsSync(macChrome)) {
      sharedBrowser = await chromium.launch({ headless: true, executablePath: macChrome });
      return sharedBrowser;
    }
    throw new Error("Playwright Chromium not found (run `npx playwright install chromium`)");
  }
}

export async function closeCrawlerBrowser(): Promise<void> {
  if (sharedBrowser) {
    await sharedBrowser.close().catch(() => {});
    sharedBrowser = null;
  }
}

async function extractPdfText(buf: Uint8Array): Promise<string> {
  const { extractText } = await import("unpdf");
  const result = await extractText(buf, { mergePages: true });
  const raw = Array.isArray(result.text) ? result.text.join("\n") : result.text;
  return raw.replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim().slice(0, MAX_TEXT_CHARS);
}

export function readCachedPage(id: string, url: string): { meta: CachedPageMeta; text: string; html: string } | null {
  const dir = p("data/cache/pages", id);
  const key = sha1(url);
  const metaPath = path.join(dir, `${key}.json`);
  const txtPath = path.join(dir, `${key}.txt`);
  if (!existsSync(metaPath) || !existsSync(txtPath)) return null;
  try {
    const meta = JSON.parse(readFileSync(metaPath, "utf8")) as CachedPageMeta;
    const text = readFileSync(txtPath, "utf8");
    const htmlPath = path.join(dir, `${key}.html`);
    const html = existsSync(htmlPath) ? readFileSync(htmlPath, "utf8") : "";
    return { meta, text, html };
  } catch {
    return null;
  }
}

export function writeCachedPage(id: string, url: string, html: string, text: string, meta: CachedPageMeta): void {
  const dir = p("data/cache/pages", id);
  mkdirSync(dir, { recursive: true });
  const key = sha1(url);
  writeFileSync(path.join(dir, `${key}.html`), html, "utf8");
  writeFileSync(path.join(dir, `${key}.txt`), text, "utf8");
  writeFileSync(path.join(dir, `${key}.json`), JSON.stringify(meta, null, 2) + "\n", "utf8");
}

export async function fetchOneUrl(
  id: string,
  url: string,
  opts: { force?: boolean; respectRobots?: boolean; allowBrowser?: boolean } = {},
): Promise<FetchedPage> {
  const cached = readCachedPage(id, url);
  if (!opts.force && cached && cached.meta.status >= 200 && cached.meta.status < 400) {
    const age = Date.now() - Date.parse(cached.meta.fetched_at);
    if (Number.isFinite(age) && age < CACHE_TTL_MS && cached.text.length > 0) {
      return { url, text: cached.text, html: cached.html, meta: cached.meta, fromCache: true, hashChanged: false };
    }
  }

  if (opts.respectRobots !== false) {
    const origin = new URL(url).origin;
    const robots = await getRobotsTxt(origin);
    if (!isAllowedByRobots(url, robots)) {
      throw new Error("Blocked by robots.txt");
    }
  }

  await rateLimitDomain(url);

  let html = "";
  let text = "";
  let status = 0;
  let finalUrl: string | null = null;
  let method: FetchMethod = "fetch";
  let needBrowser = false;

  try {
    const res = await fetch(url, {
      headers: { "User-Agent": BOT_UA, Accept: "text/html,application/xhtml+xml,application/pdf,*/*" },
      redirect: "follow",
      signal: AbortSignal.timeout(20_000),
    });
    status = res.status;
    finalUrl = res.url && res.url !== url ? res.url : null;
    const ctype = (res.headers.get("content-type") ?? "").toLowerCase();

    if (ctype.includes("application/pdf") || /\.pdf(\?|$)/i.test(res.url || url)) {
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = new Uint8Array(await res.arrayBuffer());
      text = await extractPdfText(buf);
      method = "pdf";
    } else if (res.status === 403 || res.status === 429) {
      needBrowser = true;
    } else if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    } else {
      html = await res.text();
      text = htmlToText(html).slice(0, MAX_TEXT_CHARS);
      if (text.length < 500) needBrowser = true;
    }
  } catch (err) {
    if (status === 404 || status === 410) throw err;
    needBrowser = true;
  }

  if (needBrowser && opts.allowBrowser !== false) {
    try {
      const browser = await getBrowser();
      const page = await browser.newPage({ userAgent: BOT_UA });
      try {
        const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20_000 });
        await page.waitForTimeout(1500);
        const bStatus = resp?.status() ?? 200;
        const bHtml = await page.content();
        const bText = htmlToText(bHtml).slice(0, MAX_TEXT_CHARS);
        if (bText.length > text.length || status === 403 || status === 429 || status === 0) {
          html = bHtml;
          text = bText;
          status = bStatus;
          finalUrl = page.url() !== url ? page.url() : finalUrl;
          method = "browser";
        }
      } finally {
        await page.close();
      }
    } catch (bErr) {
      if (!text && status === 0) throw bErr;
    }
  }

  if (status >= 400) {
    throw new Error(`HTTP ${status}`);
  }
  if (!text) {
    throw new Error("Empty page text");
  }

  const contentHash = sha1(text);
  const hashChanged = cached ? cached.meta.content_hash !== contentHash : true;
  const meta: CachedPageMeta = {
    url,
    final_url: finalUrl,
    status,
    fetched_at: new Date().toISOString(),
    content_hash: contentHash,
    method,
    consecutive_failures: 0,
  };
  writeCachedPage(id, url, html, text, meta);
  return { url, text, html, meta, fromCache: false, hashChanged };
}

export async function crawlActivityPages(
  id: string,
  recordLink: string,
  opts: { force?: boolean; maxExtra?: number; allowBrowser?: boolean } = {},
): Promise<{ pages: FetchedPage[]; discovered: DiscoveredUrl[]; errors: Array<{ url: string; error: string }> }> {
  const errors: Array<{ url: string; error: string }> = [];
  let homePage: FetchedPage;
  try {
    homePage = await fetchOneUrl(id, recordLink, opts);
  } catch (e) {
    return {
      pages: [],
      discovered: [{ url: recordLink, score: 100, source: "homepage" }],
      errors: [{ url: recordLink, error: (e as Error).message }],
    };
  }

  const origin = new URL(homePage.meta.final_url ?? recordLink).origin;
  let sitemapUrls: string[] = [];
  try {
    const robots = await getRobotsTxt(origin);
    if (isAllowedByRobots(`${origin}/sitemap.xml`, robots)) {
      await rateLimitDomain(`${origin}/sitemap.xml`);
      const sRes = await fetch(`${origin}/sitemap.xml`, {
        headers: { "User-Agent": BOT_UA },
        signal: AbortSignal.timeout(8_000),
      });
      if (sRes.ok) {
        const xml = await sRes.text();
        sitemapUrls = extractUrlsFromSitemap(xml).slice(0, 200);
      }
    }
  } catch {
    // sitemap is optional
  }

  const homeLinks = homePage.html ? extractLinksFromHtml(homePage.html, homePage.meta.final_url ?? recordLink) : [];
  const discovered = selectTopUrls(recordLink, homeLinks, sitemapUrls, opts.maxExtra ?? 6);
  const pages: FetchedPage[] = [homePage];

  for (const d of discovered.slice(1)) {
    try {
      const pRes = await fetchOneUrl(id, d.url, opts);
      pages.push(pRes);
    } catch (e) {
      errors.push({ url: d.url, error: (e as Error).message });
    }
  }

  return { pages, discovered, errors };
}
