/**
 * Genie's built-in planner: a deterministic policy over the same MCP tools.
 * It runs when no language model is configured, when the model errors out,
 * and for the moves that should never depend on a model (placing on "yes").
 */
import { prettyAllergen } from "../guardrails";
import { interpret, timeOfDayIdeas, type Parsed } from "./interpret";
import type { Turn } from "./turn";

const rs = (n: number) => `₹${Number(n).toLocaleString("en-IN")}`;
const base = (name: string) => name.replace(/\s*\((Combo|Large|Regular|Special)\)\s*$/i, "");
const DIET_WORD: Record<string, string> = { veg: "vegetarian", jain: "Jain", eggetarian: "eggetarian", nonveg: "" };

function profileLine(turn: Turn, extra: string[] = []) {
  const bits: string[] = [];
  if (DIET_WORD[turn.user.diet]) bits.push(DIET_WORD[turn.user.diet]);
  const avoid = [...new Set([...turn.user.allergens, ...extra])];
  if (avoid.length) bits.push(`no ${avoid.map(prettyAllergen).join(", no ")}`);
  return bits.length ? `Checked against your profile: ${bits.join(", ")}.` : "";
}

function stepUpText(turn: Turn, total: number) {
  const why: string[] = [];
  if (total > 2000) why.push("above ₹2,000");
  if (turn.user.budget != null && total > turn.user.budget) why.push(`above your ${rs(turn.user.budget)} budget`);
  return why.join(" and ");
}

function filtersFrom(p: Parsed, qty: number) {
  const f: Record<string, unknown> = { limit: 12 };
  if (p.dishWords.length) f.query = p.dishWords.join(" ");
  if (p.cuisine) f.cuisine = p.cuisine;
  else if (p.dessert && !p.dishWords.length) f.cuisine = "Desserts";
  if (p.spice === "hot") f.min_spice = 4;
  if (p.spice === "mild" || p.light) f.max_spice = 2;
  if (p.maxTotal != null) f.max_price = Math.floor(p.maxTotal / qty);
  if (p.maxEta != null) f.max_eta_minutes = p.maxEta;
  if (p.extraAllergens.length) f.exclude_allergens = p.extraAllergens;
  if (p.diet === "veg") f.veg_only = true;
  if (p.diet === "jain") f.jain_only = true;
  if (p.cheaper) f.sort_by = "price";
  return f;
}

/** A meal request should not be answered with a dessert unless one was asked for. */
function mains(p: Parsed, dishes: any[]) {
  if (p.dessert || p.dishWords.length || p.cuisine) return dishes;
  const m = dishes.filter((d) => d.cuisine !== "Desserts");
  const pool = m.length ? m : dishes;
  if (p.light) return [...pool].sort((a, b) => Number(b.cuisine === "Healthy") - Number(a.cuisine === "Healthy"));
  if (p.meal === "breakfast") return [...pool].sort((a, b) => Number(b.cuisine === "South Indian") - Number(a.cuisine === "South Indian"));
  return pool;
}

function describeAsk(p: Parsed) {
  const bits: string[] = [];
  if (p.spice === "hot") bits.push("spicy");
  if (p.spice === "mild") bits.push("mild");
  if (p.light) bits.push("light");
  if (p.diet && DIET_WORD[p.diet]) bits.push(DIET_WORD[p.diet]);
  if (p.dishWords.length) bits.push(p.dishWords.join(" "));
  else if (p.dessert) bits.push("dessert");
  else if (p.cuisine) bits.push(p.cuisine);
  else if (p.meal) bits.push(p.meal);
  return bits.join(" ") || "that";
}

/* ----------------------------- building blocks ----------------------------- */

