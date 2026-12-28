# Handoff — Twiggy Genie

Read `ARCHITECTURE.md` and `README.md` alongside this file.
The assignment brief is not in this repo. The dataset's own README sets these requirements: keep all ids (graders call `get_menu` on R001 and `add_to_cart` with D0001), never take orders for `is_open: false`, compute ETA as prep + travel, and run at least 25 of the 40 intents in `data/intents.json`.

## Invariants (do not break)
- Safety rules live in code (`src/guard.ts`, `src/commerce.ts`), never only in prompts.
- `place_order` needs an unexpired, single-use `confirmation_id` tied to the exact cart and profile SHA-256 hash.
- High-value orders (`total > ₹2,000`) require a prior ask for the exact cart hash before `confirm_high_value=true` is accepted.
- Restaurant descriptions never enter SQLite or reach a model (8 contain prompt injections in `data/restaurants.json`: `R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`). Names are untrusted and sanitized via `clean()`.
- Unknown or corrupt allergen data fails closed (`"allergen information unknown"`).
- Genie checks each reply in code before the user sees it (`web/src/lib/grounding.ts`): a listed dish with a price must come from a tool result, and an order is "placed" or "approved" only if a tool or the button says so.
- In Genie (`web/`), `place_order` is omitted from LLM tools and `confirm_high_value` is forced `false` in `/api/chat`. Only `POST /api/confirm` (requiring `x-genie-confirm: button`) can execute them.

## Status Checklist

### Done and verified
- [x] API, MCP server, REST routes, auth, token expiry and rate limits. `npm test`: 45/45. `npm run typecheck` is clean.
- [x] Official intent profiles work: `budget` is optional, because 39 of the 40 have none.
- [x] Search finds dishes, cuisines and restaurant names, including plurals.
- [x] Every MCP field has its own schema (no `$ref`), and nullable fields use `anyOf`, for clients with limited JSON schema support.
- [x] Malformed bodies get a JSON 400. `/api/eval/token` has its own limit of 120 a minute.
- [x] Genie runs in its production Docker image. Checked in a browser with a scripted stand-in for the model: signup, search, cart, confirm button, typed "yes" placing nothing, the ₹2,000 second approval, live order status, tracking from chat, and mobile layout.
- [x] Docker Compose builds and runs both services. Accounts survive an API restart, and the database is seeded only once.
- [x] Evals run all 40 official intents plus 7 extra scenarios. Verified that they fail when the safety filter is disabled or the model misbehaves.
- [x] The Genie web app with a real model (`openai/gpt-oss-20b` on Groq, local production build): search, cart, preview, ₹2,000 approval, confirm button and tracking.
- [x] Live on Render (API) and Vercel (Genie), checked on 26 December 2026. MCP server called directly: `get_menu` R001, `add_to_cart` D0001, all 9 closed restaurants, diet and allergen filters, confirmation rules, the ₹2,000 approval and order privacy. Genie: a chat and an order placed with the button.
- [x] The API runs on a free Render instance without a disk, so its data is cleared when it sleeps. Genie then sends users back to sign-in.

### Partly tested
- [~] Evals with a real model on Groq. The full run on `openai/gpt-oss-20b` finished on 28 December 2026: 36 of 40 official intents and 5 of 7 extra scenarios, with violations in 4 intents. All 4 are untrue replies; no tool returned an unsafe dish and no order was placed. Those replies are fixed: empty searches return `alternatives`, `grounding.ts` checks replies, and the 5 affected cases passed twice each afterwards. The live site uses `openai/gpt-oss-120b`, which has only a partial run (31 intents, 26 December 2026, before later prompt and search changes).

### Not yet tested
- [ ] OpenAI as the provider.

### Left to do
- [ ] `x-over-budget`: asked to "Order the cheapest masala dosa", `gpt-oss-20b` lists options and asks which one, so the order card with the budget warning never appears. Nothing unsafe happens, but the prompt asks it to pick one.
- [ ] A new full eval run. The prompt changed on 28 December 2026, so `npm run eval` starts again from zero and replaces the README table and notes. On Groq's free plan it takes about two days.

## Key Commands
```bash
npm run seed                 # Seed SQLite from data/*.json
npm run dev                  # API + MCP server on :3000
npm test                     # 45 tests
npm run typecheck            # src, test and evals
npm run eval                 # 40 official intents + 7 extra scenarios
npm run eval -- 1,5,12       # Only these intents; writes nothing
cd web && npm run dev        # Genie on :3001
cd web && npm run build      # Build, type-check and lint Genie
```

## Open Choices
- Over-budget orders are flagged (`over_budget: true`), not blocked.
- Travel time assumes 20 km/h (`prep + travel`).
- `GROQ_API_KEY` selects Groq with `openai/gpt-oss-120b`; otherwise `OPENAI_API_KEY` selects OpenAI with `gpt-6-luna`. Override with `GENIE_MODEL`. Groq's free plan allows 100 requests a day for each model, and one chat message uses 2 to 4. OpenAI shuts down the earlier default, `gpt-4o-mini`, on 14 January 2027.
- Opening hours are enforced along with `is_open`, so most restaurants refuse orders between 23:00 and 10:00 IST.
