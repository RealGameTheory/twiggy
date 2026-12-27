import { AppError } from "./errors";
import { SESSION_COOKIE } from "./users";

export function json(data: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...(init.headers ?? {}) },
  });
}

export function errorResponse(e: unknown) {
  if (e instanceof AppError) {
    const retry = e.code === "RATE_LIMITED" ? String(e.details?.retry_after_seconds ?? 60) : null;
    return json({ error: e.toJSON() }, { status: e.status, headers: retry ? { "retry-after": retry } : {} });
  }
  console.error("[api] unhandled", e);
  return json({ error: { code: "INTERNAL", message: "Something went wrong on Twiggy's side." } }, { status: 500 });
}

/** Wraps a route handler so every AppError becomes a clean JSON error with the right status. */
export function route<C = unknown>(handler: (req: Request, ctx: C) => Promise<Response>) {
  return async (req: Request, ctx: C) => {
    try {
      return await handler(req, ctx);
    } catch (e) {
      return errorResponse(e);
    }
  };
}

export const MAX_BODY_BYTES = 64 * 1024;

/** Reads at most `max` bytes of the body, so a huge upload is cut off instead of buffered. */
export async function readLimited(req: Request, max = MAX_BODY_BYTES): Promise<string> {
  if (Number(req.headers.get("content-length") ?? 0) > max) throw new AppError("VALIDATION", "Request body is too large.");
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new AppError("VALIDATION", "Request body is too large.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function body(req: Request): Promise<Record<string, any>> {
  const text = await readLimited(req);
  try {
    const data = JSON.parse(text);
    if (data && typeof data === "object" && !Array.isArray(data)) return data;
  } catch {
    /* fall through */
  }
  throw new AppError("VALIDATION", "Request body must be a JSON object.");
}

/**
 * CSRF defence in depth, on top of the SameSite=Lax cookie: a browser request
 * that changes state must come from this site. Browsers always send Origin (and
 * Sec-Fetch-Site) on cross-site POSTs; non-browser clients send neither and
 * cannot carry a victim's cookie, so they pass.
 */
export function assertSameOrigin(req: Request) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") throw new AppError("FORBIDDEN", "Cross-site request refused.");
  const origin = req.headers.get("origin");
  if (!origin) return;
  let originHost = "";
  try {
    originHost = new URL(origin).host;
  } catch {
    /* "null" or malformed */
  }
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? new URL(req.url).host;
  if (originHost !== host) throw new AppError("FORBIDDEN", "Cross-site request refused.");
}

export function sessionCookie(token: string | null) {
  const secure = process.env.NODE_ENV === "production" ? " Secure;" : "";
  return token
    ? `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax;${secure} Max-Age=${30 * 24 * 3600}`
    : `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax;${secure} Max-Age=0`;
}

const num = (v: string | null) => (v == null || v === "" || !Number.isFinite(Number(v)) ? undefined : Number(v));
const str = (v: string | null, max: number) => (v == null ? undefined : v.slice(0, max));
const bool = (v: string | null) => (v == null ? undefined : ["1", "true", "yes"].includes(v.toLowerCase()));

export function searchFiltersFromUrl(url: URL) {
  const p = url.searchParams;
  return {
    query: str(p.get("query") ?? p.get("q"), 120),
    cuisine: str(p.get("cuisine"), 40),
    city: str(p.get("city"), 40),
    restaurant_id: str(p.get("restaurant_id"), 20),
    veg_only: bool(p.get("veg_only") ?? p.get("veg")),
    jain_only: bool(p.get("jain_only")),
    max_price: num(p.get("max_price")),
    min_rating: num(p.get("min_rating")),
    max_eta_minutes: num(p.get("max_eta_minutes") ?? p.get("max_eta")),
    min_spice: num(p.get("min_spice")),
    max_spice: num(p.get("max_spice")),
    exclude_allergens: p.get("exclude_allergens")?.slice(0, 300).split(",").filter(Boolean).slice(0, 20),
    include_closed: bool(p.get("include_closed")),
    sort_by: (p.get("sort_by") as any) ?? undefined,
    limit: num(p.get("limit")),
  };
}
