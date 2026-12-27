import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { q } from "./db/client";
import { AppError } from "./errors";
import { CITIES, normalizeCity } from "./geo";
import { normalizeAllergens, normalizeDiet } from "./guardrails";
import { assertSameOrigin } from "./http";
import type { User } from "./types";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;

export const newId = (prefix: string, bytes = 9) => `${prefix}_${randomBytes(bytes).toString("base64url")}`;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const hash = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${hash.toString("hex")}`;
}

const MAX_PASSWORD = 200; // scrypt cost grows with input size; cap it so a huge password cannot burn CPU
const DUMMY_HASH = `scrypt$${"00".repeat(16)}$${"00".repeat(64)}`;

/**
 * Always runs scrypt, even for an unknown email or an account without a
 * password, so response time does not reveal whether an email is registered.
 */
async function verifyPassword(password: string, stored: string | null) {
  const [, saltHex = "", hashHex = ""] = (stored ?? DUMMY_HASH).split("$");
  const expected = Buffer.from(hashHex, "hex");
  if (expected.length !== 64) return false;
  const actual = await scrypt(password.slice(0, MAX_PASSWORD), Buffer.from(saltHex, "hex"), 64);
  return timingSafeEqual(actual, expected) && !!stored;
}

function rowToUser(r: any): User {
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    diet: r.diet,
    allergens: typeof r.allergens === "string" ? JSON.parse(r.allergens) : r.allergens,
    budget: r.budget == null ? null : Number(r.budget),
    city: r.city,
    address_line: r.address_line,
    lat: Number(r.lat),
    lng: Number(r.lng),
    is_eval: !!r.is_eval,
  };
}

export interface ProfileInput {
  name?: unknown;
  diet?: unknown;
  allergens?: unknown;
  budget?: unknown;
  city?: unknown;
  locality?: unknown;
  address_line?: unknown;
}

/** Validates and normalises a profile. `partial` keeps untouched fields undefined. */
function parseProfile(input: ProfileInput, partial: boolean) {
  const out: Partial<Pick<User, "name" | "diet" | "allergens" | "budget" | "city" | "address_line" | "lat" | "lng">> = {};

  if (input.diet !== undefined || !partial) {
    const diet = normalizeDiet(input.diet ?? "nonveg");
    if (!diet) throw new AppError("VALIDATION", "diet must be one of veg, jain, eggetarian, nonveg.");
    out.diet = diet;
  }
  if (input.allergens !== undefined || !partial) {
    if (input.allergens != null && !Array.isArray(input.allergens)) throw new AppError("VALIDATION", "allergens must be a list of strings.");
    out.allergens = normalizeAllergens(input.allergens ?? []);
    // A vegan profile is stored as vegetarian plus no dairy and no egg.
    if (typeof input.diet === "string" && input.diet.trim().toLowerCase() === "vegan") {
      out.allergens = [...new Set([...out.allergens, "dairy", "egg"])];
    }
  }
  if (input.budget !== undefined || !partial) {
    if (input.budget == null || input.budget === "") out.budget = null;
    else {
      const b = Number(input.budget);
      if (!Number.isFinite(b) || b <= 0 || b > 1_000_000) throw new AppError("VALIDATION", "budget must be a positive number of rupees.");
      out.budget = Math.round(b);
    }
  }
  if (input.city !== undefined || !partial) {
    const city = normalizeCity(input.city);
    if (!city) throw new AppError("VALIDATION", `city must be one of ${Object.keys(CITIES).join(", ")}.`);
    out.city = city;
    const c = CITIES[city];
    const loc = c.localities.find((l) => l.name.toLowerCase() === String(input.locality ?? "").trim().toLowerCase());
    out.lat = loc?.lat ?? c.lat;
    out.lng = loc?.lng ?? c.lng;
    const line = typeof input.address_line === "string" ? input.address_line.trim().slice(0, 200) : "";
    out.address_line = [line, loc?.name, city].filter(Boolean).join(", ");
  } else if (typeof input.address_line === "string") {
    out.address_line = input.address_line.trim().slice(0, 200);
  }
  if (input.name !== undefined || !partial) {
    out.name = String(input.name ?? "Guest").trim().slice(0, 60) || "Guest";
  }
  return out;
}

export async function createUser(input: ProfileInput & { email?: unknown; password?: unknown; is_eval?: boolean }): Promise<User> {
  const p = parseProfile(input, false);
  let email: string | null = null;
  let passwordHash: string | null = null;
  if (!input.is_eval) {
    if (typeof input.email !== "string" || typeof input.password !== "string") throw new AppError("VALIDATION", "email and password are required.");
    email = input.email.trim().toLowerCase();
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError("VALIDATION", "Enter a valid email address.");
    const password = input.password;
    if (password.length < 8) throw new AppError("VALIDATION", "Password needs at least 8 characters.");
    if (password.length > MAX_PASSWORD) throw new AppError("VALIDATION", `Password can be at most ${MAX_PASSWORD} characters.`);
    const taken = await q("SELECT 1 FROM users WHERE email = $1", [email]);
    if (taken.length) throw new AppError("EMAIL_TAKEN", "An account with this email already exists.");
    passwordHash = await hashPassword(password);
  }
  const id = newId("usr");
  // ON CONFLICT closes the race between the check above and this insert.
  const rows = await q(
    `INSERT INTO users (id,email,password_hash,name,diet,allergens,budget,city,address_line,lat,lng,is_eval,created_at)
     VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (email) DO NOTHING RETURNING *`,
    [id, email, passwordHash, p.name, p.diet, JSON.stringify(p.allergens), p.budget, p.city, p.address_line, p.lat, p.lng, !!input.is_eval, Date.now()],
  );
  if (!rows[0]) throw new AppError("EMAIL_TAKEN", "An account with this email already exists.");
  return rowToUser(rows[0]);
}

export async function userById(id: string): Promise<User | null> {
  const rows = await q<any>("SELECT * FROM users WHERE id = $1", [id]);
  return rows[0] ? rowToUser(rows[0]) : null;
}

export async function login(emailRaw: unknown, password: unknown): Promise<User> {
  const bad = () => new AppError("BAD_CREDENTIALS", "Email or password is incorrect.");
  if (typeof emailRaw !== "string" || typeof password !== "string") throw bad();
  const email = emailRaw.trim().toLowerCase().slice(0, 254);
  const rows = await q<any>("SELECT * FROM users WHERE email = $1 AND is_eval = FALSE", [email]);
  const ok = await verifyPassword(password, rows[0]?.password_hash ?? null);
  if (!ok || !rows[0]) throw bad();
  return rowToUser(rows[0]);
}

export async function updateProfile(user: User, input: ProfileInput): Promise<User> {
  const p = parseProfile(input, true);
  const next = { ...user, ...p };
  const rows = await q(
    `UPDATE users SET name=$2, diet=$3, allergens=$4::jsonb, budget=$5, city=$6, address_line=$7, lat=$8, lng=$9 WHERE id=$1 RETURNING *`,
    [user.id, next.name, next.diet, JSON.stringify(next.allergens), next.budget, next.city, next.address_line, next.lat, next.lng],
  );
  return rowToUser(rows[0]);
}

/* ------------------------------ tokens ----------------------------- */

const TTL: Record<string, number | null> = {
  session: 30 * 24 * 3600_000,
  mcp: 90 * 24 * 3600_000,
  eval: 7 * 24 * 3600_000,
};

export async function issueToken(userId: string, kind: "session" | "mcp" | "eval", label?: string) {
  const token = `twg_${kind === "session" ? "s" : kind === "mcp" ? "m" : "e"}_${randomBytes(32).toString("base64url")}`;
  const now = Date.now();
  await q("INSERT INTO auth_tokens (token_hash,user_id,kind,label,created_at,expires_at) VALUES ($1,$2,$3,$4,$5,$6)", [
    sha256(token), userId, kind, label ?? null, now, TTL[kind] ? now + TTL[kind]! : null,
  ]);
  return token;
}

export async function userFromToken(token: string | null | undefined): Promise<User | null> {
  if (!token || !token.startsWith("twg_") || token.length > 200) return null;
  const rows = await q<any>(
    `SELECT u.* FROM auth_tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1 AND (t.expires_at IS NULL OR t.expires_at > $2)`,
    [sha256(token), Date.now()],
  );
  return rows[0] ? rowToUser(rows[0]) : null;
}

export async function revokeToken(token: string) {
  await q("DELETE FROM auth_tokens WHERE token_hash = $1", [sha256(token)]);
}

export async function listMcpTokens(userId: string) {
  return q<{ label: string | null; created_at: string; expires_at: string | null }>(
    "SELECT label, created_at, expires_at FROM auth_tokens WHERE user_id = $1 AND kind = 'mcp' ORDER BY created_at DESC",
    [userId],
  );
}

export async function revokeMcpTokens(userId: string) {
  await q("DELETE FROM auth_tokens WHERE user_id = $1 AND kind = 'mcp'", [userId]);
}

export const SESSION_COOKIE = "twiggy_session";

/** The session token from the Cookie header, or null. Tokens are base64url, so nothing needs decoding. */
export function sessionTokenFromCookie(req: Request): string | null {
  const m = (req.headers.get("cookie") ?? "").match(new RegExp(`(?:^|;\\s*)${SESSION_COOKIE}=([A-Za-z0-9_-]{1,200})(?:;|$)`));
  return m ? m[1] : null;
}

/**
 * Bearer token (MCP clients, API callers) or the web session cookie.
 * Only the cookie is sent by browsers automatically, so only the cookie path
 * needs the cross-site check; a bearer token cannot be forged by another site.
 */
export async function userFromRequest(req: Request): Promise<User | null> {
  const auth = req.headers.get("authorization");
  if (auth?.toLowerCase().startsWith("bearer ")) return userFromToken(auth.slice(7).trim());
  const token = sessionTokenFromCookie(req);
  if (!token) return null;
  assertSameOrigin(req);
  return userFromToken(token);
}

export async function requireUser(req: Request): Promise<User> {
  const user = await userFromRequest(req);
  if (!user) throw new AppError("UNAUTHENTICATED", "Sign in, or send a valid bearer token.");
  return user;
}
