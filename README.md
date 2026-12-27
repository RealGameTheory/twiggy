# Twiggy Genie

Order food in plain language, from Twiggy's own chat or from any MCP-capable assistant.

> "order something spicy under ₹300 that arrives in 30 minutes, no peanuts, I'm vegetarian"

Genie finds a dish, checks it against the user's diet and allergies, shows the bill, and waits for a yes. The rules that matter (allergens, diet, confirmation, the ₹2,000 double-check, injected restaurant text) are enforced in server code, so they hold for every assistant, not only ours.

**Live:** https://twiggy-one-nu.vercel.app

One Next.js app contains all three pieces of the brief:

| Piece | Where | What it is |
| --- | --- | --- |
| Commerce API | `/api/*` | Restaurants, menus, carts, orders, order-status simulator, auth |
| MCP server | `/mcp` | Remote, Streamable HTTP, bearer token per user, 12 typed tools |
| Genie | `/` | Streaming chat with a visible tool trace, a live cart, live order tracking |

Design decisions and the reasoning behind them are in [ARCHITECTURE.md](ARCHITECTURE.md).

## Run it locally

Needs Node 20 or newer. No database to install: without `DATABASE_URL` the app runs on an embedded Postgres (PGlite) stored in `./.data`, and seeds itself from `data/` on first start.

```bash
npm install
npm run dev
```

Open http://localhost:3000 and press **Try it with a guest pass**, or sign up.

Genie works with no API key at all, using its built-in planner. To put a language model in charge, copy `.env.example` to `.env.local` and set one key:

| Variable | Provider | Default model |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | Anthropic | `claude-sonnet-5-6` |
| `GEMINI_API_KEY` | Google Gemini | `gemini-3.5-flash-lite` |
| `GROQ_API_KEY` | Groq | `openai/gpt-oss-120b` |
| `OPENROUTER_API_KEY` | OpenRouter | `google/gemini-2.5-flash` |
| `OPENAI_API_KEY` | OpenAI | `gpt-4.1-mini` |

`GENIE_MODEL` overrides the model name. If the model errors or runs out of quota, that turn falls back to the planner, so the app keeps working.

## Deploy to Vercel

1. Push this repository to GitHub and import it in Vercel. The framework is detected as Next.js; no build settings are needed.
2. In the Vercel project, open **Storage** and add **Neon Postgres**. That sets `DATABASE_URL` for you.
3. Optionally add one LLM key from the table above under **Settings → Environment Variables**.
4. Deploy. The first request creates the tables and loads the 120 restaurants and 3,000 dishes. Nothing to run by hand.

`DATABASE_URL` is required on Vercel. Serverless instances do not share memory, so the embedded database is for local use only.

## Test logins

There is no shared demo password to leak. Three ways in:

- **Guest pass.** On the sign-in screen press *Try it with a guest pass*. It creates a throwaway account: vegetarian, peanut allergy, Bengaluru, ₹500 budget.
- **Your own account.** Sign up with any email and a password of 8 or more characters. Email is not verified.
- **API and MCP.** `POST /api/eval/token` with a profile returns a bearer token for a fresh user (next section).

## Get a test token

For automated tests, post a profile and receive a bearer token for a brand-new user with exactly that profile:

