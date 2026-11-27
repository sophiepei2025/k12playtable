import type { IncomingMessage } from "node:http";

/**
 * Paid access check shared by /mcp and /api/recommend.
 * Bearer token must be in PAID_ACCESS_TOKENS (comma-separated).
 * Stopgap until per-family OAuth 2.1 + Stripe (v2).
 */
export function isPaid(req: IncomingMessage, env: Record<string, string | undefined> = process.env): boolean {
  const tokens = (env.PAID_ACCESS_TOKENS ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  if (!tokens.length) return false;
  const auth = req.headers.authorization ?? "";
  const m = auth.match(/^Bearer\s+(.+)$/i);
  return !!m && tokens.includes(m[1].trim());
}
