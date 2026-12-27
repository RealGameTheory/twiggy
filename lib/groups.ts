import { randomBytes } from "node:crypto";
import { addToCart, clearCart, getDishOrThrow, viewCart } from "./cart";
import { dishView, getCatalogue, restaurantView } from "./catalog";
import { q } from "./db/client";
import { AppError } from "./errors";
import { checkDish, normalizeAllergens, normalizeDiet } from "./guardrails";
import type { User } from "./types";
import { userById } from "./users";

/**
 * Group orders. The host opens a tab for one restaurant and shares a link.
 * Friends add lines from that link without an account; each friend's own diet
 * and allergies (declared on the page) are checked in code for their lines.
 * Nothing is ordered here: the host pulls the tab into their cart, and from
 * there the normal preview -> yes -> place_order flow applies, including the
 * second confirmation above ₹2,000.
 */
const GROUP_TTL_MS = 3 * 3600_000;
const MAX_LINES = 60;
const MAX_QTY = 20;

interface GroupRow { id: string; host_user_id: string; restaurant_id: string; status: string; created_at: string; expires_at: string }

async function loadGroup(code: string): Promise<GroupRow> {
  if (typeof code !== "string" || !/^[A-Za-z0-9_-]{10,40}$/.test(code)) throw new AppError("NOT_FOUND", "This group order link is not valid.");
  const [g] = await q<GroupRow>("SELECT * FROM group_orders WHERE id = $1", [code]);
  if (!g) throw new AppError("NOT_FOUND", "This group order link is not valid.");
  return g;
}
const isOpen = (g: GroupRow) => g.status === "open" && Number(g.expires_at) > Date.now();

async function groupItems(groupId: string) {
  const cat = await getCatalogue();
  const rows = await q<{ guest_name: string; dish_id: string; quantity: number }>(
    "SELECT guest_name, dish_id, quantity FROM group_items WHERE group_id = $1 ORDER BY added_at",
    [groupId],
  );
  return rows.map((r) => {
    const d = cat.dishes.get(r.dish_id)!;
    return { guest: r.guest_name, dish_id: r.dish_id, name: d.name, veg_type: d.veg_type, quantity: Number(r.quantity), unit_price: d.price, line_total: d.price * Number(r.quantity) };
  });
}

async function describe(g: GroupRow, host: User) {
  const cat = await getCatalogue();
  const items = await groupItems(g.id);
  return {
    code: g.id,
    status: isOpen(g) ? "open" : g.status === "open" ? "expired" : g.status,
    host_name: host.name.split(" ")[0],
    restaurant: restaurantView(host, cat.restaurants.get(g.restaurant_id)!),
    expires_at: Number(g.expires_at),
    items,
    total: items.reduce((s, i) => s + i.line_total, 0),
    people: [...new Set(items.map((i) => i.guest))],
  };
}

export async function createGroup(host: User, restaurantId?: unknown) {
  const cat = await getCatalogue();
  const id = typeof restaurantId === "string" && restaurantId.trim() ? restaurantId.trim().toUpperCase() : (await viewCart(host)).restaurant?.id;
  if (!id) throw new AppError("VALIDATION", "Pick a restaurant first: add one dish to your cart, then start the group order.");
  const r = cat.restaurants.get(id);
  if (!r) throw new AppError("NOT_FOUND", `No restaurant with id ${id}.`);
  if (!r.is_open) throw new AppError("RESTAURANT_CLOSED", `${r.name} is closed and cannot take orders.`);
  const now = Date.now();
  await q("UPDATE group_orders SET status = 'closed' WHERE host_user_id = $1 AND status = 'open'", [host.id]);
  const code = randomBytes(12).toString("base64url");
  const [g] = await q<GroupRow>(
    "INSERT INTO group_orders (id, host_user_id, restaurant_id, status, created_at, expires_at) VALUES ($1,$2,$3,'open',$4,$5) RETURNING *",
    [code, host.id, r.id, now, now + GROUP_TTL_MS],
  );
  return describe(g, host);
}

/** The host's current open tab, if any. */
export async function hostGroup(host: User) {
  const [g] = await q<GroupRow>("SELECT * FROM group_orders WHERE host_user_id = $1 AND status = 'open' AND expires_at > $2 ORDER BY created_at DESC LIMIT 1", [host.id, Date.now()]);
  return g ? describe(g, host) : null;
}

function guestProfile(input: { diet?: unknown; allergens?: unknown }) {
  return { diet: normalizeDiet(input.diet ?? "nonveg") ?? "nonveg", allergens: normalizeAllergens(Array.isArray(input.allergens) ? input.allergens.slice(0, 10) : []) };
}

