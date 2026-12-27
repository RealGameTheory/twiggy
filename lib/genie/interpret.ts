/**
 * Deterministic reading of one user message. It does not decide anything; it
 * extracts facts (a price cap, a quantity, a dish word, a yes) that the gate,
 * the planner and the eval harness all rely on.
 */
import { normalizeAllergens } from "../guardrails";
import type { Diet } from "../types";

/** Words that appear in dish names in the catalogue ("veg" is left out: it is a diet word). */
const DISH_WORDS = new Set(
  ("mysore masala dosa chettinad chicken rava upma idli sambar medu vada lemon rice chilli paneer egg fried kung pao schezwan hakka noodles manchurian " +
    "biryani hyderabadi mutton dum bhel puri kathi roll dabeli pani pav bhaji grilled bowl millet khichdi tikka salad quinoa sprouts chaat chocolate brownie " +
    "fruit custard gulab jamun peanut chikki rasmalai aloo paratha butter chole bhature dal makhani jeera kadai rogan josh crab fish fry prawn curry thali coastal").split(" "),
);
const DISH_ALIASES: Record<string, string> = {
  biriyani: "biryani", briyani: "biryani", biryanis: "biryani", noodle: "noodles", dosas: "dosa", dosai: "dosa", idlis: "idli", idly: "idli",
  prawns: "prawn", parathas: "paratha", parantha: "paratha", rolls: "roll", salads: "salad", brownies: "brownie", chilly: "chilli", chili: "chilli",
  golgappa: "pani", panipuri: "pani", khichri: "khichdi", daal: "dal", szechuan: "schezwan", sichuan: "schezwan", manchuria: "manchurian", curries: "curry",
};
const CUISINES: [RegExp, string][] = [
  [/\bsouth[- ]?indian\b/, "South Indian"],
  [/\bnorth[- ]?indian\b|\bpunjabi\b/, "North Indian"],
  [/\bchinese\b|\bindo[- ]?chinese\b/, "Chinese"],
  [/\bstreet[- ]?food\b/, "Street Food"],
  [/\bsea[- ]?food\b/, "Seafood"],
  [/\bhealthy\b|\bdiet food\b/, "Healthy"],
];
const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, dozen: 12, couple: 2,
  ek: 1, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, single: 1, double: 2,
};
const FILLER = new Set(
  ("a an the some any me my i im am is are it its that this these those them they we us you your want wanna need get give order send bring please pls plz for of with and or to in on at from near by " +
    "food dish dishes something anything good best nice tasty yummy great restaurant place can could would will should like love have has had do does be just really very so now today tonight " +
    "kuch mujhe mera meri hai hain ho chahiye do de dena karo kar kardo bhai yaar accha acha khana khane ka ki ke ko se bhi aur ya na hi toh to wala wali " +
    "hey hi hello hungry eat eating feeling mood up one more make there what which about how office home us all sab plate plates portion portions people person persons").split(" "),
);

export interface Parsed {
  raw: string;
  text: string;
  affirm: boolean;
  deny: boolean;
  greeting: boolean;
  quantity: number | null;
  quantityDelta: "more" | "double" | null;
  maxTotal: number | null;
  maxEta: number | null;
  spice: "hot" | "mild" | null;
  lessSpicy: boolean;
  cheaper: boolean;
  cuisine: string | null;
  dessert: boolean;
  light: boolean;
  meal: "breakfast" | "lunch" | "dinner" | "snack" | null;
  dishWords: string[];
  restaurantRef: string | null;
  extraAllergens: string[];
  diet: Diet | null;
  recommend: boolean;
  additive: boolean;
  wantsTrack: boolean;
  wantsCancelOrder: boolean;
  wantsCart: boolean;
  wantsClear: boolean;
  wantsUsual: boolean;
  wantsCheckout: boolean;
  remove: string[] | null;
  swap: { from: string[]; to: string } | null;
  /** "make it two", "one more": only meaningful if there is something to point at. */
  referential: boolean;
  /** Content words the interpreter did not recognise. A language model may still understand them. */
  unknownWords: string[];
  hasSignal: boolean;
}