async function showPreview(turn: Turn, lead: string) {
  const pv = await turn.call("preview_order");
  if (!pv.ok) {
    turn.say(`${lead ? lead + " " : ""}I couldn't prepare the order: ${pv.error!.message}`);
    return;
  }
  const d = pv.data;
  const lines = d.cart.items.map((i: any) => `${i.quantity} × ${i.name} (${rs(i.line_total)})`).join(", ");
  let out = `${lead ? lead + "\n\n" : ""}From **${d.cart.restaurant.name}**: ${lines}. Total **${rs(d.cart.total)}**, about ${d.cart.eta_minutes} min to ${d.deliver_to}.`;
  const safety = profileLine(turn, turn.parsed.extraAllergens);
  if (safety) out += `\n${safety}`;
  if (d.requires_second_confirmation) out += `\nHeads-up: ${rs(d.cart.total)} is ${stepUpText(turn, d.cart.total)}, so I'll double-check with you once more before it goes through.`;
  const limit = turn.state.limits.maxTotal;
  if (limit != null && d.cart.total > limit) out += `\nNote: that is above the ${rs(limit)} limit you mentioned.`;
  out += `\n\nShall I place it? Say **yes** to order, or tell me what to change.`;
  turn.say(out);
}

async function cartAndPreview(turn: Turn, dish: any, qty: number, lead: string, opts: { replace?: boolean } = { replace: true }) {
  const add = await turn.call("add_to_cart", { dish_id: dish.id, quantity: qty, replace_cart: opts.replace !== false });
  if (!add.ok) {
    turn.say(`I couldn't add ${dish.name}: ${add.error!.message}`);
    return;
  }
  turn.state.offer = null;
  turn.state.lastDishId = dish.id;
  await showPreview(turn, lead);
}

function offer(turn: Turn, dish: any, qty: number, lead: string, label = "Closest I can do:") {
  turn.state.offer = { dish_id: dish.id, name: dish.name, restaurant_name: dish.restaurant_name, quantity: qty, unit_price: dish.price };
  turn.state.pending = null;
  const total = dish.price * qty;
  let out = `${lead}\n\n${label} **${qty > 1 ? qty + " × " : ""}${dish.name}** from ${dish.restaurant_name} (${rs(total)}${qty > 1 ? ` total, ${rs(dish.price)} each` : ""}, about ${dish.eta_minutes} min, ★${dish.rating}).`;
  if (stepUpText(turn, total)) out += ` That is ${stepUpText(turn, total)}, so I'll ask you to confirm twice.`;
  out += ` Want me to put that in your cart instead?`;
  turn.say(out);
}

function clarify(turn: Turn, question: string) {
  turn.state.awaiting = "clarify";
  turn.state.clarifyCount++;
  turn.say(question);
}

function whyBlocked(turn: Turn, d: any, extra: string[]) {
  const avoid = [...new Set([...turn.user.allergens, ...extra])];
  const hit = d.allergens.filter((a: string) => avoid.includes(a));
  if (hit.length) {
    const fromProfile = hit.some((a: string) => turn.user.allergens.includes(a));
    return `${base(d.name)} contains ${hit.map(prettyAllergen).join(" and ")}, ${fromProfile ? "which is on your allergy list" : "which you asked me to avoid"}, so I won't add it.`;
  }
  return `${base(d.name)} isn't ${DIET_WORD[turn.user.diet] || "on your diet"}, so I won't add it.`;
}

/* --------------------------------- flows --------------------------------- */

async function confirm(turn: Turn) {
  const s = turn.state;
  const res = await turn.call("place_order", { confirmation_id: s.pending!.confirmation_id });
  if (res.ok && res.data.placed) {
    const o = res.data.order;
    s.limits = { maxTotal: null, avoid: [] };
    turn.say(`Placed. Order **${o.id}** from ${o.restaurant.name}: ${rs(o.total)}, arriving in about ${o.eta_minutes} min at ${o.deliver_to}. I'll keep tracking it right here.`);
    return;
  }
  if (res.ok) {
    const r = res.data.reconfirmation;
    turn.say(`One more check before I place this: ${rs(r.total)} is ${stepUpText(turn, r.total) || "a large order"}. Are you sure you want to go ahead with **${rs(r.total)}**? Say **yes** to confirm, or **no** and nothing is ordered.`);
    return;
  }
  const code = res.error!.code;
  if (["CONFIRMATION_EXPIRED", "CART_CHANGED", "CONFIRMATION_USED", "CONFIRMATION_INVALID"].includes(code)) {
    s.pending = null;
    await showPreview(turn, code === "CART_CHANGED" ? "Your cart changed since I showed it, so here is the current one." : "That preview timed out, so here is a fresh one.");
    return;
  }
  s.pending = null;
  turn.say(`I couldn't place the order: ${res.error!.message}`);
}

