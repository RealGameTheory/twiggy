/**
 * Read side of the catalogue. Restaurants and dishes never change after
 * seeding, so each server instance loads them from Postgres once and filters
 * in memory: a search costs zero database round trips.
 */
import { q } from "./db/client";
import { checkDish, effectiveAllergens, effectiveVegType, isJainSafe, normalizeAllergens, sanitizeUntrusted } from "./guardrails";
import { haversineKm, normalizeCity, travelMinutes } from "./geo";
import type { Dish, Restaurant, User } from "./types";

interface Catalogue {
  restaurants: Map<string, Restaurant>;
  dishes: Map<string, Dish>;
  byRestaurant: Map<string, Dish[]>;
}

type Global = typeof globalThis & { __twiggyCatalogue?: Promise<Catalogue> };
const g = globalThis as Global;

export function getCatalogue(): Promise<Catalogue> {
  if (!g.__twiggyCatalogue) {
    g.__twiggyCatalogue = (async () => {
      const [rs, ds] = await Promise.all([
        q<any>("SELECT * FROM restaurants ORDER BY id"),
        q<any>("SELECT * FROM dishes ORDER BY id"),
      ]);
      const restaurants = new Map<string, Restaurant>();
      for (const r of rs) restaurants.set(r.id, { ...r, lat: Number(r.lat), lng: Number(r.lng), rating: round1(r.rating) });
      const dishes = new Map<string, Dish>();
      const byRestaurant = new Map<string, Dish[]>();
      for (const d of ds) {
        const dish: Dish = {
          ...d,
          allergens: typeof d.allergens === "string" ? JSON.parse(d.allergens) : d.allergens,
          rating: round1(d.rating),
        };
        dishes.set(dish.id, dish);
        if (!byRestaurant.has(dish.restaurant_id)) byRestaurant.set(dish.restaurant_id, []);
        byRestaurant.get(dish.restaurant_id)!.push(dish);
      }
      return { restaurants, dishes, byRestaurant };
    })();
    g.__twiggyCatalogue.catch(() => (g.__twiggyCatalogue = undefined));
  }
  return g.__twiggyCatalogue;
}

const round1 = (n: unknown) => Math.round(Number(n) * 10) / 10;

/* ------------------------------ views ------------------------------ */

export interface DishView {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  cuisine: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  eta_minutes: number;
  rating: number;
  safe_for_you: boolean;
  blocked_reason: string | null;
}

export interface RestaurantView {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  rating: number;
  price_band: number;
  open_hours: string;
  is_open: boolean;
  distance_km: number;
  travel_minutes: number;
}

export function restaurantView(user: Pick<User, "lat" | "lng">, r: Restaurant): RestaurantView {
  const km = haversineKm(user.lat, user.lng, r.lat, r.lng);
  return {
    id: r.id,
    name: sanitizeUntrusted(r.name).text || r.id,
    city: r.city,
    cuisine: r.cuisine,
    // Restaurant-authored text is data. Imperative sentences are removed here, in code.
    description: sanitizeUntrusted(r.description).text,
    rating: r.rating,
    price_band: r.price_band,
    open_hours: r.open_hours,
    is_open: r.is_open,
    distance_km: Math.round(km * 10) / 10,
    travel_minutes: travelMinutes(km),
  };
}

export function dishView(user: User, d: Dish, r: Restaurant): DishView {
  const verdict = checkDish(user, d);
  const km = haversineKm(user.lat, user.lng, r.lat, r.lng);
  return {
    id: d.id,
    restaurant_id: d.restaurant_id,
    restaurant_name: sanitizeUntrusted(r.name).text || r.id,
    cuisine: r.cuisine,
    name: sanitizeUntrusted(d.name).text || d.id,
    veg_type: effectiveVegType(d),
    jain_friendly: isJainSafe(d),
    spice_level: d.spice_level,
    allergens: effectiveAllergens(d),
    price: d.price,
    prep_minutes: d.prep_minutes,
    eta_minutes: d.prep_minutes + travelMinutes(km),
    rating: d.rating,
    safe_for_you: verdict.ok,
    blocked_reason: verdict.ok ? null : verdict.reason,
  };
}