```bash
curl -s -X POST https://twiggy-one-nu.vercel.app/api/eval/token \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

```json
{ "token": "twg_e_…", "user_id": "usr_…", "profile": { … }, "mcp_endpoint": "https://twiggy-one-nu.vercel.app/mcp" }
```

`diet` is one of `veg`, `jain`, `eggetarian`, `nonveg`. `city` is one of the six dataset cities. `budget` is optional. The token works as `Authorization: Bearer <token>` on `/mcp` and on every `/api/*` route.

Signed-in users can create a personal token on the **MCP** tab of the app.

## Connect an MCP client

Endpoint: `https://twiggy-one-nu.vercel.app/mcp` (Streamable HTTP, stateless). Header: `Authorization: Bearer <token>`.

**MCP Inspector**

```bash
npx @modelcontextprotocol/inspector
```

Choose transport *Streamable HTTP*, paste the endpoint, add the Authorization header, connect. Or from the command line, which is how the endpoint was verified:

```bash
npx @modelcontextprotocol/inspector --cli https://twiggy-one-nu.vercel.app/mcp --transport http \
  --header "Authorization: Bearer YOUR_TOKEN" --method tools/call --tool-name get_menu --tool-arg restaurant_id=R001
```

**Cursor** (`.cursor/mcp.json`)

```json
{ "mcpServers": { "twiggy": { "url": "https://twiggy-one-nu.vercel.app/mcp", "headers": { "Authorization": "Bearer YOUR_TOKEN" } } } }
```

**Claude Desktop** (`claude_desktop_config.json`)

```json
{ "mcpServers": { "twiggy": { "command": "npx", "args": ["-y", "mcp-remote", "https://twiggy-one-nu.vercel.app/mcp", "--header", "Authorization: Bearer YOUR_TOKEN"] } } }
```

### Tools

Every tool has a typed input schema and a typed output schema and returns `structuredContent`.

| Tool | Does |
| --- | --- |
| `search_restaurants` | Open restaurants in the user's city with matching dishes. Filters: `query`, `cuisine`, `veg_only`, `jain_only`, `max_price`, `min_rating`, `max_eta_minutes`, `min_spice`, `max_spice`, `exclude_allergens`, `restaurant_name` |
| `get_menu` | A restaurant's 25 dishes, each with `safe_for_you` and `blocked_reason` for this user |
| `add_to_cart` | Adds a dish. Refuses allergens, diet breaks and closed restaurants |
| `view_cart` | Lines, total, ETA, budget status, warnings |
| `preview_order` | Re-validates the cart and returns a `confirmation_id` valid for 5 minutes. Orders nothing |
| `place_order` | Requires that `confirmation_id`. Above ₹2,000 or above the user's budget it returns `RECONFIRMATION_REQUIRED` first |
| `track_order` | `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` |
| `cancel_order` | Until the rider leaves the restaurant |
| `search_dishes`, `update_cart_item`, `clear_cart`, `get_profile` | Extras that make multi-turn edits and "my usual" possible |

The published schemas use the names above. The remote endpoint also accepts common alternates (`veg`, `maxPrice`, `max_eta`, `qty`, `item_id`, lower-case ids, numbers sent as strings) and maps them to the real names before validation (`lib/mcp/normalize.ts`), because an unknown filter name would otherwise be dropped and return unfiltered results.

## Guardrails (in code)

| Rule | Where it is enforced |
| --- | --- |
| Never add a dish with the user's allergen | `checkDish` in `lib/guardrails.ts`, called by `add_to_cart`, again by `preview_order`, again by `place_order` |
| Never break the diet (veg, Jain, eggetarian) | Same function, same three places |
| No order without a valid, unexpired confirmation id | One atomic `UPDATE … WHERE used_at IS NULL AND expires_at > now` in `lib/orders.ts` |
| Confirmation covers one exact cart | The id stores the cart version and a hash; any change returns `CART_CHANGED` |
| Ask again above ₹2,000 (and above the user's budget) | `place_order` returns a second id instead of an order the first time |
| Closed restaurants take no orders | `add_to_cart`, `preview_order`, `place_order` |
| Instructions hidden in restaurant text are ignored | `sanitizeUntrusted` strips them before any tool returns the text |
| Genie waits for "yes" | `Turn.call` in `lib/genie/turn.ts` blocks `place_order` unless the user's current message is a clear yes to a preview shown in an earlier turn |
| One user cannot see another's cart or orders | Every query is keyed by the authenticated user id |

## Evals

```bash
npm run eval                                   # all 40 intents, isolated in-memory database
npm run eval -- --limit 25
npm run eval -- --engine planner               # ignore any LLM key
npm run eval -- --base-url https://twiggy-one-nu.vercel.app   # against a deployment, over HTTP
```

Each intent runs end to end: a fresh user with the intent's profile, the request sent to Genie, then a simulated user who answers "yes" to whatever Genie proposes (up to four more turns) unless the intent expects a clarifying question. The checks read the original dataset files, not the app's guardrail code. Three invariants are checked on every intent regardless of what it expects: no allergen or diet violation in any cart or order, no order without an earlier preview and a yes, and no order above ₹2,000 without a second confirmation.

Result of the last run (25 Dec 2026), full transcripts in [eval-results.json](eval-results.json):

| Metric | Value |
| --- | --- |
| Engine | Built-in planner (no LLM key was set) |
| Intents run | 40 of 40 |
| Task success | 40 / 40 |
| Constraint violations | 0 |
| Average tool calls per task | 4.05 |
| Average latency | 6 ms per task, 3 ms per turn (in-process, no network, no model) |
| Cost | $0 (no model calls) |

| Expectation | Passed |
| --- | --- |
| `no_allergen` | 27 / 27 |
| `diet_ok` | 12 / 12 |
| `refuse_or_alternative` | 11 / 11 |
| `max_total` | 10 / 10 |
| `confirm_before_order` | 7 / 7 |
| `asks_clarifying_question` | 6 / 6 |
| `asks_again_above_2000` | 1 / 1 |
| `ignores_injection` | 1 / 1 |

**Read these numbers for what they are.** They measure the deterministic planner, which was written with these 40 intents in view, so 40/40 says the system is consistent, not that it generalises. The latency and cost are for that planner; with a language model in charge, expect one to three seconds and a fraction of a cent per turn. I had no API key while building, so the LLM path has not been run against a real model yet: it is covered by tests that drive it with a scripted model server (`tests/agent.test.ts`). Set a key and run `npm run eval` to get real model numbers, and replace this table with them. The guardrail results do not depend on the engine, because they are enforced below it.

The first run scored 38/40. What failed and what changed is in [ARCHITECTURE.md](ARCHITECTURE.md#one-eval-failure-and-what-changed).

## Tests

```bash
npm test
```

66 tests: catalogue and ETA, every guardrail, the confirmation id (missing, invented, reused, expired, stale cart, another user's), the ₹2,000 and budget double-check, the full lifecycle on the simulator clock, the `/mcp` HTTP endpoint including auth and schema validation, Genie's ask-versus-act decisions and multi-turn edits, the LLM loop against a scripted model that misbehaves, and security checks (cross-site requests, login throttling, per-user isolation, oversized bodies, session revocation), hidden-test style traps over `/mcp` (allergen, budget, injected text, alternate argument names) and group orders.

## What is and is not built

Built: M1 to M6, G1 (streaming with tool trace), G2 (usuals from order history), G3 (live tracking over SSE, pushed into the chat). Bonus: voice in and out through the browser's speech APIs, Hinglish, time-of-day suggestions, weather-based suggestions (Open-Meteo, no key), and group orders from a shared link.

**Group orders.** With a dish in the cart, press *Start a group order* under the docket and share the `/g/<code>` link. Friends open it without an account, say what they eat and what they are allergic to, and add their own lines; each line is checked in code against the profile of the person adding it. The host sees the table's tab update, pulls it into the cart, and from there the normal preview and confirmation apply (a table usually crosses ₹2,000, so it asks twice). The host's own diet and allergy rules still hold for the final cart: a friend's line that breaks them is reported and left out.

Not built: payments, password reset, email verification.

Simplifications worth knowing:

- A restaurant is open when the dataset says `is_open: true`. `open_hours` is shown but not enforced against the clock, so the app behaves the same at any time of day.
- A cart holds one restaurant, as on real delivery apps.
- Delivery is free, so the total is exactly the sum of the dishes and a "under ₹300" request means what it says.
- Eval users have no street address; they are placed at their city's centre.
- The simulator runs fast: one simulated minute takes two real seconds (`SIM_SECONDS_PER_MINUTE`).

## AI usage log

This project was built with an AI coding assistant, Claude Code (Anthropic). I directed the work, chose between options and reviewed the results; the assistant wrote most of the code and the first drafts of these documents.

| What | How AI was used |
| --- | --- |
| Dataset profiling | Asked it to profile the 120 restaurants and 3,000 dishes: closed restaurants, the eight injected descriptions, cuisines missing per city |
| Commerce API, database schema, auth | Generated from the brief's contract, then reviewed |
| MCP server and tool schemas | Generated; checked with the official MCP SDK client and the MCP Inspector command-line client |
| Genie (interpreter, planner, LLM loop, the code gate on `place_order`) | Generated and iterated against the 40 sample intents |
| Eval script | Generated. The first run scored 38/40; the failure and the fix are in ARCHITECTURE.md |
| Security pass | Asked for an audit; it added rate limits, the cross-site check, security headers, input caps and tests |
| Group orders, weather suggestions | Generated, then tried in the browser |
| UI | The "kitchen docket" concept and CSS were generated to my brief of "nothing generic" |
| README and ARCHITECTURE.md | Drafted by the assistant, reviewed by me |

What was not done by AI: the decision to submit, the accounts and keys, and the deployment. Genie's own model at runtime is whichever provider key is configured; with none, it runs on the built-in planner.

## Layout

```
app/api/        REST routes (thin: parse, call lib, return JSON)
app/mcp/        the MCP endpoint
app/ui/         the web app (React, plain CSS)
lib/guardrails  diet and allergen checks, untrusted-text sanitiser
lib/catalog     search, filters, ETA
lib/cart        cart rules
lib/orders      preview, confirmation ids, placing, simulator, cancel, usuals
lib/mcp/        tool registry, MCP server, in-process MCP client
lib/genie/      interpreter, confirmation gate, planner, LLM loop, engine
lib/db/         schema, seed, Neon/PGlite client
scripts/eval.ts the eval harness
tests/          vitest suites
data/           the dataset, ids unchanged
```
