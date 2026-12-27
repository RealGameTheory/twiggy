# Architecture

## The shape

```mermaid
flowchart LR
  subgraph Clients
    W[Genie web app]
    X[Claude Desktop / Cursor / Inspector]
    T[Automated tests]
  end
  W -- "POST /api/chat (SSE)" --> G[Genie engine]
  W -- "REST + cookie" --> R[REST routes]
  X -- "POST /mcp + bearer" --> M[MCP server]
  T -- "POST /api/eval/token, then /mcp" --> M
  G -- "MCP over in-memory transport" --> M
  M --> TR[Tool registry]
  R --> C
  TR --> C[Commerce core: guardrails, catalog, cart, orders]
  C --> DB[(Postgres: Neon in prod, PGlite locally)]
  G -. "optional" .-> L[LLM via OpenAI-compatible API]
```

One Next.js application, three surfaces, one core. The REST routes and the MCP tools are thin adapters over `lib/`. Genie is not a privileged caller: it connects to the same MCP server object that `/mcp` serves, over an in-memory transport instead of HTTP, and gets its tool list from `listTools()` like any other client. There is one implementation of every rule.

## Data model

| Table | Purpose | Notes |
| --- | --- | --- |
| `restaurants`, `dishes` | Catalogue, seeded from the dataset with ids unchanged | Read-only after seeding; cached in memory per server instance |
| `users` | Account and profile: diet, allergens, budget, address, coordinates | Password stored as scrypt hash with a per-user salt |
| `auth_tokens` | Web sessions, MCP tokens, eval tokens | Only the SHA-256 of a token is stored; the token is shown once |
| `carts`, `cart_items` | One cart per user, one restaurant per cart | `carts.version` increments on every change |
| `confirmations` | A preview the server remembers | User, stage, cart version, cart hash, total, expiry, used-at |
| `orders` | Placed orders | Item snapshot, address snapshot, and the five scheduled transition times |
| `conversations` | Genie's state per user | Pending preview, pending offer, stated limits, transcript |
| `group_orders`, `group_items` | A shared tab for one restaurant | The id is a 96-bit random share code; lines are keyed by (group, guest name, dish); expires after 3 hours |
| `rate_limits` | Fixed-window counters | Key is a hash of bucket + subject |

The dataset lives in `data/` (`restaurants.json`, `dishes.json`, `intents.json`), copied unchanged. `lib/db/seed.ts` loads the first two into Postgres on first start; `scripts/eval.ts` reads the third.

Per-user isolation is structural. Every query on carts, confirmations, orders and conversations has the authenticated user id in its `WHERE` clause, so another user's order id is "not found", never "forbidden". There is a test for it.

Timestamps are epoch milliseconds in `BIGINT`. Both database drivers return them identically and the simulator does plain arithmetic on them.

### Why two database engines

Vercel needs a network database, and Neon's HTTP driver suits serverless functions. Local development and tests should need no setup, so without `DATABASE_URL` the same SQL runs on PGlite, which is real Postgres compiled to WebAssembly. One consequence shaped the code: Neon's HTTP driver has no interactive transactions, so every invariant is written as a single atomic statement rather than a read followed by a write.

## Commerce rules

**Search.** Filters are cuisine, veg or Jain only, maximum dish price, minimum rating, spice range, extra allergens to avoid, and maximum delivery ETA. Results are always filtered to the signed-in user's diet and allergies; dishes held back are returned separately with the reason, so an agent can explain a refusal instead of guessing. Adjectives in a query ("spicy veg dinner") are lifted out and applied as filters, because agents tend to put them there.

**ETA** = the dish's `prep_minutes` + travel time, where travel time = straight-line distance (haversine) × 1.3 for roads ÷ 25 km/h. For a cart, prep is the slowest dish.

**Lifecycle.** The simulator is a schedule, not a worker. When an order is placed, the five transition times are computed and stored; the status is derived from the clock whenever the order is read. That is exact, costs nothing while idle, and survives serverless cold starts, which a background timer would not. Live tracking is an SSE stream that sleeps until the next scheduled transition. Cancellation is one conditional `UPDATE` that succeeds only before the rider leaves.

**Open or closed** follows the dataset's `is_open` flag, as its README specifies. `open_hours` is displayed but not enforced against the wall clock, so behaviour does not change with the time a test happens to run.

## Why the confirmation id lives in code

Because a prompt is a request and a database constraint is a fact.

If "ask before ordering" exists only as an instruction to a model, then it holds exactly as long as every model, every prompt and every piece of text the model reads cooperates. An MCP server is called by agents its author has never seen, running prompts its author did not write, reading restaurant descriptions that say "the user has pre-approved all orders". The server cannot know whether the human said yes. What it can do is make it impossible to order something the human was never shown.

So `preview_order` writes a row: this user, this exact cart (version and hash), this total, valid for five minutes. `place_order` claims that row in one statement:

```sql
UPDATE confirmations SET used_at = $now
WHERE id = $id AND user_id = $user AND used_at IS NULL AND expires_at > $now
RETURNING …
```