/** What a friend sees: the tab so far and the menu, marked against the diet and allergies they declared. */
export async function guestView(code: string, input: { diet?: unknown; allergens?: unknown } = {}) {
  const g = await loadGroup(code);
  const host = await userById(g.host_user_id);
  if (!host) throw new AppError("NOT_FOUND", "This group order link is not valid.");
  const cat = await getCatalogue();
  const r = cat.restaurants.get(g.restaurant_id)!;
  const profile = guestProfile(input);
  const dishes = (cat.byRestaurant.get(r.id) ?? []).map((d) => dishView({ ...host, ...profile }, d, r));
  return { group: await describe(g, host), dishes };
}

export async function addGroupItem(code: string, input: { name?: unknown; dish_id?: unknown; quantity?: unknown; diet?: unknown; allergens?: unknown }) {
  const g = await loadGroup(code);
  if (!isOpen(g)) throw new AppError("GROUP_CLOSED", "This group order is closed. Ask the host for a new link.");
  const name = String(typeof input.name === "string" ? input.name : "").replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 24);
  if (name.length < 1) throw new AppError("VALIDATION", "Add your name so the host knows whose dish this is.");
  const qty = Number(input.quantity ?? 1);
  if (!Number.isInteger(qty) || qty < 0 || qty > MAX_QTY) throw new AppError("QUANTITY_LIMIT", `Quantity must be between 0 and ${MAX_QTY}.`);
  const dish = await getDishOrThrow(String(input.dish_id ?? ""));
  if (dish.restaurant_id !== g.restaurant_id) throw new AppError("CART_RESTAURANT_MISMATCH", "That dish is from a different restaurant than this group order.");

  if (qty === 0) {
    await q("DELETE FROM group_items WHERE group_id = $1 AND guest_name = $2 AND dish_id = $3", [g.id, name, dish.id]);
  } else {
    // Same guardrail as a personal cart, applied to the friend's own declared profile.
    const verdict = checkDish(guestProfile(input), dish);
    if (!verdict.ok) throw new AppError(verdict.code, verdict.reason);
    const [{ n }] = await q<{ n: number }>("SELECT count(*)::int AS n FROM group_items WHERE group_id = $1", [g.id]);
    if (Number(n) >= MAX_LINES) throw new AppError("QUANTITY_LIMIT", "This group order is full.");
    await q(
      `INSERT INTO group_items (group_id, guest_name, dish_id, quantity, added_at) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (group_id, guest_name, dish_id) DO UPDATE SET quantity = excluded.quantity`,
      [g.id, name, dish.id, qty, Date.now()],
    );
  }
  return guestView(code, input);
}

/**
 * Host only. Replaces the host's cart with the tab. Every line still goes
 * through addToCart, so the host's own diet and allergy rules hold for the
 * order they are about to confirm; lines that break them are reported, not added.
 */
export async function mergeGroup(host: User, code: string) {
  const g = await loadGroup(code);
  if (g.host_user_id !== host.id) throw new AppError("NOT_FOUND", "This group order link is not valid.");
  if (!isOpen(g)) throw new AppError("GROUP_CLOSED", "This group order is already closed.");
  const items = await groupItems(g.id);
  if (!items.length) throw new AppError("CART_EMPTY", "Nobody has added anything yet.");
  const byDish = new Map<string, { quantity: number; guests: string[]; name: string }>();
  for (const i of items) {
    const e = byDish.get(i.dish_id) ?? { quantity: 0, guests: [], name: i.name };
    e.quantity += i.quantity;
    e.guests.push(i.guest);
    byDish.set(i.dish_id, e);
  }
  await clearCart(host);
  const skipped: { name: string; guests: string[]; reason: string }[] = [];
  for (const [dishId, e] of byDish) {
    try {
      await addToCart(host, dishId, e.quantity, { replace_cart: true });
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      skipped.push({ name: e.name, guests: e.guests, reason: err.message });
    }
  }
  await q("UPDATE group_orders SET status = 'merged' WHERE id = $1", [g.id]);
  return { cart: await viewCart(host), skipped, people: [...new Set(items.map((i) => i.guest))] };
}

export async function closeGroup(host: User, code: string) {
  const g = await loadGroup(code);
  if (g.host_user_id !== host.id) throw new AppError("NOT_FOUND", "This group order link is not valid.");
  await q("UPDATE group_orders SET status = 'closed' WHERE id = $1 AND status = 'open'", [g.id]);
  return { ok: true };
}
