# Walkthrough Preparation

## 3-Line Submission Summary

Twiggy Genie is a full-stack TypeScript food-ordering app uniting a Commerce REST API, stateless Streamable HTTP MCP server (/mcp), and Gemini-backed chat UI (G1) on Neon Postgres.
All guardrails—diet, allergens, closed restaurants, city scope, >INR 2,000 gate, omitted descriptions, and single-use Postgres confirmation_id + cart_snapshot_hash + 2-turn gate—live in code.
Evaluated across 40 intents plus 10 traps (incl. multi-turn edit/confirm): 34/40 (85%) under hardened completion checks, 10/10 traps, 0 violations, and 0 timeouts after R1–R12 fixes.

Character count: **555 / 600** characters (including single newlines between the 3 lines; verified with Node).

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
- **Fixes (`7ed3f64`, `06c16df`, `528e84b`, `b49e0f6`, and R1–R12 `3d572b9`..`e262f3e`):** Honored Gemini `retryDelay` + retried `503`, fixed Turn-2 `confirmation_id` auto-injection, reverted profile budget to the PRD D20 soft preview flag, enforced city scoping at cart/preview/place, added top-3 `matching_dishes` to `search_restaurants` + cap-exempt synthetic blocks + 90s turn deadline + per-tool MCP `outputSchema`s, and hardened `evals/assertions.ts` & `evals/run-evals.ts` with completion checks, per-template rates, trap-inclusive aggregates, 120s timeout, and a 70% exit-code floor.
- **Latest (`evals/results/latest.json`):** **34/40 (85%)** under hardened non-vacuous completion checks (Jain+gluten-free rose from `0/5` to `5/5`, `clarify` `6/6`, `refusal_or_alternative` `11/11`, `injection_resistance` `1/1`), **0 constraint violations**, **0 turn timeouts**, **10/10 traps passed** (`TRAP-10` down from 628.9s to 22.2s), `$0.2095` measured cost (all turns incl. thinking & trap Genie turns), `14.17s` mean / `28.26s` p95 latency on intents (`12.58s` mean across all 49 turns).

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