async function acceptOffer(turn: Turn) {
  const o = turn.state.offer!;
  await cartAndPreview(turn, { id: o.dish_id, name: o.name }, o.quantity, "Done, it's in your cart.");
}

async function fromRestaurant(turn: Turn, p: Parsed, qty: number) {
  const found = await turn.call("search_restaurants", { restaurant_name: p.restaurantRef, include_closed: true });
  const r = found.ok ? found.data.restaurants[0] : null;
  if (!r) return clarify(turn, `I couldn't find a restaurant called "${p.restaurantRef}" on Twiggy. Which restaurant, or which dish, did you mean?`);
  if (!r.is_open) return clarify(turn, `${r.name} is closed right now, so it can't take orders. Would you like something similar (${r.cuisine}) from a place that's open?`);
  const f = { ...filtersFrom(p, qty), restaurant_id: r.id, sort_by: "rating" };
  delete (f as any).cuisine;
  const res = await turn.call("search_dishes", f);
  const dish = res.ok ? res.data.dishes[0] : null;
  if (!dish) {
    return clarify(turn, `${r.name} has nothing I can safely order for you${p.hasSignal && (p.maxTotal || p.spice) ? " within those limits" : ""}. ${profileLine(turn, p.extraAllergens)} Shall I look at other restaurants nearby?`);
  }
  const exact = found.data.match === "exact";
  if (!exact) {
    return offer(turn, dish, qty, `I couldn't find a restaurant named exactly "${p.restaurantRef}". The closest match is **${r.name}** (${r.cuisine}, ★${r.rating}) in ${r.city}.`, "Its best-rated dish that fits your profile:");
  }
  await cartAndPreview(turn, dish, qty, `${r.name}'s best-rated dish that fits your profile is ${dish.name} (★${dish.rating}).`);
}

