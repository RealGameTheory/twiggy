import { createHash } from "node:crypto";
import { q } from "./db/client";
import { AppError } from "./errors";

/**
 * Fixed-window rate limiter kept in Postgres, because serverless instances
 * share no memory. One atomic upsert per check, so concurrent requests cannot
 * slip past the limit. Keys are hashed: no raw IP address or email is stored.
 */
export interface Limit {
  /** Requests allowed per window. */
  max: number;
  windowMs: number;
}

export const LIMITS = {
  login: { max: 8, windowMs: 10 * 60_000 }, // per IP + email
  loginIp: { max: 40, windowMs: 10 * 60_000 },
  signup: { max: 20, windowMs: 60 * 60_000 }, // per IP
  evalToken: { max: 120, windowMs: 10 * 60_000 }, // per IP
  chat: { max: 30, windowMs: 60_000 }, // per user
  mcp: { max: 300, windowMs: 60_000 }, // per user
  mcpToken: { max: 10, windowMs: 60 * 60_000 }, // per user
  groupAdd: { max: 60, windowMs: 60_000 }, // per IP, guests adding to a shared order
  groupCreate: { max: 10, windowMs: 60 * 60_000 }, // per user
  api: { max: 600, windowMs: 60_000 }, // per IP, every other REST call
} satisfies Record<string, Limit>;

const enabled = () => process.env.RATE_LIMIT !== "off";

/** On Vercel these headers are set by the platform and cannot be spoofed by the caller. */
export function clientIp(req: Request): string {
  const real = req.headers.get("x-real-ip");
  if (real) return real.trim().slice(0, 64);
  const fwd = req.headers.get("x-forwarded-for");
  return (fwd?.split(",")[0] ?? "local").trim().slice(0, 64) || "local";
}

export async function rateLimit(bucket: keyof typeof LIMITS, subject: string): Promise<void> {
  if (!enabled()) return;
  const { max, windowMs } = LIMITS[bucket];
  const key = createHash("sha256").update(`${bucket}:${subject}`).digest("hex").slice(0, 40);
  const now = Date.now();
  const rows = await q<{ count: number; window_start: string }>(
    `INSERT INTO rate_limits (key, window_start, count) VALUES ($1, $2, 1)
     ON CONFLICT (key) DO UPDATE SET
       count = CASE WHEN rate_limits.window_start + $3 <= $2 THEN 1 ELSE rate_limits.count + 1 END,
       window_start = CASE WHEN rate_limits.window_start + $3 <= $2 THEN $2 ELSE rate_limits.window_start END
     RETURNING count, window_start`,
    [key, now, windowMs],
  );
  // Housekeeping on roughly 1 in 200 checks keeps the table small without a cron job.
  if (Math.random() < 0.005) q("DELETE FROM rate_limits WHERE window_start < $1", [now - 24 * 3600_000]).catch(() => {});
  const count = Number(rows[0]?.count ?? 1);
  if (count > max) {
    const retry = Math.max(1, Math.ceil((Number(rows[0].window_start) + windowMs - now) / 1000));
    throw new AppError("RATE_LIMITED", `Too many requests. Try again in ${retry} seconds.`, { retry_after_seconds: retry });
  }
}
