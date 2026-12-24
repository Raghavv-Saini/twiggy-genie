# Walkthrough Preparation

## 3-Line Submission Summary

Twiggy Genie is a full-stack TypeScript food-ordering app uniting a Commerce REST API, stateless Streamable HTTP MCP server (/mcp), and Gemini-backed streaming chat UI (G1) on Neon Postgres.
All guardrails—diet, allergens, closed restaurants, >INR 2,000 confirmation, omitted raw restaurant descriptions, and single-use Postgres confirmation_id + cart_snapshot_hash + 2-turn gate—are enforced in shared code.
Evaluated end-to-end across 40 intents plus 8 trap cases: baseline 26/40 (65%) improved to 38/40 (95%, 8/8 traps) after honoring Gemini 429 retryDelay and retrying 503 UNAVAILABLE.

Character count: **589 / 600** characters (including single newlines between the 3 lines; verified with Node).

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

### 3. Honest Baseline Eval Failure -> Fix -> 65% to 95% Jump

- **Baseline (`c9e7d24`, `evals/results/baseline.json`):** 26/40 (65%) task success, 0 constraint violations, 8/8 trap cases passed, `$0.1215` measured cost. All 14 failures were `http_sse_completed` errors from Gemini free-tier `429 RESOURCE_EXHAUSTED` (15 RPM limit, `retryDelay` ~29-38s) and transient `503 UNAVAILABLE`.
- **Root-cause fix (`7ed3f64` in `src/genie/agent.ts`):** Added parsing and honoring of Gemini's `retryDelay` on `429` responses plus retry handling for transient `503 UNAVAILABLE`.
- **Latest (`efc2586`, `evals/results/latest.json`):** 38/40 (95%) task success, 8/8 traps passed, `$0.2005` measured cost. Trade-off: p95 latency rose from `20.7s` to `60.0s` because retries wait out the free-tier window.
- **Remaining 2 failures (reported honestly):** Intent #4 added items when a clarifying question was expected (non-violation); Intent #21 hit the 6-tool-call cap with a cart total of `₹462` vs `max_total` `₹350` (1 budget constraint violation, 0 safety/diet/allergen/closed/description violations).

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
