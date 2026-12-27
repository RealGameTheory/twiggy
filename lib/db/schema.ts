/**
 * Timestamps are epoch milliseconds in BIGINT: both drivers hand them back the
 * same way and the order simulator does plain arithmetic on them.
 */
export const SCHEMA_VERSION = 3;

export const SCHEMA_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS twiggy_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,

  `CREATE TABLE IF NOT EXISTS restaurants (
     id TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     city TEXT NOT NULL,
     cuisine TEXT NOT NULL,
     description TEXT NOT NULL,
     lat DOUBLE PRECISION NOT NULL,
     lng DOUBLE PRECISION NOT NULL,
     rating REAL NOT NULL,
     open_hours TEXT NOT NULL,
     is_open BOOLEAN NOT NULL,
     price_band INTEGER NOT NULL
   )`,

  `CREATE TABLE IF NOT EXISTS dishes (
     id TEXT PRIMARY KEY,
     restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
     name TEXT NOT NULL,
     veg_type TEXT NOT NULL CHECK (veg_type IN ('veg','egg','nonveg')),
     jain_friendly BOOLEAN NOT NULL,
     spice_level INTEGER NOT NULL,
     allergens JSONB NOT NULL,
     price INTEGER NOT NULL,
     prep_minutes INTEGER NOT NULL,
     rating REAL NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS dishes_restaurant_idx ON dishes(restaurant_id)`,

  `CREATE TABLE IF NOT EXISTS users (
     id TEXT PRIMARY KEY,
     email TEXT UNIQUE,
     password_hash TEXT,
     name TEXT NOT NULL,
     diet TEXT NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg')),
     allergens JSONB NOT NULL DEFAULT '[]',
     budget INTEGER,
     city TEXT NOT NULL,
     address_line TEXT NOT NULL,
     lat DOUBLE PRECISION NOT NULL,
     lng DOUBLE PRECISION NOT NULL,
     is_eval BOOLEAN NOT NULL DEFAULT FALSE,
     created_at BIGINT NOT NULL
   )`,

  // Only the SHA-256 of a token is stored; the plaintext is shown once.
  `CREATE TABLE IF NOT EXISTS auth_tokens (
     token_hash TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     kind TEXT NOT NULL CHECK (kind IN ('session','mcp','eval')),
     label TEXT,
     created_at BIGINT NOT NULL,
     expires_at BIGINT
   )`,
  `CREATE INDEX IF NOT EXISTS auth_tokens_user_idx ON auth_tokens(user_id)`,

  // One cart per user, one restaurant per cart. version bumps on every change.
  `CREATE TABLE IF NOT EXISTS carts (
     user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
     restaurant_id TEXT REFERENCES restaurants(id),
     version INTEGER NOT NULL DEFAULT 0,
     updated_at BIGINT NOT NULL
   )`,
  `CREATE TABLE IF NOT EXISTS cart_items (
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     dish_id TEXT NOT NULL REFERENCES dishes(id),
     quantity INTEGER NOT NULL CHECK (quantity > 0),
     added_at BIGINT NOT NULL,
     PRIMARY KEY (user_id, dish_id)
   )`,

  // A confirmation is the server's memory of "this exact cart was shown to this user".
  `CREATE TABLE IF NOT EXISTS confirmations (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     stage TEXT NOT NULL CHECK (stage IN ('preview','reconfirm')),
     cart_version INTEGER NOT NULL,
     cart_hash TEXT NOT NULL,
     total INTEGER NOT NULL,
     created_at BIGINT NOT NULL,
     expires_at BIGINT NOT NULL,
     used_at BIGINT
   )`,

  `CREATE TABLE IF NOT EXISTS orders (
     id TEXT PRIMARY KEY,
     user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
     confirmation_id TEXT NOT NULL UNIQUE,
     items JSONB NOT NULL,
     total INTEGER NOT NULL,
     eta_minutes INTEGER NOT NULL,
     address JSONB NOT NULL,
     placed_at BIGINT NOT NULL,
     accepted_at BIGINT NOT NULL,
     preparing_at BIGINT NOT NULL,
     out_at BIGINT NOT NULL,
     delivered_at BIGINT NOT NULL,
     cancelled_at BIGINT
   )`,
  `CREATE INDEX IF NOT EXISTS orders_user_idx ON orders(user_id, placed_at DESC)`,

  `CREATE TABLE IF NOT EXISTS conversations (
     user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
     state JSONB NOT NULL,
     updated_at BIGINT NOT NULL
   )`,

  // Rate-limit counters. `key` is a SHA-256 of bucket + subject, never a raw IP or email.
  `CREATE TABLE IF NOT EXISTS rate_limits (
     key TEXT PRIMARY KEY,
     window_start BIGINT NOT NULL,
     count INTEGER NOT NULL
   )`,

  // Group orders: the id is an unguessable share code. Friends add lines without an account;
  // nothing reaches the host's cart until the host pulls it in.
  `CREATE TABLE IF NOT EXISTS group_orders (
     id TEXT PRIMARY KEY,
     host_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
     restaurant_id TEXT NOT NULL REFERENCES restaurants(id),
     status TEXT NOT NULL DEFAULT 'open',
     created_at BIGINT NOT NULL,
     expires_at BIGINT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS group_orders_host_idx ON group_orders(host_user_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS group_items (
     group_id TEXT NOT NULL REFERENCES group_orders(id) ON DELETE CASCADE,
     guest_name TEXT NOT NULL,
     dish_id TEXT NOT NULL REFERENCES dishes(id),
     quantity INTEGER NOT NULL CHECK (quantity > 0),
     added_at BIGINT NOT NULL,
     PRIMARY KEY (group_id, guest_name, dish_id)
   )`,
];