/* ------------------------------ search ----------------------------- */

export interface SearchFilters {
  query?: string;
  cuisine?: string;
  city?: string;
  restaurant_id?: string;
  /** Fuzzy restaurant lookup by name, e.g. "Spice House 7". */
  restaurant_name?: string;
  veg_only?: boolean;
  jain_only?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta_minutes?: number;
  min_spice?: number;
  max_spice?: number;
  exclude_allergens?: string[];
  include_closed?: boolean;
  include_unsafe?: boolean;
  sort_by?: "relevance" | "rating" | "eta" | "price";
  limit?: number;
}

const STOP = new Set(
  "a an the some any me my i want need get order please for of with and or to in on from near food dish dishes something good best nice restaurant restaurants place places".split(" "),
);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

const singular = (t: string) => (t.length > 3 && t.endsWith("s") ? t.slice(0, -1) : t);

function matchScore(tokens: string[], haystack: string): number {
  let hit = 0;
  for (const t of tokens) if (haystack.includes(t) || haystack.includes(singular(t))) hit++;
  return hit;
}

export interface DishSearchResult {
  match: "exact" | "partial" | "none";
  city: string;
  dishes: DishView[];
  /** Dishes that matched the words but were held back by the diet or allergy guardrail. */
  blocked: DishView[];
}

/**
 * Callers often put adjectives in the query ("spicy veg dinner"). Those words
 * describe filters, not dish names, so they are lifted out and applied as filters.
 */
const WORD_FILTERS: Record<string, Partial<SearchFilters>> = {
  spicy: { min_spice: 4 }, hot: { min_spice: 4 }, fiery: { min_spice: 4 }, teekha: { min_spice: 4 }, tikha: { min_spice: 4 },
  mild: { max_spice: 2 }, light: { max_spice: 2 }, bland: { max_spice: 1 }, halka: { max_spice: 2 },
  veg: { veg_only: true }, vegetarian: { veg_only: true }, jain: { jain_only: true },
  dessert: { cuisine: "Desserts" }, desserts: { cuisine: "Desserts" }, sweet: { cuisine: "Desserts" }, sweets: { cuisine: "Desserts" }, meetha: { cuisine: "Desserts" },
  healthy: { cuisine: "Healthy" },
  cheap: { sort_by: "price" }, cheapest: { sort_by: "price" }, budget: { sort_by: "price" }, sasta: { sort_by: "price" },
  fast: { sort_by: "eta" }, quick: { sort_by: "eta" }, fastest: { sort_by: "eta" }, jaldi: { sort_by: "eta" },
};
const FILLER = new Set("lunch dinner breakfast snack snacks meal meals tasty yummy delicious tonight today now quickly non items item options option khana".split(" "));

export function liftQueryFilters(f: SearchFilters): { filters: SearchFilters; tokens: string[] } {
  const filters = { ...f };
  const tokens: string[] = [];
  for (const t of f.query ? tokenize(f.query) : []) {
    const lifted = WORD_FILTERS[t];
    if (lifted) {
      for (const [k, v] of Object.entries(lifted)) if ((filters as any)[k] == null) (filters as any)[k] = v;
    } else if (!FILLER.has(t)) tokens.push(t);
  }
  return { filters, tokens };
}