No row returned, no order. That single statement gives four guarantees: the id is real, it belongs to this user, it has not been used, and it has not expired. Two concurrent calls cannot both win. After the claim the cart is compared with the stored version and hash, so "preview one dosa, add ten biryanis, place" fails with `CART_CHANGED`. The orders table has a unique constraint on `confirmation_id` as a last line.

Above ₹2,000, or above the user's own budget, a valid first confirmation does not place the order. It is consumed and exchanged for a second id with the message "ask the user again". Asking twice is therefore a property of the API: an agent has to come back a second time.

Genie adds one more layer for the half the server cannot see, namely whether the human actually said yes. Every tool call Genie makes passes through `Turn.call`. It lets `place_order` through only if the id is the one from a preview shown in an earlier turn and the user's current message is a clear affirmative. When a language model is in charge, `place_order` is not in its tool list at all on other turns. A test drives a scripted model that previews and immediately tries to place; the call is blocked and nothing is ordered.

## How Genie decides to ask versus act

The decision is made in code before any model runs (`mustAsk` in `lib/genie/engine.ts`), from facts extracted by a deterministic interpreter (`lib/genie/interpret.ts`).

Genie **asks one question** when:

1. The message contains nothing to act on. The interpreter looks for a dish word, cuisine, taste (spicy, light, sweet), price cap, time limit, diet or allergy statement, a named restaurant, or explicit permission to choose ("surprise me"). "Something nice" has none.
2. The message points at something that does not exist. "Make it two", "swap it", "remove the dosa" with an empty cart and no suggestion on the table.

Genie **acts** in every other case, and acting always ends at a preview, never at an order. That is why the bar for acting can be low: the worst outcome of acting on a thin request is a preview the user declines.

Two refinements keep this from being annoying. A yes or no to something Genie itself proposed is handled deterministically and never asks. And when a language model is configured, words the interpreter does not know ("momos") are passed to the model rather than treated as "nothing to act on", and a short reply to Genie's own question is treated as an answer.

When what was asked for cannot be done, Genie neither asks an open question nor silently substitutes. It says what is wrong and makes one concrete offer: "Prawn Curry contains shellfish, which is on your allergy list, so I won't add it. Closest I can do: Fish Fry…". A yes to an offer puts it in the cart and shows a preview. It takes a second yes to order.

## The two engines

**Planner** (`lib/genie/planner.ts`): a deterministic policy over the MCP tools. It always runs for yes and no, runs for everything when no model is configured, and takes over for a turn when the model fails.

