# Twiggy Genie — Implementation Tickets (`TICKETS.md`)

> Source: [PRD.md](file:///Users/raghav/Documents/twiggy/PRD.md) (38 decisions, adversarially reviewed)
> Rules: One ticket = one Helium sub-agent run. **No two tickets in the same wave own the same file.** Every ticket must pass its headless acceptance command before being marked done. After **T11**, the eval harness runs at the end of every ticket (no metric regressions).

---

## Parallel Execution Graph (Waves)

```mermaid
flowchart TD
    T1["Wave 0: T1 Repo, Env, DB & Frozen Contract"]
    T2["Wave 1: T2 Schema & Dataset Seed"]
    T3["Wave 1: T3 Pure Guardrails & ETA (+Tests)"]
    T4["Wave 1: T4 Eval Fixtures, Pricing & Diagram"]
    T5["Wave 2: T5 Auth, Tokens & Profile Service"]
    T6["Wave 2: T6 Catalogue & Cart Service"]
    T7["Wave 2: T7 Confirmations, Orders & Simulator"]
    T8["Wave 3: T8 Express App & Commerce REST"]
    T9["Wave 3: T9 Stateless /mcp Server (10 Tools)"]
    T10["Wave 4: T10 Genie Backend Agent + SSE"]
    T11["Wave 5: T11 M6 Eval Harness & Baseline"]
    T12["Wave 5: T12 Genie Web UI (G1 + Cart Panel)"]
    T13["Wave 6: T13 Render Deploy & Live Smoke"]
    T14["Wave 6: T14 README, ARCHITECTURE & Walkthrough"]

    T1 --> T2 & T3 & T4
    T2 & T3 --> T5 & T6 & T7
    T5 & T6 & T7 --> T8 & T9
    T8 & T9 --> T10
    T10 & T4 --> T11
    T10 --> T12
    T11 & T12 --> T13
    T11 & T13 --> T14
```

- **Max parallel Helium sub-agents:** 3 in Wave 1, 3 in Wave 2, 2 in Wave 3, 2 in Wave 5.
- **Hard Gate (Brief §8 Tickets 1–5):** **T1–T9** (everything up to Commerce API, Guardrails, Order Simulator, and `/mcp` proven in MCP Inspector).
- **Shared Wiring Rule:** `src/app.ts` (owned by T8) imports routers from T8, T9, and T10 via clean route-registrar exports (`registerMcpRoutes`, `registerGenieRoutes`), so T9 and T10 never edit `src/app.ts` in parallel.

---

## Wave 0 — Foundation & Frozen Contract (Sequential)

### T1. Repo setup, TypeScript runtime, Neon DB pool & frozen contract
- **Wave:** 0 (blocks all waves)
- **Skill:** `ao-api-and-interface-design`
- **Scope:** Initialize TypeScript Node project (`tsx`, `vitest`, `zod`, `pg`, `express`, `@modelcontextprotocol/sdk`, `@google/genai`), configure `.env.example` and `.gitignore`, implement strict startup env validation (including `ORDER_STAGE_OFFSETS_SECONDS` as 4 strictly increasing non-negative integers), create Neon Postgres pool, and freeze all shared TypeScript types, Zod schemas, and the 15-code error envelope from PRD §4.
- **Owns:** `package.json`, `tsconfig.json`, `vitest.config.ts`, `.env.example`, `.gitignore`, `src/config/env.ts`, `src/db/pool.ts`, `src/contracts/types.ts`, `src/contracts/schemas.ts`, `src/contracts/errors.ts`, `scripts/check-env.ts`
- **Contract:** PRD §4 (all 10 MCP tool input/output schemas, HTTP schemas, `{ ok: true, data }` / `{ ok: false, error: { code, message, details } }` envelope, 15 error codes) & PRD §9 (env var names).
- **Acceptance:** `npm run typecheck && npm run check:env` exits `0` and prints `env=ok db=connected`.
- **Depends on:** None
- **Not this ticket:** No SQL tables, no seed script, no Express routes, no MCP handlers.

---

## Wave 1 — Parallel × 3 (Schema/Seed, Pure Guardrails/ETA, Fixtures)

### T2. Database schema migration & dataset seed (120 restaurants, 3,000 dishes)
- **Wave:** 1 (parallel with T3, T4)
- **Skill:** `ao-incremental-implementation`
- **Scope:** Write idempotent PostgreSQL DDL (`db/schema.sql`) for all 11 tables (`users`, `user_tokens`, `restaurants`, `dishes`, `carts`, `cart_items`, `order_confirmations`, `orders`, `order_items`, `genie_conversations`, `genie_messages`) with all `CHECK`, `UNIQUE`, `PRIMARY KEY`, `ON DELETE CASCADE`, and index constraints from PRD §3. Copy dataset files into `data/twiggy_genie_v1/` and build migration + untouched dataset seed scripts.
- **Owns:** `db/schema.sql`, `scripts/migrate.ts`, `scripts/seed.ts`, `data/twiggy_genie_v1/*`
- **Contract:** PRD §3 (untouched dataset columns including raw `restaurants.description`, exact IDs `R001`–`R120` and `D0001`–`D3000`, no circular FK between `orders` and `order_confirmations`, `orders (user_id, placed_at DESC)` index).
- **Acceptance:** `npm run db:migrate && npm run db:seed` exits `0` and prints `restaurants=120 dishes=3000` (and is idempotent on a second run).
- **Depends on:** T1
- **Not this ticket:** No service queries, no API routes, no modifying or stripping `restaurants.description`.

### T3. Pure domain guardrails, normalizers & Haversine ETA engine (+ TDD tests)
- **Wave:** 1 (parallel with T2, T4)
- **Skill:** `ao-test-driven-development`
- **Scope:** Build pure, DB-free domain modules and unit tests first: allergen/city normalizers (`peanuts→peanut`, `Bangalore→Bengaluru`), Haversine distance + travel time (`max(5, ceil(km * 3))`), 6 canonical city-center coordinates, dish/restaurant/cart ETA + `long_eta_flag > 45`, deterministic `cart_snapshot_hash`, diet/Jain/allergen/closed-restaurant/`> ₹2,000` evaluators, and UUID format validator.
- **Owns:** `src/domain/normalize.ts`, `src/domain/eta.ts`, `src/domain/guardrails.ts`, `src/domain/hash.ts`, `tests/guardrails.test.ts`, `tests/eta.test.ts`
- **Contract:** PRD §3 (diet/Jain/allergen/spice/ETA formulas), PRD §5 (`cart_snapshot_hash`), PRD §6 (all code guardrails).
- **Acceptance:** `npx vitest run tests/guardrails.test.ts tests/eta.test.ts` exits `0` with all Jain, allergen alias, closed-restaurant, `> ₹2,000`, hash determinism, and ETA/long-ETA cases passing.
- **Depends on:** T1
- **Not this ticket:** No Postgres queries, no HTTP/MCP handlers, no Gemini calls.

### T4. Eval fixtures, Gemini pricing table & architecture diagram source
- **Wave:** 1 (parallel with T2, T3)
- **Skill:** `ao-documentation-and-adrs`
- **Scope:** Commit `evals/pricing.json` (published per-1M-token USD rates keyed by Gemini model ID with effective date), `evals/traps.json` (the 8 deterministic custom guardrail traps from PRD §8), `docs/architecture-diagram.mmd` (system + ER Mermaid source), and a fixture validation test verifying `data/twiggy_genie_v1/intents.json` (40 intents) + `traps.json` + `pricing.json`.
- **Owns:** `evals/pricing.json`, `evals/traps.json`, `docs/architecture-diagram.mmd`, `tests/fixtures.test.ts`
- **Contract:** PRD §8 (40 intents + 8 custom traps + pricing table), PRD §3/§4 (architecture components).
- **Acceptance:** `npx vitest run tests/fixtures.test.ts` exits `0` and prints `traps=8 pricing_models>=1`.
- **Depends on:** T1
- **Not this ticket:** No eval runner execution, no README.md or ARCHITECTURE.md prose yet.

---

## Wave 2 — Parallel × 3 (Domain Services + Integration Tests)

### T5. Auth, hashed bearer tokens, profile & `POST /api/eval/token` service
- **Wave:** 2 (parallel with T6, T7)
- **Skill:** `ao-security-and-hardening`
- **Scope:** Implement `signup` (`scrypt` + random salt, normalized lowercase email, min 8-char password, `EMAIL_TAKEN`), `login`, `logout` (sets `revoked_at = now()`), `createEvalTokenUser` (validates `diet`, normalizes `city`/`allergens`, rejects `budget <= 0`), `authenticateBearerToken` (SHA-256 lookup checking `revoked_at IS NULL AND expires_at > now()`), `getProfile`, and `updateProfile` (expires active `order_confirmations` when `diet`, `allergens`, or `city` changes).
- **Owns:** `src/services/auth.service.ts`, `src/services/profile.service.ts`, `src/middleware/auth.ts`, `tests/auth.test.ts`
- **Contract:** PRD §3 (`users`, `user_tokens`), PRD §4 (Auth & `/api/eval/token`, `UNAUTHORIZED`, `EMAIL_TAKEN`), PRD §5 (profile-change confirmation invalidation).
- **Acceptance:** `npx vitest run tests/auth.test.ts` exits `0` proving signup, login, duplicate email (`EMAIL_TAKEN`), token revocation (`UNAUTHORIZED`), `/api/eval/token` creation + validation, and profile-change confirmation expiry.
- **Depends on:** T1, T2, T3
- **Not this ticket:** No catalogue, cart, order, or Express app bootstrap code.

### T6. Catalogue search, menu eligibility & cart mutation service
- **Wave:** 2 (parallel with T5, T7)
- **Skill:** `ao-test-driven-development`
- **Scope:** Implement `searchRestaurants` (auto-scoped to user's `city`, `diet`, `allergens`; `open_only` default `true`; `cuisine`/`query` case-insensitive substring; `max_price`, `min_rating`, `max_eta`, `min_spice`, `max_spice`; drops 0-match restaurants; sorted `rating DESC, eta_minutes ASC`; **omits `description`**), `getMenu` (returns dishes with `eligible` + `blocked_reasons`, **omits `description`**), and cart mutations (`viewCart`, `addToCart` row-locked increment + hard guardrail refusals, `updateCartItem` rejecting `<= 0` and closed restaurants, `removeFromCart` deleting `carts` row when empty).
- **Owns:** `src/services/catalogue.service.ts`, `src/services/cart.service.ts`, `tests/catalogue-cart.test.ts`
- **Contract:** PRD §3, §4 (`search_restaurants`, `get_menu`, `add_to_cart`, `update_cart_item`, `remove_from_cart`, `view_cart`), §6 (allergen/diet/closed-restaurant refusals, description omission).
- **Acceptance:** `npx vitest run tests/catalogue-cart.test.ts` exits `0` proving zero `description` leaks, Jain/allergen/closed-restaurant refusals, `get_menu` eligibility flags, empty-cart row cleanup, and `CART_RESTAURANT_CONFLICT`.
- **Depends on:** T1, T2, T3
- **Not this ticket:** No `preview_order`, `place_order`, or HTTP/MCP transport code.

### T7. Confirmation ID, atomic `place_order`, order lifecycle simulator & cancellation service
- **Wave:** 2 (parallel with T5, T6)
- **Skill:** `ao-test-driven-development`
- **Scope:** Implement `previewOrder` (writes `order_confirmations` with `cart_snapshot_hash`, TTL, `exceeds_profile_budget`, `requires_high_value_confirmation`), `placeOrder` (exact 5-step atomic transaction from PRD §5: UUID check → lock confirmation → `CONFIRMATION_ALREADY_USED` before `CART_EMPTY` → expiry → cart/guardrail re-checks → `HIGH_VALUE_CONFIRMATION_REQUIRED` before consuming `used_at` → insert order + delete cart), `deriveAndPersistOrderStatus` (timestamp-derived `PLACED→DELIVERED` with guarded update), `listOrders`, `trackOrder` (with `timeline`), and atomic `cancelOrder`.
- **Owns:** `src/services/order.service.ts`, `src/services/simulator.service.ts`, `tests/orders.test.ts`
- **Contract:** PRD §4 (`preview_order`, `place_order`, `track_order`, `cancel_order`), PRD §5 (exact validation precedence, atomic replay/duplicate protection, cold-start-safe simulator).
- **Acceptance:** `npx vitest run tests/orders.test.ts` exits `0` proving replay returns `CONFIRMATION_ALREADY_USED` (not `CART_EMPTY`), non-UUID returns `CONFIRMATION_INVALID`, missing `high_value_confirmed` does not burn id, post-preview cart edit returns `CART_CHANGED`, expiry returns `CONFIRMATION_EXPIRED`, simulator advances through `DELIVERED`, and atomic cancel rejects `PREPARING`.
- **Depends on:** T1, T2, T3
- **Not this ticket:** No HTTP routes, no MCP handlers, no background `setTimeout` timers.

### Checkpoint 1 (Core Domain & Data Layer)
- [ ] `npm run typecheck && npx vitest run` all green across T1–T7.

---

## Wave 3 — Parallel × 2 (Commerce REST API + Stateless `/mcp` Server)

### T8. Express HTTP server & Commerce REST API routes
- **Wave:** 3 (parallel with T9)
- **Skill:** `ao-api-and-interface-design`
- **Scope:** Wire Express app (`src/app.ts`), entry point (`src/server.ts`), global error/JSON middleware, static web asset serving (when `web/dist` exists), health endpoint (`GET /health`), Auth/Profile/`POST /api/eval/token` routes, and Commerce REST routes (`restaurants`, `menu`, `cart`, `orders/preview`, `orders`, `cancel`), mounting optional route registrars for MCP and Genie.
- **Owns:** `src/app.ts`, `src/server.ts`, `src/routes/auth.routes.ts`, `src/routes/commerce.routes.ts`, `tests/rest-api.test.ts`
- **Contract:** PRD §4 (all HTTP endpoints, `401 UNAUTHORIZED` JSON envelope, `POST /api/eval/token` exact request/response).
- **Acceptance:** `npx vitest run tests/rest-api.test.ts` exits `0` proving full HTTP flow (`POST /api/eval/token` → search → cart → preview → place → track → cancel) and `401` on missing/revoked token.
- **Depends on:** T5, T6, T7
- **Not this ticket:** No `/mcp` JSON-RPC handling, no Gemini/Genie chat logic.

### T9. Stateless Streamable HTTP `/mcp` server (10 tools + MCP Inspector proof)
- **Wave:** 3 (parallel with T8)
- **Skill:** `ao-api-and-interface-design`
- **Scope:** Implement stateless per-request Streamable HTTP MCP server (`POST /mcp`, returning `405` on `GET`/`DELETE`) using `@modelcontextprotocol/sdk`, registering all 8 exact brief tools + `update_cart_item` and `remove_from_cart` with strict Zod input validation, uniform `isError: false/true` + `{ ok, data | error }` envelopes, and per-user Bearer auth from `T5`. Export `createMcpRouter()` for `src/app.ts`.
- **Owns:** `src/mcp/server.ts`, `src/mcp/tools.ts`, `src/routes/mcp.routes.ts`, `tests/mcp.test.ts`
- **Contract:** PRD §4 (exact 10 tool names, strict `INVALID_ARGUMENTS`, `isError` envelope, `401` on invalid token, `405` on `GET`/`DELETE`, zero `description` in outputs).
- **Acceptance:** `npx vitest run tests/mcp.test.ts` exits `0` AND a headless Streamable HTTP MCP client / MCP Inspector CLI call lists all 10 tools, rejects an allergen trap with `isError: true` + `ALLERGEN_VIOLATION`, and completes `preview_order` → `place_order(confirmation_id)` → replay rejection.
- **Depends on:** T5, T6, T7
- **Not this ticket:** No Genie LLM loop, no web UI.

### Checkpoint 2 (Hard Gate Complete — Brief §8 Tickets 1–5)
- [ ] Mount `createMcpRouter()` in `src/app.ts` (1-line wire check).
- [ ] Full test suite green (`npx vitest run`) + live `/mcp` verified via MCP client/Inspector.

---

## Wave 4 — Genie Backend Agent Runtime (Sequential)

### T10. Genie backend agent (Gemini tool loop, MCP client, persisted turn gate, SSE route)
- **Wave:** 4
- **Skill:** `ao-incremental-implementation`
- **Scope:** Build Genie's backend orchestrator wired to the real `/mcp` HTTP endpoint using `@google/genai`: system prompt encoding ask-vs-act (max 1 clarifying question, near misses on zero results, `<untrusted_data>` tool-output framing), `genie_conversations`/`genie_messages` Postgres persistence, code-level turn gate (blocks `place_order` in same turn as `preview_order`; unlocks `place_order` and `high_value_confirmed` only after explicit affirmative next-turn user reply), bounded failure recovery (max 1 retry on `INVALID_ARGUMENTS`/5xx, 0 retries on guardrail refusals, 6-tool-call cap), and SSE endpoint `POST /api/genie/chat` returning `conversation`, `tool_call`, `tool_result`, `token`, `cart_update`, `done`, `error` events.
- **Owns:** `src/genie/prompt.ts`, `src/genie/mcp-client.ts`, `src/genie/agent.ts`, `src/routes/genie.routes.ts`, `tests/genie-agent.test.ts`
- **Contract:** PRD §3 (`genie_conversations`, `genie_messages`), §4 (`POST /api/genie/chat` SSE contract), §7 (ask-vs-act, turn gate, failure recovery, `<untrusted_data>` framing).
- **Acceptance:** `npx vitest run tests/genie-agent.test.ts` exits `0` proving SSE streaming, persisted turn gate blocking same-turn `place_order`, 6-tool-call ceiling, and real `Genie → /mcp` tool execution.
- **Depends on:** T8, T9
- **Not this ticket:** No React/frontend UI components, no 40-intent eval runner.

---

## Wave 5 — Parallel × 2 (M6 Eval Harness & Baseline + Genie Web UI)

### T11. M6 Eval harness, honest baseline run (`baseline.json`), real failure fix & `latest.json`
- **Wave:** 5 (parallel with T12)
- **Skill:** `ao-observability-and-instrumentation`
- **Scope:** Build deterministic eval harness running all 40 `intents.json` cases through `POST /api/eval/token → Genie → /mcp` + the 8 custom traps from `evals/traps.json` (with 429 exponential backoff, monotonic mean/p95 latency, `usageMetadata` × `evals/pricing.json` cost, and separate `constraint_violations` vs. `guardrail_blocked_attempts`). Execute first honest run and commit raw `evals/results/baseline.json`; identify and fix a real failure in a separate commit; re-run and commit `evals/results/latest.json`.
- **Owns:** `evals/run-evals.ts`, `evals/assertions.ts`, `evals/results/baseline.json`, `evals/results/latest.json`
- **Contract:** PRD §8 (all 5 M6 metrics, deterministic grading, committed baseline → fix → latest trail).
- **Acceptance:** `npm run eval` exits `0`, prints summary table (`task_success`, `constraint_violations`, `guardrail_blocked_attempts`, `avg_tool_calls`, `latency_mean_ms`, `latency_p95_ms`, `cost_usd`), and writes `evals/results/latest.json`.
- **Depends on:** T4, T10
- **Not this ticket:** No UI work, no LLM-as-judge.

### T12. Genie web UI (Auth/Profile, streaming chat, visible tool-call trace & live cart panel)
- **Wave:** 5 (parallel with T11)
- **Skill:** `ao-frontend-ui-engineering`
- **Scope:** Build clean Vite + React + TypeScript frontend in `web/` served by Express: Sign-up/Log-in + Profile editor (city, address, diet, allergens, default budget), streaming Genie chat consuming `POST /api/genie/chat` SSE events, collapsible visible tool-call trace (G1) showing tool name, args, and ok/error badge, live cart panel synced from `cart_update` / `GET /api/cart`, and order status view.
- **Owns:** `web/package.json`, `web/vite.config.ts`, `web/index.html`, `web/src/*`
- **Contract:** PRD §1 (G1 streaming + visible tool calls + live cart panel), PRD §4 (`POST /api/genie/chat` SSE events, auth/profile/cart/orders REST endpoints).
- **Acceptance:** `npm run build:web` exits `0` producing `web/dist/index.html`, and headless `curl -sf http://localhost:3000/` returns HTML with `200 OK`.
- **Depends on:** T10
- **Not this ticket:** No G2 preference memory, no G3 live SSE order push, no Bonus features (per D37 cut order).

### Checkpoint 3 (Eval Regression Gate)
- [ ] Run `npm run eval` after T12; confirm zero regression against `evals/results/latest.json`.

---

## Wave 6 — Parallel × 2 (Deployment + Submission Docs & Walkthrough Prep)

### T13. Render deployment config & live incognito smoke check
- **Wave:** 6
- **Skill:** `ao-shipping-and-launch`
- **Scope:** Add `render.yaml` (build command compiling backend + `web/dist`, start command running migrations + server) and `scripts/smoke-live.ts` verifying the live Render URL end to end (warmup ping, `GET /health`, `POST /api/eval/token`, `POST /mcp` tools/list + allergen refusal + `preview_order` → `place_order`, `GET /` UI assets).
- **Owns:** `render.yaml`, `scripts/smoke-live.ts`
- **Contract:** PRD §9 (Render Free Web Service + Neon Postgres, cold-start resilience, live through 31 Jan).
- **Acceptance:** `APP_BASE_URL=<render-url> npm run smoke:live` exits `0` printing `health=ok eval_token=ok mcp=ok ui=ok` (plus manual incognito browser check).
- **Depends on:** T11, T12
- **Not this ticket:** No committing `.env` or secret values.

### T14. `README.md`, `ARCHITECTURE.md`, 600-char summary, secret scan & walkthrough prep
- **Wave:** 6 (runs after T11 numbers + T13 live URL)
- **Skill:** `ao-documentation-and-adrs`
- **Scope:** Write submission-ready `README.md` (clean-clone setup, `.env.example` reference, test logins, how to get an MCP test token, feature status table for M1–M6 / G1–G3 / Bonus, M6 eval results + baseline-to-latest failure/fix diff, AI usage log), `ARCHITECTURE.md` (diagram from `docs/architecture-diagram.mmd`, data model, and trade-offs citing D1–D38), `docs/walkthrough-prep.md` (3-line `< 600`-char summary + notes on confirmation-id-in-code, ask-vs-act, and baseline eval failure), and run git-history secret scan.
- **Owns:** `README.md`, `ARCHITECTURE.md`, `docs/walkthrough-prep.md`
- **Contract:** `TwiggyPrompt.md §3.8` & `§9` (all mandatory README/ARCHITECTURE/submission requirements).
- **Acceptance:** Secret scan across full git history returns 0 matches, 3-line summary length is `< 600` chars, and all required sections exist in `README.md` and `ARCHITECTURE.md`.
- **Depends on:** T11, T13
- **Not this ticket:** No code changes.