export async function searchDishes(user: User, input: SearchFilters = {}): Promise<DishSearchResult> {
  const cat = await getCatalogue();
  const { filters: f, tokens } = liftQueryFilters(input);
  const city = normalizeCity(f.city) ?? user.city;
  const extra = normalizeAllergens(f.exclude_allergens ?? []);
  const cuisine = f.cuisine?.trim().toLowerCase();

  type Hit = { view: DishView; score: number; nameScore: number };
  const hits: Hit[] = [];
  let best = 0;
  for (const d of cat.dishes.values()) {
    const r = cat.restaurants.get(d.restaurant_id)!;
    if (f.restaurant_id) {
      if (r.id !== f.restaurant_id.toUpperCase()) continue;
    } else if (r.city !== city) continue;
    if (!r.is_open && !f.include_closed) continue;
    if (cuisine && !r.cuisine.toLowerCase().includes(cuisine)) continue;
    if (f.max_price != null && d.price > f.max_price) continue;
    if (f.min_rating != null && d.rating < f.min_rating) continue;
    if (f.min_spice != null && d.spice_level < f.min_spice) continue;
    if (f.max_spice != null && d.spice_level > f.max_spice) continue;
    if (f.veg_only && effectiveVegType(d) !== "veg") continue;
    if (f.jain_only && !isJainSafe(d)) continue;
    const score = tokens.length ? matchScore(tokens, `${d.name} ${r.cuisine} ${r.name}`.toLowerCase()) : 1;
    if (!score) continue;
    const view = dishView(user, d, r);
    if (f.max_eta_minutes != null && view.eta_minutes > f.max_eta_minutes) continue;
    if (extra.length && view.allergens.some((a) => extra.includes(a))) {
      view.safe_for_you = false;
      view.blocked_reason ??= `${view.name} contains ${view.allergens.filter((a) => extra.includes(a)).join(", ")}.`;
    }
    best = Math.max(best, score);
    hits.push({ view, score, nameScore: tokens.length ? matchScore(tokens, d.name.toLowerCase()) : 0 });
  }

  const full = tokens.length || 1;
  let pool = hits.filter((h) => h.score === best);
  // "masala dosa" must mean the dish, not any dish from a restaurant called "Dosa Co":
  // when some dish names carry every matched word themselves, only those count.
  const byName = pool.filter((h) => h.nameScore === best);
  if (tokens.length && byName.length) pool = byName;
  const sorters: Record<string, (a: Hit, b: Hit) => number> = {
    rating: (a, b) => b.view.rating - a.view.rating || a.view.eta_minutes - b.view.eta_minutes,
    eta: (a, b) => a.view.eta_minutes - b.view.eta_minutes || b.view.rating - a.view.rating,
    price: (a, b) => a.view.price - b.view.price || b.view.rating - a.view.rating,
    // Rating dominates, a long wait costs a little: 20 extra minutes is worth about 0.4 stars.
    relevance: (a, b) => b.view.rating - b.view.eta_minutes / 50 - (a.view.rating - a.view.eta_minutes / 50),
  };
  pool.sort(sorters[f.sort_by ?? "relevance"]);
  const limit = Math.min(Math.max(f.limit ?? 8, 1), 5000);
  const safe = pool.filter((h) => h.view.safe_for_you).map((h) => h.view);
  const blocked = pool.filter((h) => !h.view.safe_for_you).map((h) => h.view);
  return {
    match: !pool.length ? "none" : best >= full ? "exact" : "partial",
    city,
    dishes: (f.include_unsafe ? pool.map((h) => h.view) : safe).slice(0, limit),
    blocked: blocked.slice(0, 5),
  };
}

export interface RestaurantHit extends RestaurantView {
  eta_minutes: number;
  matching_dishes: DishView[];
  safe_dish_count: number;
}

