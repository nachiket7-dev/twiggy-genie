# Twiggy Genie — Architecture

Twiggy Genie is a dietary-safe food ordering platform and AI assistant. Safety rules live strictly in server-side code (`guard.ts`, `commerce.ts`, and Genie's API routes), never only in prompts.

## Overview

```mermaid
flowchart LR
  Browser["Browser (Genie UI)"]
  Next["Next.js App (web/, :3001)"]
  Chat["POST /api/chat (AI SDK streamText)"]
  Confirm["POST /api/confirm (x-genie-confirm: button)"]
  Api["Express + MCP Server (:3000)"]
  Mcp["POST /mcp (8 MCP tools)"]
  Rest["REST /api/*"]
  Commerce["commerce.ts + guard.ts + auth.ts"]
  Db["SQLite (twiggy.db)"]

  Browser -->|"HttpOnly cookie"| Next
  Next --> Chat
  Next --> Confirm
  Chat -->|"MCP only (no place_order, confirm_high_value=false)"| Mcp
  Confirm -->|"place_order / confirm_high_value=true"| Mcp
  Browser -->|"Direct REST (optional)"| Rest
  Mcp --> Commerce
  Rest --> Commerce
  Commerce --> Db
```

## Non-Negotiable Invariants

| Invariant | Where enforced |
| --- | --- |
| Safety rules live in code, never only in prompts | `src/guard.ts` (`violation`, `clean`), `src/commerce.ts` (`check`, `validated`, `preview`, `place`) |
| `place_order` requires an unexpired, single-use confirmation ID tied to the exact cart and profile hash | `src/commerce.ts` (`confirmations` table, atomic `UPDATE ... WHERE used=0 AND expires>?`, SHA-256 hash of `[cart, profile]`) |
| High-value orders (`total > ₹2,000`) require a prior ask for the exact cart hash before `confirm_high_value=true` is accepted | `src/commerce.ts` (`high_value_asks` table) |
| Restaurant descriptions never enter the DB or reach a model. 8 of the 120 contain prompt injections (R007, R023, R041, R058, R077, R096, R111, R118) | `src/seed.ts` (drops `description`); `restaurants` table has no `description` column |
| Restaurant and dish names are untrusted data | `src/guard.ts` (`clean()` strips control chars/`<>{}[]\`` and caps at 60 chars) |
| Unknown or corrupt allergen data fails closed | `src/guard.ts` (`null`, invalid JSON, or non-array allergens return `"allergen information unknown"`) |
| Genie does not list invented dishes, or say an order was placed or approved when it was not | `web/src/lib/grounding.ts` checks each reply against the tool results. A bad reply is rewritten once, then replaced with a plain one built from real data |
| Orders can only be placed after explicit human button click in Genie | `web/src/lib/mcp.ts` omits `place_order` and forces `confirm_high_value=false`; `web/src/app/api/confirm/route.ts` requires `x-genie-confirm: button` |

## Backend (`src/`)

- **`db.ts`**: Node `node:sqlite` (`DatabaseSync`) schema for `restaurants`, `dishes`, `users`, `tokens` (with `expires` migration), `cart_items`, `confirmations`, `high_value_asks`, and `orders`.
- **`seed.ts`**: Reads `data/restaurants.json` (120 rows) and `data/dishes.json` (3,000 rows), validates `open_hours`, `veg_type`, and `spice_level` (`0`–`5`), parses `open_hours` into `open_from`/`open_to` (supporting overnight ranges like `18:00-02:00`), drops `description`, and preserves `null` allergens.
- **`guard.ts`**:
  - `canon()`: normalizes allergen aliases (`groundnut` → `peanut`, `milk`/`lactose` → `dairy`, `wheat` → `gluten`, `cashew`/`almond`/`walnut`/`pistachio`/`hazelnut` → `treenut`, `soya`/`soybean` → `soy`, `prawn`/`shrimp`/`crab`/`lobster` → `shellfish`).
  - `violation(profile, dish)`: enforces `veg`, `jain`, `eggetarian`, and `nonveg` rules plus allergen checks, failing closed on missing/corrupt allergen data.
  - `clean(name)`: sanitizes untrusted names and truncates to 60 characters.
- **`auth.ts`**: `scrypt` password hashing with per-user random salt and `timingSafeEqual`; SHA-256 hashed bearer tokens with configurable expiry (`TOKEN_TTL_MS`, default 7 days); expired tokens are deleted on lookup; `profileSchema` / `profilePatchSchema` validation via Zod.
- **`commerce.ts`**: Shared business logic reused by both REST and MCP:
  - Opening-hours check in `Asia/Kolkata` timezone (handles overnight windows).
  - Haversine ETA calculation assuming ~20 km/h (`prep + travel`), from the profile's `lat`/`lng`, or the average position of the city's restaurants when those are not set.
  - Search matches every query word against dish name and cuisine. A query of two or more words can also name a restaurant; a single word cannot, so "dosa" does not return a dessert shop called "Dosa Junction 7". The words `jain`, `vegetarian`, `spicy` and `mild` filter on those properties.
  - When a search finds nothing, `search_restaurants` returns a `note` with the real reason (matches hidden as unsafe, or none in the city) and the cuisines available, plus `alternatives`: up to three real dishes that are safe, open and within the same price, time and spice limits. The model then has no gap to fill with invented ones.
  - Single-restaurant cart constraint, absolute `qty` (`0` removes).
  - `preview()` flags `over_budget` when the profile has a budget (does not block) and gates `total > ₹2,000`.
  - `place()` re-validates cart, diet, allergens, city, open status, and confirmation atomically inside `BEGIN IMMEDIATE`.
  - Order simulator advances statuses (`PLACED` → `ACCEPTED` → `PREPARING` → `OUT_FOR_DELIVERY` → `DELIVERED`) on a timer.
- **`mcp.ts`**: Registers 8 MCP tools over Streamable HTTP (`/mcp`): `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.
- **`server.ts`**: Express server with `createRateLimiter` (in-memory fixed window, default 30 per minute on `/api/signup` and `/api/login`, and separately 120 per minute on `/api/eval/token`), `requireAuth` middleware, JSON errors for malformed bodies, and exported `app` for integration tests.

### REST Endpoints

| Route | Auth | Purpose |
| --- | --- | --- |
| `POST /api/signup`, `POST /api/login`, `POST /api/eval/token` | Rate-limited | Account creation & bearer token issuance |
| `GET/PUT/PATCH /api/profile` | Bearer | Read/update profile (invalidates prior confirmations) |
| `GET /api/restaurants` | Bearer | Search with `query`, `cuisine`, `veg_only`, `max_price`, `min_rating`, `max_eta_min`, `min_spice`, `max_spice` |
| `GET /api/restaurants/:id/menu` | Bearer | Per-user safe menu for one restaurant |
| `GET /api/cart`, `DELETE /api/cart` | Bearer | Read or clear cart |
| `PUT/DELETE /api/cart/items/:dishId` | Bearer | Set item quantity or remove |
| `POST /api/orders/preview` | Bearer | Preview cart & mint confirmation ID (or high-value gate) |
| `POST /api/orders` | Bearer | Place order with valid `confirmation_id` |
| `GET /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel` | Bearer | List, track, or cancel own orders |
| `POST /mcp` | Bearer | Streamable HTTP MCP server |

## Genie Web Client (`web/`)

- **Next.js 15 App Router + Vercel AI SDK v5**, running on `:3001` against `TWIGGY_API_URL` (default `http://localhost:3000`).
- Stores the bearer token in an `HttpOnly`, `SameSite=Lax` cookie (`twiggy_token`) set by `/api/auth/login` and `/api/auth/signup`.
- **`lib/agent.ts`**: The model, system prompt and step limit, shared by `/api/chat` and `evals/run.ts` so evals measure what users get. Each step is fetched whole instead of streamed word by word, so a reply can be checked first.
- **`lib/grounding.ts`**: The reply check. It covers list entries that show a price, which is how the prompt asks for dishes to be listed. A dish named only in a sentence, or without a price, is not checked; it still cannot be ordered, because `add_to_cart` needs a real, safe dish id.
- **`/api/chat`**: Uses `loadChatToolsFromMcp` as its **only** source of tools, limits each user to `CHAT_RATE_LIMIT` messages a minute, streaming responses via `streamText` + `toUIMessageStreamResponse()`. `place_order` is stripped from the tool map, and `preview_order` strips and forces `confirm_high_value: false`.
- **`/api/confirm`**: Button-gated endpoint requiring `x-genie-confirm: button`. The only path allowed to call `place_order` or `preview_order({ confirm_high_value: true })`.
- **`/api/cart`**: Backs the live cart panel via `/mcp` (`view_cart` and `add_to_cart`).
- **`/api/orders/[id]`**: Read-only order status through `track_order`, polled by the order card.
- **UI**: `AuthView` (signup/login + profile setup) and `GenieApp` (streaming chat, expandable tool trace cards, confirm cards for high-value and order placement, live cart panel with budget bar and order status).

## Tests & Evaluations

- `npm test` runs Node's built-in test runner over:
  - `test/guard.test.ts` — core allergen/diet/unknown checks.
  - `test/dataset.test.ts` — the real dataset over MCP, as graders use it: R001 and D0001, all 40 intent profiles, search by dish, cuisine and restaurant, closed restaurants, and all 8 injected descriptions.
  - `test/genie.test.ts` — the chat model never gets `place_order` and cannot set `confirm_high_value`; null arguments are dropped; malformed tool calls from Groq are retried twice; replies with invented dishes or false order claims never reach the user, tested with real replies from a failed eval run.
  - `test/rest.test.ts` — signup/login validation, REST routes with all filters, and per-user isolation.
  - `test/security.test.ts` — allergen alias traps, diet rules, corrupt/null allergens, budget flagging & ₹2,000 two-step gate, confirmation expiry/reuse/drift, closed restaurants (including closing mid-checkout), name sanitization & dropped descriptions, token expiry, and rate limiting (`429`).
- `npm run eval` runs `evals/run.ts`: the 40 official intents in `data/intents.json`, graded on their `expect` fields, plus 7 multi-turn and adversarial scenarios. Safety is checked against the raw dataset, not `guard.ts`, so a bug in the filter shows up as a violation. It writes success, violations, tool calls, latency, cost and full transcripts to `evals/results.json`, and resumes after a provider's daily limit. Requires `GROQ_API_KEY` or `OPENAI_API_KEY`.

## Live Deployment

```mermaid
flowchart LR
  User["Browser"] -->|HTTPS| Genie["Genie on Vercel (Singapore)"]
  Genie -->|"HTTPS, user's bearer token"| Api["API + MCP server on Render (Docker)"]
  Genie -->|HTTPS| Groq["Groq (openai/gpt-oss-120b)"]
  Client["Any MCP client"] -->|"HTTPS, bearer token"| Api
  Api --> Db["SQLite inside the container"]
```

- **Genie on Vercel** is built from `web/`. `web/vercel.json` sets its region. The Groq key exists only here, on the server side; the API never calls a model.
- **The API on Render** is built from the root `Dockerfile`, which seeds the database when it is empty.
- **No disk on the free instance.** It sleeps after 15 idle minutes, and accounts, tokens, carts and orders are lost when it sleeps or restarts. `render.yaml` describes the paid setup with a disk that keeps them.
- **Lost sessions.** When the API answers 401, Genie's routes pass it on and the UI returns to sign-in with an explanation (`isSignedOut` in `web/src/lib/mcp.ts`, `sessionFetch` in `GenieApp.tsx`).
- **Slow starts.** Opening Genie signed out calls the API's `/health` in the background, so the API starts waking while the visitor fills in the form.
- **MCP address.** The sign-in page shows it, but only when it is a public `https` address.

## Deployment Notes

- SQLite (`DB_PATH`, default `twiggy.db`) needs a persistent volume to keep data across restarts, or migration to Postgres for multi-instance deployments. The live demo runs without one; see above.
- Rate limiting is in-memory per process and keyed on the connecting IP, so clients behind one proxy (such as Render's) share a limit; Genie's chat limit is also per instance, so on Vercel it is approximate; place behind a shared store (e.g., Redis) or reverse-proxy rate limiter when running multiple replicas.
- Set `NODE_ENV=production` so Genie's session cookie uses `Secure`, and configure the variables listed in [README.md](README.md#environment-variables).
