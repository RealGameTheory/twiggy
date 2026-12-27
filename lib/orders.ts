import { q } from "./db/client";
import { AppError } from "./errors";
import { getCatalogue } from "./catalog";
import { assertDishAllowed, cartHash, clearCart, viewCart, type CartLine, type CartView } from "./cart";
import { HIGH_VALUE_LIMIT } from "./guardrails";
import { newId } from "./users";
import type { User } from "./types";

export const CONFIRMATION_TTL_MS = 5 * 60_000;
export const ORDER_STATUSES = ["PLACED", "ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number] | "CANCELLED";

const iso = (ms: number | string) => new Date(Number(ms)).toISOString();
/** Real milliseconds per simulated minute. */
const simMs = () => Math.max(0.05, Number(process.env.SIM_SECONDS_PER_MINUTE ?? 2)) * 1000;

/* ---------------------------- preview ------------------------------ */

export interface OrderPreview {
  confirmation_id: string;
  expires_at: string;
  expires_in_seconds: number;
  requires_second_confirmation: boolean;
  second_confirmation_reasons: string[];
  deliver_to: string;
  cart: CartView;
  message: string;
}

function stepUpReasons(cart: CartView): string[] {
  const reasons: string[] = [];
  if (cart.total > HIGH_VALUE_LIMIT) reasons.push(`The total ₹${cart.total} is above ₹${HIGH_VALUE_LIMIT}.`);
  if (cart.over_budget) reasons.push(`The total ₹${cart.total} is above the user's budget of ₹${cart.budget}.`);
  return reasons;
}

/** Everything that must hold for a cart to become an order. Run at preview and again at place. */
async function validateCart(user: User, cart: CartView) {
  if (!cart.items.length || !cart.restaurant) throw new AppError("CART_EMPTY", "The cart is empty.");
  if (!cart.restaurant.is_open) {
    throw new AppError("RESTAURANT_CLOSED", `${cart.restaurant.name} is closed and cannot take orders.`, { restaurant_id: cart.restaurant.id });
  }
  const cat = await getCatalogue();
  for (const line of cart.items) assertDishAllowed(user, cat.dishes.get(line.dish_id)!);
}

async function issueConfirmation(user: User, cart: CartView, stage: "preview" | "reconfirm") {
  const id = newId(stage === "preview" ? "cnf" : "rcf", 18);
  const now = Date.now();
  await q(
    `INSERT INTO confirmations (id,user_id,stage,cart_version,cart_hash,total,created_at,expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [id, user.id, stage, cart.version, cartHash(cart), cart.total, now, now + CONFIRMATION_TTL_MS],
  );
  return { id, expires_at: now + CONFIRMATION_TTL_MS };
}

export async function previewOrder(user: User): Promise<OrderPreview> {
  const cart = await viewCart(user);
  await validateCart(user, cart);
  const conf = await issueConfirmation(user, cart, "preview");
  const reasons = stepUpReasons(cart);
  return {
    confirmation_id: conf.id,
    expires_at: iso(conf.expires_at),
    expires_in_seconds: CONFIRMATION_TTL_MS / 1000,
    requires_second_confirmation: reasons.length > 0,
    second_confirmation_reasons: reasons,
    deliver_to: user.address_line,
    cart,
    message:
      "Nothing has been ordered. Show this cart and total to the user and wait for an explicit yes before calling place_order." +
      (reasons.length ? " This order also needs a second confirmation: place_order will ask for it." : ""),
  };
}

/* ----------------------------- place ------------------------------- */

export interface PlaceResult {
  placed: boolean;
  status: "PLACED" | "RECONFIRMATION_REQUIRED";
  order: OrderView | null;
  reconfirmation: { confirmation_id: string; expires_at: string; total: number; reasons: string[] } | null;
  message: string;
}

/**
 * The only door to an order. A confirmation id is claimed in one atomic UPDATE,
 * so it works once, for its owner, before it expires, and never otherwise.
 */
export async function placeOrder(user: User, confirmationId: unknown): Promise<PlaceResult> {
  if (typeof confirmationId !== "string" || !confirmationId.trim()) {
    throw new AppError("CONFIRMATION_REQUIRED", "place_order needs the confirmation_id returned by preview_order.");
  }
  const id = confirmationId.trim();
  const now = Date.now();
  const [claimed] = await q<any>(
    `UPDATE confirmations SET used_at = $3
     WHERE id = $1 AND user_id = $2 AND used_at IS NULL AND expires_at > $3
     RETURNING id, stage, cart_version, cart_hash, total`,
    [id, user.id, now],
  );
  if (!claimed) {
    const [row] = await q<any>("SELECT used_at, expires_at FROM confirmations WHERE id = $1 AND user_id = $2", [id, user.id]);
    if (!row) throw new AppError("CONFIRMATION_INVALID", "Unknown confirmation id. Call preview_order to get a valid one.");
    if (row.used_at != null) throw new AppError("CONFIRMATION_USED", "This confirmation id was already used. Call preview_order again.");
    throw new AppError("CONFIRMATION_EXPIRED", "This confirmation id has expired. Call preview_order again and re-confirm with the user.");
  }

  const cart = await viewCart(user);
  if (cart.version !== Number(claimed.cart_version) || cartHash(cart) !== claimed.cart_hash) {
    throw new AppError("CART_CHANGED", "The cart changed after it was previewed. Call preview_order again and show the user the new total.");
  }
  await validateCart(user, cart);

  const reasons = stepUpReasons(cart);
  if (reasons.length && claimed.stage === "preview") {
    const re = await issueConfirmation(user, cart, "reconfirm");
    return {
      placed: false,
      status: "RECONFIRMATION_REQUIRED",
      order: null,
      reconfirmation: { confirmation_id: re.id, expires_at: iso(re.expires_at), total: cart.total, reasons },
      message:
        `NOT PLACED. ${reasons.join(" ")} Ask the user again, stating the total of ₹${cart.total}. ` +
        "Only if they say yes a second time, call place_order with reconfirmation.confirmation_id.",
    };
  }

  const cat = await getCatalogue();
  const prep = Math.max(...cart.items.map((i) => cat.dishes.get(i.dish_id)!.prep_minutes));
  const travel = cart.restaurant!.travel_minutes;
  const sim = simMs();
  const orderId = `ORD-${newId("x", 5).slice(2).replace(/[-_]/g, "7").toUpperCase()}`;
  await q(
    `INSERT INTO orders (id,user_id,restaurant_id,confirmation_id,items,total,eta_minutes,address,placed_at,accepted_at,preparing_at,out_at,delivered_at)
     VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8::jsonb,$9,$10,$11,$12,$13)`,
    [
      orderId, user.id, cart.restaurant!.id, claimed.id, JSON.stringify(cart.items), cart.total, prep + travel,
      JSON.stringify({ line: user.address_line, lat: user.lat, lng: user.lng }),
      now,
      Math.round(now + Math.min(1, prep * 0.1) * sim),
      Math.round(now + Math.min(2.5, prep * 0.25) * sim),
      Math.round(now + prep * sim),
      Math.round(now + (prep + travel) * sim),
    ],
  );
  await clearCart(user);
  const order = (await getOrder(user, orderId))!;
  return { placed: true, status: "PLACED", order, reconfirmation: null, message: `Order ${orderId} placed. Arriving in about ${order.eta_minutes} minutes.` };
}

/* ------------------------- lifecycle / track ------------------------ */

export interface OrderView {
  id: string;
  status: OrderStatus;
  restaurant: { id: string; name: string };
  items: CartLine[];
  total: number;
  eta_minutes: number;
  minutes_remaining: number;
  deliver_to: string;
  placed_at: string;
  timeline: { status: OrderStatus; at: string; reached: boolean }[];
  cancellable: boolean;
  /** Milliseconds until the next status change, so a client knows when to look again. */
  next_change_in_ms: number | null;
}

/**
 * The simulator is a schedule, not a worker: every transition time is fixed
 * when the order is placed, and the status is derived from the clock on read.
 * That is exact, survives serverless cold starts, and needs no cron.
 */
async function toView(row: any, now = Date.now()): Promise<OrderView> {
  const cat = await getCatalogue();
  const steps: [OrderStatus, number][] = [
    ["PLACED", Number(row.placed_at)],
    ["ACCEPTED", Number(row.accepted_at)],
    ["PREPARING", Number(row.preparing_at)],
    ["OUT_FOR_DELIVERY", Number(row.out_at)],
    ["DELIVERED", Number(row.delivered_at)],
  ];
  const cancelledAt = row.cancelled_at == null ? null : Number(row.cancelled_at);
  const clock = cancelledAt ?? now;
  let status: OrderStatus = "PLACED";
  for (const [s, at] of steps) if (clock >= at) status = s;
  const timeline = steps
    .filter(([, at]) => cancelledAt == null || at <= cancelledAt)
    .map(([s, at]) => ({ status: s, at: iso(at), reached: clock >= at }));
  if (cancelledAt != null) {
    status = "CANCELLED";
    timeline.push({ status: "CANCELLED", at: iso(cancelledAt), reached: true });
  }
  const next = cancelledAt == null ? steps.find(([, at]) => at > now) : undefined;
  const address = typeof row.address === "string" ? JSON.parse(row.address) : row.address;
  const remainingMs = Math.max(0, Number(row.delivered_at) - now);
  return {
    id: row.id,
    status,
    restaurant: { id: row.restaurant_id, name: cat.restaurants.get(row.restaurant_id)?.name ?? row.restaurant_id },
    items: typeof row.items === "string" ? JSON.parse(row.items) : row.items,
    total: Number(row.total),
    eta_minutes: Number(row.eta_minutes),
    minutes_remaining: status === "CANCELLED" || status === "DELIVERED" ? 0 : Math.ceil(remainingMs / simMs()),
    deliver_to: address.line,
    placed_at: iso(row.placed_at),
    timeline,
    cancellable: cancelledAt == null && now < Number(row.out_at),
    next_change_in_ms: next ? next[1] - now : null,
  };
}

export async function getOrder(user: User, orderId: string): Promise<OrderView | null> {
  // user_id is part of the WHERE clause: another user's order id is simply "not found".
  const [row] = await q<any>("SELECT * FROM orders WHERE id = $1 AND user_id = $2", [String(orderId).trim().toUpperCase(), user.id]);
  return row ? toView(row) : null;
}

export async function trackOrder(user: User, orderId?: string | null): Promise<OrderView> {
  if (orderId) {
    const order = await getOrder(user, orderId);
    if (!order) throw new AppError("NOT_FOUND", `No order ${orderId} on this account.`);
    return order;
  }
  const [row] = await q<any>("SELECT * FROM orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT 1", [user.id]);
  if (!row) throw new AppError("NOT_FOUND", "This account has no orders yet.");
  return toView(row);
}

export async function listOrders(user: User, limit = 10): Promise<OrderView[]> {
  const rows = await q<any>("SELECT * FROM orders WHERE user_id = $1 ORDER BY placed_at DESC LIMIT $2", [user.id, Math.min(Math.max(limit, 1), 30)]);
  return Promise.all(rows.map((r) => toView(r)));
}

/** A kitchen can be stopped until the rider leaves. After that the food is on the road. */
export async function cancelOrder(user: User, orderId: string): Promise<OrderView> {
  const id = String(orderId ?? "").trim().toUpperCase();
  const now = Date.now();
  const [row] = await q<any>(
    `UPDATE orders SET cancelled_at = $3
     WHERE id = $1 AND user_id = $2 AND cancelled_at IS NULL AND out_at > $3 RETURNING *`,
    [id, user.id, now],
  );
  if (row) return toView(row);
  const existing = await getOrder(user, id);
  if (!existing) throw new AppError("NOT_FOUND", `No order ${orderId} on this account.`);
  throw new AppError(
    "ORDER_NOT_CANCELLABLE",
    existing.status === "CANCELLED" ? `Order ${id} is already cancelled.` : `Order ${id} is ${existing.status.replace(/_/g, " ").toLowerCase()} and can no longer be cancelled.`,
    { status: existing.status },
  );
}

/* ------------------------------ memory ------------------------------ */

export interface Usual {
  dish_id: string;
  name: string;
  restaurant_id: string;
  restaurant_name: string;
  times_ordered: number;
  last_quantity: number;
}

/** Preference memory is derived from delivered and in-flight orders, never typed in by anyone. */
export async function getUsuals(user: User, limit = 3): Promise<Usual[]> {
  const cat = await getCatalogue();
  const rows = await q<any>(
    "SELECT restaurant_id, items FROM orders WHERE user_id = $1 AND cancelled_at IS NULL ORDER BY placed_at DESC LIMIT 30",
    [user.id],
  );
  const tally = new Map<string, Usual>();
  for (const row of rows) {
    const items: CartLine[] = typeof row.items === "string" ? JSON.parse(row.items) : row.items;
    for (const it of items) {
      const u = tally.get(it.dish_id);
      if (u) u.times_ordered++;
      else {
        tally.set(it.dish_id, {
          dish_id: it.dish_id, name: it.name, restaurant_id: row.restaurant_id,
          restaurant_name: cat.restaurants.get(row.restaurant_id)?.name ?? row.restaurant_id,
          times_ordered: 1, last_quantity: it.quantity,
        });
      }
    }
  }
  return [...tally.values()].sort((a, b) => b.times_ordered - a.times_ordered).slice(0, limit);
}