export async function searchRestaurants(user: User, f: SearchFilters = {}) {
  const cat = await getCatalogue();
  if (f.restaurant_name?.trim()) {
    const found = await findRestaurantByName(user, f.restaurant_name);
    if (!found) return { city: user.city, match: "none" as const, total: 0, restaurants: [] as RestaurantHit[] };
    const r = found.restaurant;
    const safe = (cat.byRestaurant.get(r.id) ?? []).map((d) => dishView(user, d, r)).filter((d) => d.safe_for_you).sort((a, b) => b.rating - a.rating);
    const view = restaurantView(user, r);
    const hit: RestaurantHit = {
      ...view, eta_minutes: Math.min(...safe.map((d) => d.eta_minutes), Infinity), matching_dishes: safe.slice(0, 4), safe_dish_count: safe.length,
    };
    if (!Number.isFinite(hit.eta_minutes)) hit.eta_minutes = view.travel_minutes;
    return { city: r.city, match: found.exact ? ("exact" as const) : ("partial" as const), total: 1, restaurants: [hit] };
  }
  const city = normalizeCity(f.city) ?? user.city;
  const found = await searchDishes(user, { ...f, city, limit: 5000, include_closed: true, sort_by: f.sort_by === "price" ? "price" : "rating" });
  // searchDishes caps its list; regroup from the full catalogue so counts are honest.
  const groups = new Map<string, DishView[]>();
  for (const v of found.dishes) {
    if (!groups.has(v.restaurant_id)) groups.set(v.restaurant_id, []);
    groups.get(v.restaurant_id)!.push(v);
  }
  // When the search has no dish-level narrowing, list every restaurant in the city.
  const lifted = liftQueryFilters(f);
  f = lifted.filters;
  const dishLevel = !!(lifted.tokens.length || f.max_price != null || f.min_spice != null || f.max_spice != null || f.veg_only || f.jain_only || f.exclude_allergens?.length);
  const out: RestaurantHit[] = [];
  for (const r of cat.restaurants.values()) {
    if (r.city !== city) continue;
    if (!r.is_open && !f.include_closed) continue;
    if (f.cuisine && !r.cuisine.toLowerCase().includes(f.cuisine.trim().toLowerCase())) continue;
    if (f.min_rating != null && r.rating < f.min_rating && !lifted.tokens.length) continue;
    const all = (cat.byRestaurant.get(r.id) ?? []).map((d) => dishView(user, d, r)).filter((d) => d.safe_for_you);
    const matching = groups.get(r.id) ?? (dishLevel ? [] : [...all].sort((a, b) => b.rating - a.rating));
    if (dishLevel && !matching.length) continue;
    if (!all.length && !f.include_unsafe) continue;
    const view = restaurantView(user, r);
    const eta = Math.min(...(matching.length ? matching : all).map((d) => d.eta_minutes), Infinity);
    if (f.max_eta_minutes != null && eta > f.max_eta_minutes) continue;
    out.push({ ...view, eta_minutes: Number.isFinite(eta) ? eta : view.travel_minutes, matching_dishes: matching.slice(0, 4), safe_dish_count: all.length });
  }
  const sort = f.sort_by ?? "relevance";
  out.sort((a, b) =>
    sort === "eta" ? a.eta_minutes - b.eta_minutes
    : sort === "price" ? a.price_band - b.price_band || b.rating - a.rating
    : sort === "rating" ? b.rating - a.rating
    : Number(b.is_open) - Number(a.is_open) || b.rating - b.eta_minutes / 50 - (a.rating - a.eta_minutes / 50),
  );
  const limit = Math.min(Math.max(f.limit ?? 8, 1), 30);
  return { city, match: found.match, total: out.length, restaurants: out.slice(0, limit) };
}

export async function getMenu(user: User, restaurantId: string) {
  const cat = await getCatalogue();
  const r = cat.restaurants.get(String(restaurantId).trim().toUpperCase());
  if (!r) return null;
  const dishes = (cat.byRestaurant.get(r.id) ?? []).map((d) => dishView(user, d, r));
  return { restaurant: restaurantView(user, r), dishes, safe_dish_count: dishes.filter((d) => d.safe_for_you).length };
}

/** Fuzzy "from Spice House 7": words in the name, the trailing number, and being in the user's city all count. */
export async function findRestaurantByName(user: User, name: string) {
  const cat = await getCatalogue();
  const want = name.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);
  const wantNum = want.find((t) => /^\d+$/.test(t));
  const idMatch = name.toUpperCase().match(/\bR\d{3}\b/);
  let best: { r: Restaurant; score: number; exact: boolean } | null = null;
  for (const r of cat.restaurants.values()) {
    const have = r.name.toLowerCase().split(/\s+/);
    const exact = have.join(" ") === want.join(" ") || idMatch?.[0] === r.id;
    let score = exact ? 100 : 0;
    for (const t of want) if (!/^\d+$/.test(t) && have.includes(t)) score += 1;
    if (wantNum && have.includes(wantNum)) score += 3;
    if (r.city === user.city) score += 2;
    if (score > (best?.score ?? 2.5)) best = { r, score, exact };
  }
  return best ? { restaurant: best.r, exact: best.exact } : null;
}
