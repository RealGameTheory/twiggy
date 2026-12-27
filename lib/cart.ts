import { createHash } from "node:crypto";
import { q } from "./db/client";
import { AppError } from "./errors";
import { getCatalogue, restaurantView, type RestaurantView } from "./catalog";
import { checkDish, effectiveAllergens, effectiveVegType, HIGH_VALUE_LIMIT, MAX_QTY_PER_LINE } from "./guardrails";
import { haversineKm, travelMinutes } from "./geo";
import type { Dish, User } from "./types";

export interface CartLine {
  dish_id: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: string;
  spice_level: number;
  allergens: string[];
}

export interface CartView {
  restaurant: RestaurantView | null;
  items: CartLine[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number | null;
  budget: number | null;
  over_budget: boolean;
  high_value: boolean;
  warnings: string[];
  version: number;
}

export async function getDishOrThrow(dishId: string): Promise<Dish> {
  const cat = await getCatalogue();
  const dish = cat.dishes.get(String(dishId).trim().toUpperCase());
  if (!dish) throw new AppError("NOT_FOUND", `No dish with id ${dishId}.`);
  return dish;
}

/** Refuses anything this user must not eat. Called on add, again at preview, again at place. */
export function assertDishAllowed(user: User, dish: Dish) {
  const verdict = checkDish(user, dish);
  if (!verdict.ok) throw new AppError(verdict.code, verdict.reason, { dish_id: dish.id, allergens: verdict.allergens });
}

export async function viewCart(user: User): Promise<CartView> {
  const cat = await getCatalogue();
  const [cartRow] = await q<any>("SELECT restaurant_id, version FROM carts WHERE user_id = $1", [user.id]);
  const rows = await q<any>("SELECT dish_id, quantity FROM cart_items WHERE user_id = $1 ORDER BY added_at, dish_id", [user.id]);
  const items: CartLine[] = [];
  let prep = 0;
  for (const row of rows) {
    const d = cat.dishes.get(row.dish_id);
    if (!d) continue;
    const quantity = Number(row.quantity);
    items.push({
      dish_id: d.id, name: d.name, quantity, unit_price: d.price, line_total: d.price * quantity,
      veg_type: effectiveVegType(d), spice_level: d.spice_level, allergens: effectiveAllergens(d),
    });
    prep = Math.max(prep, d.prep_minutes);
  }
  const r = items.length && cartRow?.restaurant_id ? cat.restaurants.get(cartRow.restaurant_id) : undefined;
  const subtotal = items.reduce((s, i) => s + i.line_total, 0);
  const total = subtotal; // delivery is free on Twiggy; the total is exactly the food.
  const warnings: string[] = [];
  let eta: number | null = null;
  if (r) {
    const km = haversineKm(user.lat, user.lng, r.lat, r.lng);
    eta = prep + travelMinutes(km);
    if (!r.is_open) warnings.push(`${r.name} is closed right now and cannot take this order.`);
    if (r.city !== user.city) warnings.push(`${r.name} is in ${r.city}, not ${user.city}: about ${Math.round(km)} km away.`);
  }
  const overBudget = user.budget != null && total > user.budget;
  if (overBudget) warnings.push(`Total ₹${total} is above this user's budget of ₹${user.budget}.`);
  if (total > HIGH_VALUE_LIMIT) warnings.push(`Total ₹${total} is above ₹${HIGH_VALUE_LIMIT}: a second confirmation will be required.`);
  return {
    restaurant: r ? restaurantView(user, r) : null,
    items,
    item_count: items.reduce((s, i) => s + i.quantity, 0),
    subtotal,
    delivery_fee: 0,
    total,
    eta_minutes: eta,
    budget: user.budget,
    over_budget: overBudget,
    high_value: total > HIGH_VALUE_LIMIT,
    warnings,
    version: Number(cartRow?.version ?? 0),
  };
}

/** Fingerprint of exactly what a confirmation covers. */
export function cartHash(cart: CartView) {
  const canon = JSON.stringify([cart.restaurant?.id, cart.items.map((i) => [i.dish_id, i.quantity, i.unit_price]), cart.total]);
  return createHash("sha256").update(canon).digest("hex").slice(0, 32);
}

async function bump(userId: string, restaurantId: string | null) {
  await q(
    `INSERT INTO carts (user_id, restaurant_id, version, updated_at) VALUES ($1,$2,1,$3)
     ON CONFLICT (user_id) DO UPDATE SET restaurant_id = excluded.restaurant_id, version = carts.version + 1, updated_at = excluded.updated_at`,
    [userId, restaurantId, Date.now()],
  );
}

function checkQuantity(n: unknown): number {
  const qty = Number(n);
  if (!Number.isInteger(qty) || qty < 1) throw new AppError("VALIDATION", "quantity must be a whole number of at least 1.");
  if (qty > MAX_QTY_PER_LINE) throw new AppError("QUANTITY_LIMIT", `At most ${MAX_QTY_PER_LINE} of one dish per order.`);
  return qty;
}

export async function addToCart(user: User, dishId: string, quantity: unknown = 1, opts: { replace_cart?: boolean } = {}) {
  const qty = checkQuantity(quantity);
  const cat = await getCatalogue();
  const dish = await getDishOrThrow(dishId);
  const r = cat.restaurants.get(dish.restaurant_id)!;
  if (!r.is_open) throw new AppError("RESTAURANT_CLOSED", `${r.name} is closed and cannot take orders.`, { restaurant_id: r.id });
  assertDishAllowed(user, dish);

  const cart = await viewCart(user);
  if (cart.items.length && cart.restaurant && cart.restaurant.id !== r.id) {
    if (!opts.replace_cart) {
      throw new AppError(
        "CART_RESTAURANT_MISMATCH",
        `The cart already has items from ${cart.restaurant.name}. One order comes from one restaurant: pass replace_cart=true to start over with ${r.name}.`,
        { cart_restaurant_id: cart.restaurant.id, dish_restaurant_id: r.id },
      );
    }
    await q("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
  }
  const existing = cart.restaurant?.id === r.id ? cart.items.find((i) => i.dish_id === dish.id)?.quantity ?? 0 : 0;
  if (existing + qty > MAX_QTY_PER_LINE) throw new AppError("QUANTITY_LIMIT", `At most ${MAX_QTY_PER_LINE} of one dish per order.`);
  await q(
    `INSERT INTO cart_items (user_id, dish_id, quantity, added_at) VALUES ($1,$2,$3,$4)
     ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = cart_items.quantity + excluded.quantity`,
    [user.id, dish.id, qty, Date.now()],
  );
  await bump(user.id, r.id);
  return viewCart(user);
}

/** Sets an absolute quantity. 0 removes the line. */
export async function updateCartItem(user: User, dishId: string, quantity: unknown) {
  const id = String(dishId).trim().toUpperCase();
  const cart = await viewCart(user);
  if (!cart.items.some((i) => i.dish_id === id)) throw new AppError("NOT_FOUND", `${dishId} is not in the cart.`);
  if (Number(quantity) === 0) {
    await q("DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2", [user.id, id]);
  } else {
    const qty = checkQuantity(quantity);
    await q("UPDATE cart_items SET quantity = $3 WHERE user_id = $1 AND dish_id = $2", [user.id, id, qty]);
  }
  const left = cart.items.length - (Number(quantity) === 0 ? 1 : 0);
  await bump(user.id, left ? cart.restaurant!.id : null);
  return viewCart(user);
}

export async function clearCart(user: User) {
  await q("DELETE FROM cart_items WHERE user_id = $1", [user.id]);
  await bump(user.id, null);
  return viewCart(user);
}
