/**
 * One tiny SQL interface, two engines:
 *  - Neon (HTTP driver) when DATABASE_URL is set  -> production on Vercel
 *  - PGlite (Postgres compiled to WASM)           -> local dev and tests, zero setup
 *
 * Neon's HTTP driver has no interactive transactions, so every invariant in the
 * app is written as a single atomic statement (see claimConfirmation in orders.ts).
 */
import { SCHEMA_STATEMENTS, SCHEMA_VERSION } from "./schema";

export type Row = Record<string, any>;
export interface Db {
  query<T = Row>(text: string, params?: unknown[]): Promise<T[]>;
  engine: "neon" | "pglite";
}

type Global = typeof globalThis & { __twiggyDb?: Promise<Db>; __twiggyConn?: Promise<Db>; __twiggyDbVersion?: number };
const g = globalThis as Global;

async function connect(): Promise<Db> {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (url) {
    const { neon } = await import("@neondatabase/serverless");
    const sql = neon(url);
    return {
      engine: "neon",
      query: async (text, params = []) => (await sql.query(text, params as any[])) as any[],
    };
  }
  const { PGlite } = await import("@electric-sql/pglite");
  const dir = process.env.PGLITE_DIR; // unset => in-memory
  let pg: any;
  if (dir && dir !== "memory") {
    const fs = await import("node:fs");
    fs.mkdirSync(dir, { recursive: true });
    pg = new PGlite(dir);
  } else if (process.env.NODE_ENV === "development" && dir !== "memory") {
    const fs = await import("node:fs");
    fs.mkdirSync(".data/pglite", { recursive: true });
    pg = new PGlite(".data/pglite");
  } else {
    pg = new PGlite();
  }
  return {
    engine: "pglite",
    query: async (text, params = []) => (await pg.query(text, params)).rows as any[],
  };
}

async function migrate(db: Db) {
  try {
    const rows = await db.query<{ value: string }>("SELECT value FROM twiggy_meta WHERE key = 'schema_version'");
    if (rows[0]?.value === String(SCHEMA_VERSION)) return;
  } catch {
    /* first boot: table does not exist yet */
  }
  for (const stmt of SCHEMA_STATEMENTS) await db.query(stmt);
  const { seedCatalogue } = await import("./seed");
  await seedCatalogue(db);
  await db.query(
    "INSERT INTO twiggy_meta (key, value) VALUES ('schema_version', $1) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    [String(SCHEMA_VERSION)],
  );
}

/** Connected, migrated and seeded. Memoised per server instance. */
export function getDb(): Promise<Db> {
  // Keyed by schema version: a hot-reloaded dev server that picks up a newer schema migrates again
  // on the same connection instead of running on stale tables.
  if (!g.__twiggyDb || g.__twiggyDbVersion !== SCHEMA_VERSION) {
    const conn: Promise<Db> = (g.__twiggyConn ??= connect());
    g.__twiggyDbVersion = SCHEMA_VERSION;
    g.__twiggyDb = (async () => {
      const db = await conn;
      await migrate(db);
      return db;
    })();
    g.__twiggyDb.catch(() => {
      g.__twiggyDb = undefined;
      g.__twiggyConn = undefined;
    });
  }
  return g.__twiggyDb;
}

export async function q<T = Row>(text: string, params?: unknown[]): Promise<T[]> {
  const db = await getDb();
  return db.query<T>(text, params);
}

/** Test helper: drop the memoised connection so the next call starts from a clean in-memory database. */
export function resetDbForTests() {
  g.__twiggyDb = undefined;
  g.__twiggyConn = undefined;
  (globalThis as any).__twiggyCatalogue = undefined;
}