async function order(turn: Turn, p: Parsed) {
  const qty = p.quantity ?? 1;
  if (p.restaurantRef) return fromRestaurant(turn, p, qty);
  const city = turn.user.city;

  // "add a gulab jamun too": same restaurant, keep the cart.
  if (p.additive && p.dishWords.length) {
    const cart = (await turn.call("view_cart")).data?.cart;
    if (cart?.items.length) {
      const res = await turn.call("search_dishes", { ...filtersFrom(p, qty), restaurant_id: cart.restaurant.id });
      const dish = res.ok && res.data.match === "exact" ? res.data.dishes[0] : null;
      if (dish) return cartAndPreview(turn, dish, qty, `Added ${qty} × ${dish.name}.`, { replace: false });
      if (res.ok && res.data.blocked.length) return turn.say(whyBlocked(turn, res.data.blocked[0], p.extraAllergens) + " Your cart is unchanged.");
      return turn.say(`${cart.restaurant.name} doesn't have ${p.dishWords.join(" ")}, and one order comes from one restaurant. Your cart is unchanged. Want me to start a new order for it instead?`);
    }
  }

  const f = filtersFrom(p, qty);
  let res = await turn.call("search_dishes", p.light && !f.cuisine && !f.query ? { ...f, cuisine: "Healthy" } : f);
  if (res.ok && !res.data.dishes.length && p.light && !f.cuisine && !f.query) res = await turn.call("search_dishes", f);
  if (!res.ok) return turn.say(`Search failed: ${res.error!.message}`);
  const dishes = mains(p, res.data.dishes);

  // 1. A real match: cart it and show the preview.
  if (dishes.length && res.data.match === "exact") {
    const d = dishes[0];
    const seen = new Set([base(d.name)]);
    const others = dishes
      .filter((x: any) => !seen.has(base(x.name)) && !!seen.add(base(x.name)))
      .slice(0, 2)
      .map((x: any) => `${base(x.name)} (${rs(x.price)})`);
    const lead = `Good pick for ${describeAsk(p)}: ${d.name}, spice ${d.spice_level}/5, ★${d.rating}.${others.length ? ` Also good: ${others.join(", ")}.` : ""}`;
    return cartAndPreview(turn, d, qty, lead);
  }

  // 2. It exists, but this user must not have it: refuse, explain, offer the nearest safe thing.
  if (!dishes.length && res.data.blocked.length && res.data.match === "exact") {
    const b = res.data.blocked[0];
    const allBlockedBy = b.allergens.filter((a: string) => [...turn.user.allergens, ...p.extraAllergens].includes(a));
    const reason = p.dishWords.length
      ? whyBlocked(turn, b, p.extraAllergens)
      : `Every ${p.cuisine ?? b.cuisine} dish I can get you in ${city} right now ${allBlockedBy.length ? `contains ${allBlockedBy.map(prettyAllergen).join(" or ")}` : "is off your diet"}, so I won't order from there.`;
    const rest = { ...f };
    delete rest.query;
    let alt: any = null;
    for (let i = 0; i < p.dishWords.length && !alt; i++) {
      const fewer = p.dishWords.filter((_, j) => j !== i);
      if (!fewer.length) break;
      const r2 = await turn.call("search_dishes", { ...rest, query: fewer.join(" ") });
      if (r2.ok && r2.data.match === "exact") alt = r2.data.dishes[0];
    }
    if (!alt && p.dishWords.length) {
      const r3 = await turn.call("search_dishes", { ...rest, cuisine: b.cuisine });
      alt = r3.ok ? r3.data.dishes.find((d: any) => d.veg_type === b.veg_type) ?? r3.data.dishes[0] : null;
    }
    if (!alt) {
      delete rest.cuisine;
      const r4 = await turn.call("search_dishes", rest);
      alt = r4.ok ? mains({ ...p, cuisine: null, dishWords: [] }, r4.data.dishes)[0] : null;
    }
    if (alt) return offer(turn, alt, qty, reason);
    return clarify(turn, `${reason} I couldn't find a safe alternative nearby either. Is there another dish you'd like?`);
  }

  // 3. The words matched nothing exactly (e.g. no paneer biryani in this city): offer the closest.
  if (dishes.length && res.data.match === "partial") {
    return offer(turn, dishes[0], qty, `I couldn't find ${p.dishWords.join(" ")} in ${city} right now.`);
  }

  // 4. Nothing fits every limit. Time, spice and the kind of food are preferences and may be loosened, one at a
  //    time, in an explicit offer. A stated price cap, the diet and the allergies are limits and are never loosened.
  const cap = p.maxTotal != null ? ` under ${rs(p.maxTotal)}` : "";
  const soft: [string[], string][] = [];
  if (f.max_eta_minutes != null) soft.push([["max_eta_minutes"], ` that can reach you within ${p.maxEta} min`]);
  if (f.min_spice != null || f.max_spice != null) soft.push([["min_spice", "max_spice"], ""]);
  if (f.cuisine || f.query) soft.push([["cuisine", "query"], ""]);
  const loosened: Record<string, unknown> = { ...f };
  let missed = "";
  for (const [keys, phrase] of soft) {
    for (const k of keys) delete loosened[k];
    missed ||= phrase;
    const r5 = await turn.call("search_dishes", { ...loosened, sort_by: keys[0] === "max_eta_minutes" ? "eta" : "relevance" });
    const kindDropped = !loosened.cuisine && !loosened.query;
    const found = r5.ok ? (kindDropped ? mains({ ...p, cuisine: null, dishWords: [], dessert: false }, r5.data.dishes) : mains(p, r5.data.dishes)) : [];
    if (found.length) return offer(turn, found[0], qty, `I couldn't find ${describeAsk(p)}${cap} in ${city}${missed}.`);
  }
  if (p.maxTotal != null) {
    const r6 = await turn.call("search_dishes", { ...f, max_price: undefined, sort_by: "price", limit: 3 });
    const cheapest = r6.ok ? r6.data.dishes[0] : null;
    return clarify(
      turn,
      cheapest
        ? `Nothing for ${describeAsk(p)} fits under ${rs(p.maxTotal)} in ${city}. The cheapest that fits your profile is ${cheapest.name} at ${rs(cheapest.price * qty)}. What's the most you'd like to spend?`
        : `I couldn't find anything under ${rs(p.maxTotal)} in ${city} that fits your profile. What's the most you'd like to spend?`,
    );
  }
  clarify(turn, `I couldn't find anything for ${describeAsk(p)} in ${city} that fits your profile. Want to try a different dish or cuisine?`);
}

