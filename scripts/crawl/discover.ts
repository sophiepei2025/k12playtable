/**
 * Stage 1a: Discover high-value official subpages (homepage links + /sitemap.xml).
 * Only keeps same-domain official URLs (using classifySource from import-external.ts).
 */
import { classifySource } from "../import-external.js";

export interface DiscoveredUrl {
  url: string;
  score: number;
  source: "homepage" | "sitemap" | "link";
  anchorText?: string;
}

const KEYWORD_WEIGHTS: Array<[RegExp, number]> = [
  [/\b(apply|application|how[-_\s]?to[-_\s]?apply)\b/i, 6],
  [/\b(deadline|dates|timeline|schedule|calendar)\b/i, 6],
  [/\b(tuition|cost|fee|fees|pricing|program[-_\s]?fee)\b/i, 6],
  [/\b(financial[-_\s]?aid|scholarship|scholarships|stipend|funding)\b/i, 5],
  [/\b(eligibility|requirements|admissions?|who[-_\s]?can[-_\s]?apply)\b/i, 5],
  [/\b(faq|faqs|program[-_\s]?details|overview|about)\b/i, 3],
];

const PENALTY_RE = /(\/news\/|\/press\/|\/blog\/|\/alumni|\/donate|\/privacy|\/terms|\/cookie|\/login|\/signin|\/cart|\/20(1\d|2[0-3])\/)/i;
const ASSET_EXT_RE = /\.(jpg|jpeg|png|gif|svg|webp|ico|css|js|mjs|woff2?|ttf|eot|mp4|mp3|zip|tar|gz)(\?|$)/i;

export function normalizeUrl(rawUrl: string): string {
  const u = new URL(rawUrl);
  u.hash = "";
  if (u.pathname.length > 1 && u.pathname.endsWith("/")) {
    u.pathname = u.pathname.slice(0, -1);
  }
  return u.toString();
}

export function scoreUrl(url: string, anchorText = ""): number {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return -100;
  }
  if (ASSET_EXT_RE.test(parsed.pathname)) return -100;
  const target = `${parsed.pathname} ${anchorText}`;
  let score = 0;
  for (const [re, w] of KEYWORD_WEIGHTS) {
    if (re.test(target)) score += w;
  }
  if (PENALTY_RE.test(parsed.pathname)) score -= 5;
  if (parsed.pathname.endsWith(".pdf")) score += 1;
  // Slightly prefer shallower paths when scores tie
  const depth = parsed.pathname.split("/").filter(Boolean).length;
  if (depth >= 1 && depth <= 3) score += 1;
  return score;
}

export function extractLinksFromHtml(html: string, baseUrl: string): Array<{ url: string; text: string }> {
  const out: Array<{ url: string; text: string }> = [];
  const re = /<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi;
  for (const m of html.matchAll(re)) {
    const href = (m[1] ?? m[2] ?? m[3] ?? "").trim();
    if (!href || href.startsWith("#") || /^(mailto:|tel:|javascript:)/i.test(href)) continue;
    try {
      const abs = new URL(href, baseUrl).toString();
      if (!/^https?:\/\//i.test(abs)) continue;
      const text = m[4].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      out.push({ url: abs, text });
    } catch {
      // ignore invalid URLs
    }
  }
  return out;
}

export function extractUrlsFromSitemap(xml: string): string[] {
  const out: string[] = [];
  for (const m of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/gi)) {
    const u = m[1].trim();
    if (/^https?:\/\//i.test(u)) out.push(u);
  }
  return out;
}

export function selectTopUrls(
  recordLink: string,
  homepageLinks: Array<{ url: string; text: string }>,
  sitemapUrls: string[],
  maxExtra = 6,
): DiscoveredUrl[] {
  const homeNorm = normalizeUrl(recordLink);
  const byNorm = new Map<string, DiscoveredUrl>();
  byNorm.set(homeNorm, { url: recordLink, score: 100, source: "homepage" });

  const consider = (rawUrl: string, text: string, source: "link" | "sitemap") => {
    let norm: string;
    try {
      norm = normalizeUrl(rawUrl);
    } catch {
      return;
    }
    if (norm === homeNorm) return;
    if (classifySource(recordLink, norm) !== "own") return;
    const score = scoreUrl(norm, text);
    if (score <= 0) return;
    const prev = byNorm.get(norm);
    if (!prev || score > prev.score) {
      byNorm.set(norm, { url: norm, score, source, anchorText: text || undefined });
    }
  };

  for (const l of homepageLinks) consider(l.url, l.text, "link");
  for (const u of sitemapUrls) consider(u, "", "sitemap");

  const home = byNorm.get(homeNorm)!;
  const extras = [...byNorm.values()]
    .filter((x) => x.source !== "homepage")
    .sort((a, b) => b.score - a.score || a.url.length - b.url.length)
    .slice(0, maxExtra);

  return [home, ...extras];
}

/** Simple robots.txt Disallow parser for * and EdmoatActivitiesBot. */
export function isAllowedByRobots(url: string, robotsTxt: string | null): boolean {
  if (!robotsTxt) return true;
  let pathname: string;
  try {
    pathname = new URL(url).pathname || "/";
  } catch {
    return false;
  }
  const lines = robotsTxt.split(/\r?\n/);
  let active = false;
  const disallows: string[] = [];
  const allows: string[] = [];
  for (const raw of lines) {
    const line = raw.replace(/#.*$/, "").trim();
    if (!line) {
      active = false;
      continue;
    }
    const uaMatch = line.match(/^user-agent:\s*(.+)$/i);
    if (uaMatch) {
      const ua = uaMatch[1].trim().toLowerCase();
      active = ua === "*" || ua.includes("edmoat");
      continue;
    }
    if (!active) continue;
    const dis = line.match(/^disallow:\s*(.*)$/i);
    if (dis && dis[1].trim()) disallows.push(dis[1].trim());
    const alw = line.match(/^allow:\s*(.*)$/i);
    if (alw && alw[1].trim()) allows.push(alw[1].trim());
  }
  const matchLen = (patterns: string[]) =>
    patterns.reduce((best, p) => (pathname.startsWith(p) && p.length > best ? p.length : best), 0);
  const disLen = matchLen(disallows);
  const alwLen = matchLen(allows);
  return disLen === 0 || alwLen >= disLen;
}
