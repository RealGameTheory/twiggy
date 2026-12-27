/**
 * Forgiving argument names for remote MCP callers. The published schemas stay
 * strict and small; this runs before validation so a client that says `veg`,
 * `max_eta` or `qty` still gets the filter it meant instead of having the
 * unknown key silently dropped (which would return unfiltered results).
 * Canonical names always win over aliases.
 */
const SEARCH: Record<string, string> = {
  q: "query", search: "query", keyword: "query", keywords: "query", term: "query", text: "query", dish: "query", dish_name: "query",
  veg: "veg_only", vegetarian: "veg_only", is_veg: "veg_only", veg_only: "veg_only", pure_veg: "veg_only",
  jain: "jain_only", jain_friendly: "jain_only", is_jain: "jain_only",
  price_max: "max_price", max_cost: "max_price", price_limit: "max_price", under: "max_price", budget: "max_price", max_budget: "max_price",
  rating: "min_rating", rating_min: "min_rating", minimum_rating: "min_rating",
  max_eta: "max_eta_minutes", eta: "max_eta_minutes", eta_max: "max_eta_minutes", max_eta_min: "max_eta_minutes", max_eta_mins: "max_eta_minutes",
  max_delivery_time: "max_eta_minutes", max_delivery_minutes: "max_eta_minutes", delivery_time: "max_eta_minutes", within_minutes: "max_eta_minutes",
  spice_min: "min_spice", min_spice_level: "min_spice", spice_max: "max_spice", max_spice_level: "max_spice",
  allergens: "exclude_allergens", avoid_allergens: "exclude_allergens", allergen_free: "exclude_allergens", exclude: "exclude_allergens", no_allergens: "exclude_allergens",
  sort: "sort_by", order_by: "sort_by", location: "city",
  restaurantid: "restaurant_id", name: "restaurant_name", restaurant: "restaurant_name",
};
const DISH = { item_id: "dish_id", dishid: "dish_id", item: "dish_id", id: "dish_id", qty: "quantity", count: "quantity", amount: "quantity", replace: "replace_cart" };
const ALIASES: Record<string, Record<string, string>> = {
  search_restaurants: SEARCH,
  search_dishes: SEARCH,
  get_menu: { restaurantid: "restaurant_id", id: "restaurant_id", restaurant: "restaurant_id" },
  add_to_cart: DISH,
  update_cart_item: DISH,
  place_order: { confirmationid: "confirmation_id", confirmation: "confirmation_id", confirmation_token: "confirmation_id", confirm_id: "confirmation_id", token: "confirmation_id", id: "confirmation_id" },
  track_order: { orderid: "order_id", id: "order_id", order: "order_id" },
  cancel_order: { orderid: "order_id", id: "order_id", order: "order_id" },
};

const NUMERIC = new Set(["max_price", "min_rating", "max_eta_minutes", "min_spice", "max_spice", "limit", "quantity"]);
const BOOLEAN = new Set(["veg_only", "jain_only", "include_closed", "replace_cart"]);
const LIST = new Set(["exclude_allergens"]);
const IDS = new Set(["dish_id", "restaurant_id"]);

export function normalizeToolArgs(tool: string, raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const aliases = ALIASES[tool] ?? {};
  const input = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  // camelCase -> snake_case first, so maxPrice and max_price are the same key.
  const snake = (k: string) => k.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
  for (const [k, v] of Object.entries(input)) {
    if (v == null) continue; // null means "not set"
    const key = snake(k);
    const canonical = aliases[key] ?? aliases[key.replace(/_/g, "")] ?? key;
    if (canonical !== key && (canonical in input || snake(canonical) in input)) continue; // the real name was given too
    if (!(canonical in out) || canonical === key) out[canonical] = v;
  }
  for (const [k, v] of Object.entries(out)) {
    if (NUMERIC.has(k) && typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v.replace(/[₹,\s]/g, "")))) out[k] = Number(v.replace(/[₹,\s]/g, ""));
    else if (BOOLEAN.has(k) && typeof v === "string") out[k] = ["true", "1", "yes"].includes(v.trim().toLowerCase());
    else if (LIST.has(k) && typeof v === "string") out[k] = v.split(",").map((s) => s.trim()).filter(Boolean);
    else if (IDS.has(k) && typeof v === "string") out[k] = v.trim().toUpperCase();
    else if (typeof v === "string") out[k] = v.trim();
  }
  // "restaurant": "R001" on a search means the id, not a name.
  if (typeof out.restaurant_name === "string" && /^R\d{1,4}$/i.test(out.restaurant_name) && tool === "search_dishes") {
    out.restaurant_id = out.restaurant_name.toUpperCase();
    delete out.restaurant_name;
  }
  return out;
}

/** Applies normalizeToolArgs to a JSON-RPC message (or batch) in place. */
export function normalizeRpc(message: any): any {
  for (const m of Array.isArray(message) ? message : [message]) {
    if (m && m.method === "tools/call" && m.params && typeof m.params.name === "string") {
      m.params.arguments = normalizeToolArgs(m.params.name, m.params.arguments ?? {});
    }
  }
  return message;
}