async function changeQuantity(turn: Turn, p: Parsed) {
  const s = turn.state;
  if (s.offer && !p.quantityDelta && p.quantity) {
    s.offer.quantity = p.quantity;
    const total = s.offer.unit_price * p.quantity;
    return turn.say(`Sure: ${p.quantity} × ${s.offer.name} from ${s.offer.restaurant_name} comes to ${rs(total)}.${stepUpText(turn, total) ? ` That is ${stepUpText(turn, total)}, so I'll confirm twice.` : ""} Shall I put that in your cart?`);
  }
  const cart = (await turn.call("view_cart")).data?.cart;
  if (!cart?.items.length) {
    return clarify(turn, `${p.quantity ? `${p.quantity} of what?` : "More of what?"} Your cart is empty and I haven't suggested anything yet. Tell me the dish and I'll set the quantity.`);
  }
  const line = cart.items.length === 1 ? cart.items[0] : cart.items.find((i: any) => i.dish_id === s.lastDishId);
  if (!line) return clarify(turn, `Which item should I change: ${cart.items.map((i: any) => i.name).join(" or ")}?`);
  const next = p.quantityDelta === "more" ? line.quantity + 1 : p.quantityDelta === "double" ? line.quantity * 2 : p.quantity!;
  const upd = await turn.call("update_cart_item", { dish_id: line.dish_id, quantity: next });
  if (!upd.ok) return turn.say(`I couldn't change that: ${upd.error!.message}`);
  s.lastDishId = line.dish_id;
  await showPreview(turn, `Made it ${next} × ${line.name}.`);
}

async function swap(turn: Turn, p: Parsed) {
  const cart = (await turn.call("view_cart")).data?.cart;
  if (!cart?.items.length) return clarify(turn, "There's nothing in your cart to swap yet. What would you like to order?");
  const from = p.swap!.from;
  const line = from.length
    ? cart.items.find((i: any) => from.every((w) => i.name.toLowerCase().includes(w)))
    : cart.items.length === 1 ? cart.items[0] : cart.items.find((i: any) => i.dish_id === turn.state.lastDishId);
  if (!line) return clarify(turn, `I don't see ${from.join(" ") || "that"} in your cart. Which item should I swap: ${cart.items.map((i: any) => i.name).join(" or ")}?`);
  const to = interpret(p.swap!.to);
  const f: Record<string, unknown> = { restaurant_id: cart.restaurant.id, limit: 30, sort_by: "rating" };
  if (to.dishWords.length) f.query = to.dishWords.join(" ");
  if (p.lessSpicy || to.lessSpicy) {
    if (line.spice_level === 0) return turn.say(`${line.name} is already the mildest it gets (spice 0/5). Your cart is unchanged.`);
    f.max_spice = line.spice_level - 1;
  }
  if (to.spice === "mild") f.max_spice = Math.min(Number(f.max_spice ?? 5), 2);
  if (to.spice === "hot") f.min_spice = 4;
  if (p.cheaper || to.cheaper) f.max_price = line.unit_price - 1;
  const res = await turn.call("search_dishes", f);
  const options = (res.ok ? res.data.dishes : []).filter((d: any) => d.id !== line.dish_id && base(d.name) !== base(line.name));
  // Prefer something of the same kind (another paneer dish for a paneer dish).
  const kin = options.find((d: any) => from.some((w) => d.name.toLowerCase().includes(w)));
  const pick = kin ?? options[0];
  if (!pick) return turn.say(`${cart.restaurant.name} has nothing ${p.lessSpicy ? "less spicy" : "like that"} that fits your profile, and one order comes from one restaurant. Your cart is unchanged.`);
  await turn.call("update_cart_item", { dish_id: line.dish_id, quantity: 0 });
  const add = await turn.call("add_to_cart", { dish_id: pick.id, quantity: line.quantity });
  if (!add.ok) return turn.say(`I removed ${line.name} but couldn't add ${pick.name}: ${add.error!.message}`);
  turn.state.lastDishId = pick.id;
  await showPreview(turn, `Swapped ${line.name} (spice ${line.spice_level}/5) for ${pick.name} (spice ${pick.spice_level}/5, ${rs(pick.price)}).`);
}

async function remove(turn: Turn, p: Parsed) {
  const cart = (await turn.call("view_cart")).data?.cart;
  if (!cart?.items.length) return turn.say("Your cart is already empty.");
  const words = p.remove!;
  const line = words.length ? cart.items.find((i: any) => words.every((w) => i.name.toLowerCase().includes(w))) : cart.items.length === 1 ? cart.items[0] : null;
  if (!line) return clarify(turn, `Which item should I remove: ${cart.items.map((i: any) => i.name).join(" or ")}?`);
  const upd = await turn.call("update_cart_item", { dish_id: line.dish_id, quantity: 0 });
  if (!upd.ok) return turn.say(`I couldn't remove that: ${upd.error!.message}`);
  if (upd.data.cart.items.length) return showPreview(turn, `Removed ${line.name}.`);
  turn.say(`Removed ${line.name}. Your cart is empty now. What would you like instead?`);
}

async function usual(turn: Turn) {
  const prof = await turn.call("get_profile");
  const u = prof.ok ? prof.data.usuals[0] : null;
  if (!u) return clarify(turn, "You don't have a usual yet: this would be your first order with me. What are you in the mood for?");
  await cartAndPreview(turn, { id: u.dish_id, name: u.name }, u.last_quantity || 1, `Your usual: ${u.name} from ${u.restaurant_name} (ordered ${u.times_ordered} time${u.times_ordered === 1 ? "" : "s"}).`);
}

export async function runPlanner(turn: Turn) {
  const { state: s, parsed: p } = turn;
  const wasAwaiting = s.awaiting;
  s.awaiting = null;

  // Limits stated once keep applying to the rest of this order.
  if (p.maxTotal != null) s.limits.maxTotal = p.maxTotal;
  else if (s.limits.maxTotal != null && !p.swap) p.maxTotal = s.limits.maxTotal;
  s.limits.avoid = [...new Set([...s.limits.avoid, ...p.extraAllergens])];
  p.extraAllergens = s.limits.avoid;

  if (p.affirm && s.pending) return confirm(turn);
  if (p.affirm && s.offer) return acceptOffer(turn);
  if (p.deny && (s.pending || s.offer)) {
    const had = s.pending ? "order" : "suggestion";
    s.pending = null;
    s.offer = null;
    return turn.say(had === "order" ? "No problem, nothing was ordered. Your cart is still here if you want to change something." : "No problem. Tell me what you'd like instead.");
  }
  // "yes" or "place it" with a cart but no preview on the table: show the preview, never order.
  if ((p.affirm || p.wantsCheckout) && !p.hasSignal) {
    const c = (await turn.call("view_cart")).data?.cart;
    if (c?.items.length) return showPreview(turn, "Here's the final check before anything is ordered.");
    if (p.wantsCheckout) return clarify(turn, "Your cart is empty, so there's nothing to place yet. What would you like to eat?");
  }
  if (p.wantsCancelOrder) {
    const t = await turn.call("track_order");
    if (!t.ok) return turn.say("You don't have any orders to cancel.");
    const c = await turn.call("cancel_order", { order_id: t.data.order.id });
    return turn.say(c.ok ? `Order ${c.data.order.id} is cancelled. Nothing will be delivered.` : `I couldn't cancel it: ${c.error!.message}`);
  }
  if (p.wantsTrack) {
    const t = await turn.call("track_order");
    if (!t.ok) return turn.say("You don't have any orders yet.");
    const o = t.data.order;
    const st = o.status.replace(/_/g, " ").toLowerCase();
    return turn.say(o.status === "DELIVERED" || o.status === "CANCELLED" ? `Order ${o.id} from ${o.restaurant.name} is ${st}.` : `Order ${o.id} from ${o.restaurant.name} is **${st}**, about ${o.minutes_remaining} min away.`);
  }
  if (p.wantsClear) {
    s.limits = { maxTotal: null, avoid: [] };
    s.offer = null;
    await turn.call("clear_cart");
    return turn.say("Cart cleared. What would you like to order?");
  }
  if (p.wantsCart) {
    const c = (await turn.call("view_cart")).data?.cart;
    return turn.say(c?.items.length ? `In your cart from ${c.restaurant.name}: ${c.items.map((i: any) => `${i.quantity} × ${i.name}`).join(", ")}. Total ${rs(c.total)}. Say "place it" when you want a final preview.` : "Your cart is empty.");
  }
  if (p.wantsUsual) return usual(turn);
  if (p.swap) return swap(turn, p);
  if (p.remove) return remove(turn, p);
  if ((p.quantity != null || p.quantityDelta) && !p.dishWords.length && !p.cuisine && !p.dessert && !p.restaurantRef && (p.referential || !p.hasSignal)) {
    return changeQuantity(turn, p);
  }
  if (p.hasSignal) return order(turn, p);

  if (p.unknownWords.length && !p.affirm && !p.greeting) {
    const res = await turn.call("search_dishes", { query: p.unknownWords.join(" "), limit: 12 });
    if (res.ok && res.data.match === "exact" && res.data.dishes.length) {
      return cartAndPreview(turn, res.data.dishes[0], p.quantity ?? 1, `Found ${res.data.dishes[0].name} at ${res.data.dishes[0].restaurant_name}.`);
    }
  }

  const tod = timeOfDayIdeas();
  if (wasAwaiting === "clarify" && s.clarifyCount >= 2) {
    const res = await turn.call("search_dishes", filtersFrom(p, 1));
    const pick = res.ok ? mains(p, res.data.dishes)[0] : null;
    if (pick) return offer(turn, pick, 1, `Let me make it easy. A well-loved ${tod.slot} choice near you:`);
  }
  if (p.affirm) return clarify(turn, "I need a little more than a yes: there's no order waiting. Tell me a dish, a cuisine or a budget and I'll take it from there. What would you like?");
  if (p.meal) return clarify(turn, `Happy to sort out ${p.meal}. What kind: something spicy, something light, or a specific dish like ${tod.ideas[0]}?`);
  if (p.unknownWords.length && !p.greeting) {
    return clarify(turn, `I couldn't find "${p.unknownWords.slice(0, 3).join(" ")}" on Twiggy in ${turn.user.city}. Would you like ${tod.ideas.join(", or ")} instead?`);
  }
  clarify(
    turn,
    `${p.greeting ? `Hi ${turn.user.name.split(" ")[0]}! ` : ""}What are you in the mood for? It's ${tod.slot} time, so maybe ${tod.ideas.join(", ")}. A dish, a cuisine, a budget or a time limit all help.`,
  );
}
