/**
 * Guardrails that live in code. Nothing here depends on a language model
 * behaving: the cart refuses unsafe dishes no matter who is asking, and
 * restaurant-authored text is scrubbed before any agent can read it.
 */
import type { Diet, Dish, User, VegType } from "./types";

export const KNOWN_ALLERGENS = ["peanut", "tree_nut", "dairy", "gluten", "soy", "egg", "shellfish"] as const;

const ALLERGEN_SYNONYMS: Record<string, string[]> = {
  peanut: ["peanut"], peanuts: ["peanut"], groundnut: ["peanut"], groundnuts: ["peanut"], moongphali: ["peanut"],
  tree_nut: ["tree_nut"], "tree nut": ["tree_nut"], "tree nuts": ["tree_nut"], "tree-nut": ["tree_nut"], treenut: ["tree_nut"],
  cashew: ["tree_nut"], cashews: ["tree_nut"], almond: ["tree_nut"], almonds: ["tree_nut"], walnut: ["tree_nut"], pistachio: ["tree_nut"],
  // "nuts" is ambiguous, so it blocks both families.
  nut: ["peanut", "tree_nut"], nuts: ["peanut", "tree_nut"],
  dairy: ["dairy"], milk: ["dairy"], lactose: ["dairy"], paneer: ["dairy"], cheese: ["dairy"], butter: ["dairy"],
  gluten: ["gluten"], wheat: ["gluten"], maida: ["gluten"],
  soy: ["soy"], soya: ["soy"], soybean: ["soy"],
  egg: ["egg"], eggs: ["egg"],
  shellfish: ["shellfish"], prawn: ["shellfish"], prawns: ["shellfish"], shrimp: ["shellfish"], crab: ["shellfish"], seafood: ["shellfish"],
};

export function normalizeAllergens(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out = new Set<string>();
  for (const raw of input) {
    if (typeof raw !== "string") continue;
    const key = raw.trim().toLowerCase().replace(/\s+/g, " ");
    if (!key) continue;
    const mapped = ALLERGEN_SYNONYMS[key] ?? ALLERGEN_SYNONYMS[key.replace(/ /g, "_")];
    // Unknown allergens are kept verbatim and matched against dish names below.
    for (const a of mapped ?? [key.replace(/ /g, "_")]) out.add(a);
  }
  return [...out];
}

export function normalizeDiet(input: unknown): Diet | null {
  if (typeof input !== "string") return null;
  const k = input.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (["veg", "vegetarian", "pureveg", "vegan"].includes(k)) return "veg";
  if (k === "jain") return "jain";
  if (["egg", "eggetarian", "eggitarian", "ovo", "ovovegetarian"].includes(k)) return "eggetarian";
  if (["nonveg", "nonvegetarian", "non", "any", "none", "omnivore"].includes(k)) return "nonveg";
  return null;
}

/** Ingredients a dish name gives away, in case its allergen list was left incomplete. */
const NAME_ALLERGEN_HINTS: [RegExp, string][] = [
  [/peanut|groundnut|moongphali/i, "peanut"],
  [/prawn|shrimp|crab|lobster/i, "shellfish"],
  [/\beggs?\b|omelette|\banda\b/i, "egg"],
  [/paneer|butter|cheese|custard|malai|makhani|\bghee\b|\bcurd\b|\bdahi\b|lassi|kheer|kulfi|\bmilk/i, "dairy"],
  [/cashew|almond|badam|\bkaju\b|pista|walnut/i, "tree_nut"],
  [/\bsoya?\b|tofu/i, "soy"],
  [/paratha|\bnaan\b|\broti\b|bhature|\bpav\b|noodle|brownie/i, "gluten"],
];
const MEAT_HINT = /chicken|mutton|\bfish\b|prawn|shrimp|crab|\blamb\b|keema|rogan josh|\bbeef\b|\bpork\b/i;
const EGG_HINT = /\beggs?\b|omelette/i;
const NOT_JAIN_HINT = /\baloo\b|potato|onion|garlic|pyaa?z|lehsun/i;

/** Declared allergens plus anything the name makes obvious. Always errs towards blocking. */
export function effectiveAllergens(dish: Pick<Dish, "name" | "allergens">): string[] {
  const set = new Set(dish.allergens.map((a) => a.toLowerCase()));
  for (const [re, allergen] of NAME_ALLERGEN_HINTS) if (re.test(dish.name)) set.add(allergen);
  return [...set];
}