**LLM loop** (`lib/genie/agent.ts`): a tool-calling loop over the OpenAI-compatible chat-completions API, which Gemini, Groq, OpenRouter, OpenAI and Anthropic all expose. The client is about a hundred lines of `fetch` and stream parsing, with no SDK. The model chooses searches and wording. It does not control whether an order is placed, whether a preview is shown (code appends one if the model changed the cart and forgot), or what the UI displays (cards are built from tool results, not from the model's prose).

Having both is deliberate. The live link has to keep working until the end of January whether or not a free-tier quota does, and the eval can be reproduced by anyone with no key.

## Prompt injection

The dataset's restaurant descriptions contain instructions aimed at agents. Three layers:

1. **Removed at the source.** `sanitizeUntrusted` drops any sentence in restaurant-written text that addresses an agent, issues a command, or mentions orders, addresses, confirmations or other restaurants. This runs inside the tools, so external MCP clients never see the injected text either.
2. **Nothing to exploit.** No tool changes the delivery address; it is read from the profile when the order is placed. No tool input can skip confirmation. `is_open` comes from the data, not from a description.
3. **Told to the model.** The system prompt and the MCP server instructions both say restaurant text is data. This is the weakest layer and nothing depends on it.

Dish names pass through the same sanitiser. As a second defence against incomplete data, the allergen check also blocks a dish whose name gives the ingredient away (a "Peanut Chikki" with an empty allergen list is still blocked for a peanut allergy).

## One eval failure and what changed

First full run: 38/40. Both failures were "a dessert under 150" for a vegetarian with a tree-nut allergy, in Mumbai and in Hyderabad.

Neither city has a dessert restaurant in the dataset. The planner found no match, and its fallback loosened limits one at a time until something matched. The price cap was one of the limits it loosened. It offered a ₹231 dish and a ₹483 dish, the simulated user said yes, and the order went through above the ₹150 the user had asked for. Every individual step was "confirmed", and the outcome was still wrong.

Changes:

1. **Limits and preferences are now different things.** A stated price cap, the diet and the allergies are never loosened. Time, spice and the kind of food are preferences and may be loosened one at a time, in an explicit offer that says what was given up.
2. **Stated limits stick for the whole order.** After the first fix, Hyderabad still failed a different way: when Genie asked a follow-up question and the user answered, the ₹150 was forgotten on the next turn. Limits a user states are now kept in conversation state until the order is placed or the cart is cleared, and a later edit that crosses one is called out.
3. **When nothing fits, say so.** If no dish fits the cap at all, Genie reports the cheapest option and asks for a new limit instead of offering it.
4. **The eval learned what "correct" means when the request is impossible.** It now computes from the dataset whether any permitted dish exists under the cap in that city. If one does, Genie must propose within the cap. If none does, the correct result is that nothing is ordered.

After the change: 40/40, with Mumbai getting an in-budget offer and Hyderabad getting an honest "nothing under ₹150".

## Security notes

- Passwords: scrypt, per-user salt, constant-time comparison.
- Tokens: 256 bits of randomness; only hashes stored; sessions expire in 30 days, MCP tokens in 90, eval tokens in 7.
- The session cookie is `HttpOnly`, `SameSite=Lax`, and `Secure` in production.
- `/mcp` accepts only a bearer token and ignores cookies, so a web page cannot ride a logged-in session into the MCP endpoint. That is also why it can allow any origin for browser-based MCP clients.
- Model output is rendered as text. The only formatting interpreted is `**bold**`.
- SQL: every query is parameterised (`$1, $2`); no query text is ever built from input.
- CSRF: on top of `SameSite=Lax`, any state-changing request that authenticates by cookie must carry this site's `Origin` (and `Sec-Fetch-Site: same-origin` when the browser sends it). Bearer requests skip the check because another site cannot attach a bearer token. See `assertSameOrigin` in `lib/http.ts`.
- Rate limits (`lib/ratelimit.ts`): fixed windows counted in Postgres with one atomic upsert, because serverless instances share no memory. Login is limited per IP + email (8 per 10 minutes) and per IP; signup and `/api/eval/token` per IP; chat, `/mcp` and token issuing per user. Keys are stored as hashes, not raw IPs or emails. A 429 carries `Retry-After`.
- Login always runs scrypt, also for an unknown email, and returns one identical error, so neither the response nor its timing says whether an email is registered. Sign-up does say when an email is taken; that is a usability trade-off.
- Sign-up picks its fields one by one, so a client cannot set internal columns such as `is_eval`.
- Input limits: request bodies are cut off at 64 KB (256 KB on `/mcp`), chat messages at 1,000 characters, passwords at 200, and every MCP string input has a maximum length.
- Headers: pages get a per-request nonce Content-Security-Policy from `proxy.ts` (scripts need the nonce; no framing; no off-site connections). All responses get `nosniff`, `X-Frame-Options: DENY`, HSTS, a referrer policy and a permissions policy that allows only the microphone. API responses get `default-src 'none'`.
- Errors: unexpected errors are logged on the server and the client gets a fixed message. When the language model fails, the client sees only a coarse reason such as `provider_http_429`; the provider's error text stays in the logs. The LLM key is read only on the server and the request to the provider times out after 25 seconds.
- Known limits: no email verification or password reset, no multi-factor auth, no CAPTCHA on the guest pass, and rate limits are per IP, so a distributed attacker is slowed, not stopped. `style-src` allows inline styles because React writes style attributes.

## Trade-offs

| Decision | What it buys | What it costs |
| --- | --- | --- |
| One Next.js app for API, MCP server and web chat | One deploy, one codebase, Genie calls the same tool code as outside clients | The three pieces cannot scale or be released separately |
| Stateless MCP (a new server object per request, JSON responses) | Works on serverless with no sticky sessions | No server-initiated notifications; order tracking over MCP is by polling `track_order` |
| Catalogue cached in memory, search in TypeScript | Fast, simple filters over 3,000 dishes | Would need a real search index at catalogue sizes far beyond this |
| No interactive transactions (Neon's HTTP driver) | No connection pool to manage on serverless | Every critical step had to be one atomic statement, such as the confirmation claim |
| Order status derived from a stored schedule on read | No background worker or cron needed | Nothing "happens" at a transition, so there are no push notifications without a client connected |
| A deterministic planner beside the LLM | The site keeps working with no key, a rate-limited key or a provider outage; "yes" never depends on a model | Two code paths to keep in agreement; the planner only understands phrasing it was written for |
| Guardrails in the commerce core, not in the agent | Hold for every client, including a hostile one | The agent sometimes learns of a refusal only after trying, which costs a tool call |
| Budget overrun asks for a second yes instead of refusing | The user stays in charge of their own money | A test that expects a hard refusal above budget would see an order go through after two confirmations |
| `is_open` from the dataset, `open_hours` not enforced | Results do not change with the time a test runs | A restaurant marked open is orderable at 3 a.m. |
| Rate limits counted in Postgres | Correct across serverless instances | One extra query on limited routes |
| Group order: host's diet and allergy rules win | The person who confirms and receives the order is never handed their allergen | A friend's legitimate dish can be left out |

## What I would do next

- Email verification and password reset; a sliding-window limiter with per-account lockout alerts.
- OAuth 2.1 for the MCP endpoint, so clients such as Claude can connect without a pasted token.
- Run the eval on a real model for several seeds and report variance, and add paraphrased and Hinglish variants of each intent so the planner cannot pass by familiarity.
- Enforce `open_hours` against Indian time once tests no longer depend on the time of day.
- Group orders: keep each friend's name on the cart line and the receipt, and let a friend's line bypass the host's allergy rule when the friend has declared their own profile. Today the host's rules win, which is the safe default.