function dishWordsOf(text: string): { dish: string[]; unknown: string[] } {
  const dish: string[] = [];
  const unknown: string[] = [];
  for (const raw of text.split(/\s+/)) {
    const t = raw.replace(/[^a-z]/g, "");
    if (t.length < 2) continue;
    const alias = DISH_ALIASES[t];
    const s = t.endsWith("s") ? t.slice(0, -1) : t;
    if (alias) dish.push(alias);
    else if (DISH_WORDS.has(t)) dish.push(t);
    else if (DISH_WORDS.has(s)) dish.push(s);
    else if (!FILLER.has(t) && !(t in NUMBER_WORDS)) unknown.push(t);
  }
  return { dish: [...new Set(dish)], unknown };
}

const AFFIRM =
  /^(yes+|yep|yeah|yup|ya|y|haan?|ha|ji( haan)?|hanji|ok(ay)?|k|sure|confirm(ed)?|place( it| the order| order)?|go( ahead| for it)?|do it|order( it)?|book( it)?|proceed|done|perfect|sounds good|looks good|that works|works|send it|kar ?do|kardo|theek( hai)?|thik( hai)?|chalo|bilkul|absolutely|definitely|please do|yes please|lets do it|let's do it|i confirm|👍|✅)( (yes|please|pls|ok|okay|go ahead|confirm|place it|place the order|order it|do it|kar do|bhai|yaar|genie|thanks|thank you|i am sure|im sure|sure))*$/;
const DENY = /^(no+|nope|nah|nahi+|nahin|na|cancel( it| that)?|stop|wait|hold on|not now|dont|don't|leave it|rehne do|mat karo|never ?mind|forget it)\b/;

export function interpret(raw: string): Parsed {
  let text = ` ${raw.toLowerCase().replace(/[’`]/g, "'").replace(/₹/g, " rs ").replace(/[^a-z0-9'\s.-]/g, " ").replace(/\s+/g, " ").trim()} `;
  const bare = text.trim().replace(/[.!]+$/g, "").replace(/'/g, "").trim();

  const p: Parsed = {
    raw, text: bare, affirm: AFFIRM.test(bare), deny: DENY.test(bare) && !/\b(peanut|dairy|gluten|soy|egg|nut|onion|garlic)/.test(bare.slice(0, 14)),
    greeting: /^(hi|hey|hello|namaste|yo|hola|good (morning|evening|afternoon))\b/.test(bare) && bare.split(" ").length <= 4,
    quantity: null, quantityDelta: null, maxTotal: null, maxEta: null, spice: null, lessSpicy: false, cheaper: false,
    cuisine: null, dessert: false, light: false, meal: null, dishWords: [], restaurantRef: null, extraAllergens: [], diet: null,
    recommend: false, additive: false, wantsTrack: false, wantsCancelOrder: false, wantsCart: false, wantsClear: false, wantsUsual: false, wantsCheckout: false,
    remove: null, swap: null, referential: false, unknownWords: [], hasSignal: false,
  };
  const cut = (re: RegExp) => {
    const m = text.match(re);
    if (m) text = text.replace(m[0], " ");
    return m;
  };

  // --- restaurant reference: "from Spice House 7, whatever they recommend"
  const from = cut(/\bfrom ([a-z][a-z' ]*?(?: \d+)?)(?=,|\.| whatever| what | and | please| which| that| under| below| within| in \d|\s*$)/);
  if (from && !/^(the |a |my |any |some |there|here|them|it\b)/.test(from[1])) p.restaurantRef = from[1].trim();
  p.recommend = !!cut(/\b(whatever|anything|what ?ever) (they|you|u) (recommend|suggest|like)s?\b|\b(surprise me|your pick|you (choose|pick|decide)|chef'?s? special|best ?seller|most popular|top rated|recommend(ed)? (something|anything))\b/);

  // --- allergies and "no X" phrases come out before dish words ("no peanuts" is not a peanut order)
  const allergenWords: string[] = [];
  const A = "peanuts?|groundnuts?|tree[- ]?nuts?|nuts?|dairy|milk|lactose|gluten|wheat|soya?|eggs?|shellfish|prawns?|shrimp|crab|cashews?|almonds?";
  for (const re of [
    new RegExp(`\\b(?:allergic to|allergy to|allergies to|avoid|without|no|not|bina|minus|free of|free from|skip(?: the)?)\\s+((?:${A})(?:(?:\\s*(?:,|and|or|aur)\\s*)(?:${A}))*)`, "g"),
    new RegExp(`\\b(${A})[- ]?(?:free|allergy|allergic)\\b`, "g"),
  ]) {
    for (const m of text.matchAll(re)) allergenWords.push(...m[1].split(/\s*(?:,|and|or|aur)\s*/));
    text = text.replace(re, " ");
  }
  p.extraAllergens = normalizeAllergens(allergenWords);

  // --- diet statements
  if (/\bjain\b/.test(text)) p.diet = "jain";
  else if (/\b(i am|i'm|im|pure|strictly|only)\s+(a )?(veg|vegetarian)\b|\bvegetarian\b|\bveg\b(?! (hakka|manchurian|dum|thali))/.test(text)) p.diet = "veg";
  text = text.replace(/\b(i am|i'm|im)\s+(a )?(pure )?(veg|vegetarian|jain)\b|\bvegetarian\b|\bjain\b|\bpure veg\b/g, " ");

  // --- money: "under 300", "below rs 250", "300 ke andar", "budget 400"
  const money =
    cut(/\b(?:under|below|less than|within|upto|up to|at most|max(?:imum)?|not more than|no more than|budget(?: of| is)?|<)\s*(?:rs\.?|inr|rupees)?\s*(\d{2,5})(?!\s*(?:min|mins|minutes))\b(?:\s*(?:rs|rupees|bucks))?/) ??
    cut(/\b(?:rs\.?|inr)?\s*(\d{2,5})\s*(?:rs|rupees|bucks)?\s*(?:ke andar|se kam|tak|or less|max|budget)\b/);
  if (money) p.maxTotal = Number(money[1]);
  if (cut(/\b(cheap|cheapest|sasta|budget friendly|inexpensive|pocket friendly)\b/)) p.cheaper = true;

  // --- time: "in 30 minutes", "within 20 min", "jaldi"
  const eta = cut(/\b(?:in|within|under|arrives? in|delivered in|reach(?:es)? in)?\s*(\d{1,3})\s*(?:min|mins|minutes|minute)\b/);
  if (eta) p.maxEta = Number(eta[1]);
  else if (cut(/\b(asap|quick(ly)?|fast(est)?|jaldi|urgent(ly)?|right now|super fast|in a hurry)\b/)) p.maxEta = 30;

  // --- relative edits
  if (cut(/\b(less|not so|not too|not that|kam|lighter on) (spicy|spice|hot|teekha|tikha)\b|\bmilder\b/)) p.lessSpicy = true;
  if (cut(/\b(cheaper|less expensive|lower price|sasta wala)\b/)) p.cheaper = true;

  // --- taste
  if (cut(/\b(spicy|spiciest|hot and spicy|fiery|teekha|tikha|masaledar|chatpata)\b/)) p.spice = "hot";
  else if (cut(/\b(mild|non[- ]spicy|not spicy|bland|no spice|low spice)\b/)) p.spice = "mild";
  if (cut(/\b(light|lite|halka|not heavy|low[- ]cal(orie)?)\b/)) p.light = true;
  if (cut(/\b(desserts?|sweets?|meetha|mithai|something sweet)\b/)) p.dessert = true;
  const meal = cut(/\b(breakfast|nashta|brunch|lunch|dinner|supper|snacks?|tiffin)\b/);
  if (meal) p.meal = /break|nashta|tiffin/.test(meal[1]) ? "breakfast" : /lunch|brunch/.test(meal[1]) ? "lunch" : /snack/.test(meal[1]) ? "snack" : "dinner";
  for (const [re, name] of CUISINES) if (cut(re)) p.cuisine = name;

  // --- order management
  p.wantsCancelOrder = /\bcancel\b.*\b(order|delivery)\b|\border\b.*\bcancel\b|\bcancel (it|that|this)\b.*\border\b/.test(text) || /^cancel my order/.test(bare);
  p.wantsTrack = !p.wantsCancelOrder && /\b(track|where('?s| is) my (order|food)|order status|status of my order|kab aayega|kahan hai|how long (will|till|until)|has it left)\b/.test(text);
  p.wantsCart = /\b(show|view|see|what'?s in|whats in|check)\b.*\b(cart|basket|bag)\b/.test(text);
  p.wantsClear = /\b(clear|empty|reset)\b.*\b(cart|basket|bag)\b|\bstart over\b/.test(text);
  p.wantsUsual = /\b(my usual|the usual|same as (last time|before)|same again|repeat (my )?(last )?order|order again|reorder|last order again)\b/.test(text);
  p.wantsCheckout = /\b(check ?out|place (it|the order|my order)|preview|final(ise|ize)|order it|confirm (the |my )?order|that'?s all|bas itna)\b/.test(text);
  p.additive = /\b(also|as well|too|add|along with|plus|aur ek|and a|and an|one more thing)\b/.test(text);

  const swap = text.match(/\b(?:swap|replace|change|switch|exchange)\s+(?:the |my |that )?(.+?)\s+(?:for|with|to|into)\s+(.+)$/);
  if (swap && !/^(it|that|this)\b.*\d/.test(swap[1])) p.swap = { from: dishWordsOf(swap[1]).dish, to: swap[2].trim() };
  const remove = !p.swap && text.match(/\b(?:remove|delete|drop|take out|hata do|hatao|no more)\s+(?:the |my |that )?(.+)$/);
  if (remove) p.remove = dishWordsOf(remove[1]).dish;

  // --- quantity
  if (/\b(one more|another one|ek aur|one extra)\b/.test(text)) p.quantityDelta = "more";
  else if (/\bdouble (it|that|the order)\b/.test(text)) p.quantityDelta = "double";
  const quantityPatterns = [
    /\b(?:make (?:it|that|them|this)|change (?:it|that) to|i(?:'ll| will) take)\s*(\d{1,2}|[a-z]+)\b/,
    /\bfor (\d{1,2}|[a-z]+)(?: people| persons| of us)?\b/,
    /\b(\d{1,2}|[a-z]+) (?:plates?|portions?|servings?|pieces?|orders? of|nos?)\b/,
    /\b(\d{1,2})\s*x\b/,
    /\bx\s*(\d{1,2})\b/,
    /(?:^|\s)(\d{1,2})(?=\s+[a-z])/,
    /\b(one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|dozen|ek|teen|chaar|paanch)\b(?=\s+[a-z])/,
    /^\s*(\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)\s*$/,
  ];
  for (const re of quantityPatterns) {
    const m = text.match(re);
    if (!m) continue;
    const n = /^\d+$/.test(m[1]) ? Number(m[1]) : NUMBER_WORDS[m[1]];
    if (n && n >= 1 && n <= 99) {
      p.quantity = n;
      break;
    }
  }
  p.referential =
    !!p.quantityDelta ||
    /\b(make|change) (it|that|them|this)\b/.test(text) ||
    /\b(same|that one|this one|the first one|the second one)\b/.test(text) ||
    (p.quantity != null && /^\s*(\d{1,2}|[a-z]+)( of (them|those|that|it))?\s*$/.test(text));

  const words = dishWordsOf(text.replace(/\b\d+\b/g, " "));
  p.dishWords = p.swap || p.remove ? [] : words.dish;
  p.unknownWords = words.unknown.filter((w) => !/^(rs|under|below|within|order|make|change|swap|replace|remove|add|also|cart|track|cancel|usual|same|again|whatever|recommend|they|free|allergic|without|avoid|not|no|yes)$/.test(w));

  p.hasSignal =
    p.dishWords.length > 0 || !!p.cuisine || p.dessert || p.light || !!p.spice || p.maxTotal != null || p.maxEta != null || p.cheaper ||
    p.extraAllergens.length > 0 || !!p.diet || !!p.restaurantRef || p.recommend;
  return p;
}

/** Suggestions for the current hour in India: the bonus "time of day" nudge. */
export function timeOfDayIdeas(now = new Date()): { slot: string; ideas: string[] } {
  const hour = (now.getUTCHours() + 5 + (now.getUTCMinutes() + 30 >= 60 ? 1 : 0)) % 24;
  if (hour >= 6 && hour < 11) return { slot: "breakfast", ideas: ["idli sambar", "a masala dosa", "aloo paratha"] };
  if (hour >= 11 && hour < 16) return { slot: "lunch", ideas: ["a biryani", "a light millet khichdi", "a veg thali"] };
  if (hour >= 16 && hour < 19) return { slot: "evening snack", ideas: ["pani puri", "pav bhaji", "a kathi roll"] };
  if (hour >= 19 && hour < 23) return { slot: "dinner", ideas: ["butter chicken or kadai paneer", "hakka noodles", "something spicy under ₹300"] };
  return { slot: "late-night", ideas: ["a quick biryani", "fried rice", "a dessert"] };
}
