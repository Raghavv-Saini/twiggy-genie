# Walkthrough Preparation

## 3-Line Submission Summary

Twiggy Genie is a full-stack TypeScript food-ordering app uniting a Commerce REST API, stateless Streamable HTTP MCP server (/mcp), and Gemini-backed chat UI (G1) on Neon Postgres.
All guardrails—diet, allergens, closed restaurants, >INR 2,000 and budget gates, omitted raw descriptions, and single-use Postgres confirmation_id + cart_snapshot_hash + 2-turn gate—are enforced in code.
Evaluated across 40 intents plus 10 traps (including multi-turn edit/confirm): 29/40 (72.5%) under hardened assertions, 10/10 traps, and 0 constraint violations after 429/503 retry + Turn-2 fixes.

Character count: **585 / 600** characters (including single newlines between the 3 lines; verified with Node).

---

## Walkthrough Talking Points

### 1. Why `confirmation_id`, `cart_snapshot_hash`, and the 2-Turn Gate Live in Code and Postgres

- **Problem with prompt-only safety:** Prompt instructions can be bypassed by hallucinations or prompt injections hidden in restaurant data.
- **Server-issued confirmation token:** `preview_order` writes a row to `order_confirmations` in Neon Postgres bound to `(user_id, cart_snapshot_hash)` with a 10-minute TTL.
- **Atomic single-use validation:** `place_order` locks the row (`FOR UPDATE`), checks `used_at IS NULL` before `CART_EMPTY` (so replays return `CONFIRMATION_ALREADY_USED` with the existing `order_id`), verifies the recomputed cart hash (returning `CART_CHANGED` on edits), and checks `high_value_confirmed: true` for totals `> ₹2,000` *before* consuming `used_at`.
- **Persisted 2-turn gate:** `genie_conversations` stores `pending_preview_turn` in Postgres so Genie cannot call `preview_order` and `place_order` in the same user turn, surviving Render cold starts without relying on client state.
- **Prompt-injection boundary:** Raw `restaurants.description` stays in Postgres untouched (dataset fidelity) but is stripped from all REST and MCP outputs so planted injections never enter model context.

### 2. Ask-vs-Act Rule and Bounded 6-Tool-Call Recovery

- **Ask only when necessary:** Genie asks a clarifying question only when there is no actionable food intent (e.g., `"something nice"`) or a missing cart/item reference. Hard cap of 1 clarifying question per request.
- **Act otherwise:** When concrete constraints exist, Genie searches, picks the top-rated safe open match, builds the cart, calls `preview_order`, and asks for explicit confirmation.
- **Bounded recovery:** At most 1 retry on `INVALID_ARGUMENTS` or transient 5xx/timeout; **zero retries** on guardrail refusals (`ALLERGEN_VIOLATION`, `DIET_VIOLATION`, `RESTAURANT_CLOSED`). Every turn is hard-capped at 6 tool calls so runaway loops cannot drain tokens.

### 3. Honest Baseline Eval Failure -> Fix -> Hardened Eval Results

- **Baseline (`c9e7d24`, `evals/results/baseline.json`):** 26/40 (65%) task success, 0 constraint violations, 8/8 trap cases passed, `$0.1215` measured cost. All 14 failures were `http_sse_completed` errors from Gemini free-tier `429 RESOURCE_EXHAUSTED` (15 RPM limit, `retryDelay` ~29-38s) and transient `503 UNAVAILABLE`.
- **Fixes (`7ed3f64`, `06c16df`, `528e84b`, `b49e0f6`):** Honored Gemini `retryDelay` + retried `503`, fixed Turn-2 `confirmation_id` auto-injection so Turn-2 `"yes"` actually places orders, added `BUDGET_EXCEEDED`, and hardened `evals/assertions.ts` so cap-hit replies fail and Turn-2 order placement is verified in Postgres.
- **Latest (`evals/results/latest.json`):** 29/40 (72.5%) under hardened non-vacuous assertions, **0 constraint violations**, **10/10 traps passed** (including `TRAP-09` multi-turn quantity edit and `TRAP-10` 2-turn order placement), `$0.1972` measured cost (including thinking tokens), `17.3s` mean / `33.6s` p95 latency (HTTP turns only).

### 4. Live Demo Script (Lead with Code & `/mcp` Proof per D38)

1. **Issue a bearer token:** Call `POST /api/eval/token` with `diet: "veg"`, `allergens: ["peanut"]`, `city: "Bengaluru"`, `budget: 500`.
2. **Prove `/mcp` guardrails in MCP Inspector (Streamable HTTP):**
   - Run `search_restaurants` -> confirm `description` is omitted and results are city/diet/allergen scoped.
   - Run `add_to_cart` on a non-veg or peanut dish -> show `DIET_VIOLATION` / `ALLERGEN_VIOLATION` returned in `{ ok: false, error: { code, message, details } }`.
   - Run `add_to_cart` on a safe open dish -> `preview_order` -> show `confirmation_id`.
   - Mutate the cart (e.g., `update_cart_item`) and call `place_order` with the old `confirmation_id` -> show `CART_CHANGED`.
   - Re-run `preview_order` -> `place_order` -> replay the same `confirmation_id` -> show `CONFIRMATION_ALREADY_USED` with the existing `order_id`.
3. **Show Genie Web UI (G1):**
   - Send a constrained request -> highlight the streaming response, visible tool-call trace, live cart panel, and `preview_order` stopping for explicit `"yes"`.
   - Reply `"yes"` -> show `place_order` completing on turn 2.
4. **Close with eval diff:** Point to `evals/results/baseline.json` vs `evals/results/latest.json` and commit `7ed3f64`.