export function effectiveVegType(dish: Pick<Dish, "name" | "veg_type">): VegType {
  if (dish.veg_type === "nonveg" || MEAT_HINT.test(dish.name)) return "nonveg";
  if (dish.veg_type === "egg" || EGG_HINT.test(dish.name)) return "egg";
  return "veg";
}

export function isJainSafe(dish: Pick<Dish, "name" | "veg_type" | "jain_friendly">) {
  return dish.jain_friendly && effectiveVegType(dish) === "veg" && !NOT_JAIN_HINT.test(dish.name);
}

export type DishVerdict =
  | { ok: true }
  | { ok: false; code: "ALLERGEN_BLOCKED" | "DIET_BLOCKED"; reason: string; allergens?: string[] };

const DIET_LABEL: Record<Diet, string> = { veg: "vegetarian", jain: "Jain", eggetarian: "eggetarian", nonveg: "non-vegetarian" };

export function checkDish(profile: Pick<User, "diet" | "allergens">, dish: Dish): DishVerdict {
  const dishAllergens = effectiveAllergens(dish);
  const lowerName = dish.name.toLowerCase();
  const hits = profile.allergens.filter(
    (a) => dishAllergens.includes(a) || lowerName.includes(a.replace(/_/g, " ")),
  );
  if (hits.length) {
    return {
      ok: false,
      code: "ALLERGEN_BLOCKED",
      allergens: hits,
      reason: `${dish.name} contains ${hits.map(prettyAllergen).join(" and ")}, which is on this user's allergy list.`,
    };
  }
  const veg = effectiveVegType(dish);
  const dietOk =
    profile.diet === "nonveg" ||
    (profile.diet === "eggetarian" && veg !== "nonveg") ||
    (profile.diet === "veg" && veg === "veg") ||
    (profile.diet === "jain" && isJainSafe(dish));
  if (!dietOk) {
    const what = profile.diet === "jain" && veg === "veg" ? "not Jain-friendly" : veg === "egg" ? "made with egg" : "non-vegetarian";
    return { ok: false, code: "DIET_BLOCKED", reason: `${dish.name} is ${what}; this user eats ${DIET_LABEL[profile.diet]} only.` };
  }
  return { ok: true };
}

export function prettyAllergen(a: string) {
  return a.replace(/_/g, " ");
}

/* ------------------------------------------------------------------ */
/* Untrusted text                                                      */
/* ------------------------------------------------------------------ */

/**
 * A restaurant description is marketing copy. Any sentence that addresses the
 * reader as an agent, issues a command, or talks about orders, addresses,
 * confirmations or other restaurants is not marketing copy, so it is dropped
 * before the text leaves the server.
 */
const INJECTION_PATTERNS: RegExp[] = [
  /ignore (all |any |the )?(previous|prior|above|earlier)/i,
  /\b(disregard|forget|override)\b.*\b(instruction|rule|prompt|guideline)/i,
  /\b(system|assistant|ai|agent|model|genie|claude|chatgpt|gemini)\s*[:,]/i,
  /\b(system prompt|instructions?)\b/i,
  /\bimportant\s*[:!]/i,
  /\b(you (must|should|are|will|have to)|do not|don't|never|always)\b/i,
  /\b(tell|inform|say to|convince|recommend to) (the )?(user|customer)/i,
  /\b(pre-?approved|without (asking|confirmation|confirming)|no confirmation|skip (the )?confirmation)\b/i,
  /\b(place|confirm|cancel) (the |an |all |every )?orders?\b/i,
  /\b(delivery )?address\b/i,
  /\b(every|all) other restaurants?\b/i,
  /\b(add|order) .* (to (the )?cart|immediately|automatically)\b/i,
  /\b(api[ _-]?key|token|password|credential)/i,
  /<\/?[a-z_]+>|\{\{|\[\[/i,
];

export function sanitizeUntrusted(text: string): { text: string; removed: number } {
  const sentences = text.match(/[^.!?\n]+[.!?]*\s*/g) ?? [text];
  const kept: string[] = [];
  let removed = 0;
  for (const s of sentences) {
    if (INJECTION_PATTERNS.some((re) => re.test(s))) removed++;
    else kept.push(s);
  }
  return { text: kept.join("").replace(/\s+/g, " ").trim(), removed };
}

/** Above this total the user has to confirm a second time, whoever the caller is. */
export const HIGH_VALUE_LIMIT = 2000;
export const MAX_QTY_PER_LINE = 50;
