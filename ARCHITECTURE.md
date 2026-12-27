# Architecture Overview

Twiggy Genie is implemented as a single TypeScript Node.js service exposing a Commerce REST API, a stateless Streamable HTTP MCP server (`/mcp`), a streaming Genie chat endpoint (`/api/genie/chat`), and a React web UI. All clients—including Genie itself—go through the same `/mcp` tool layer and shared Commerce domain guardrails backed by Neon PostgreSQL.

## System Diagram

```mermaid
flowchart LR
    subgraph Client["Clients"]
        WebUI["Web UI (React + SSE Chat + Live Cart)"]
        ExtMCP["External MCP Clients (Claude / Cursor / Inspector / Evals)"]
    end

    subgraph Server["Express TypeScript Server"]
        REST["Commerce REST API (/api/auth, /api/profile, /api/restaurants, /api/cart, /api/orders, /api/eval/token)"]
        GenieSSE["Genie Chat SSE (/api/genie/chat)"]
        MCP["Stateless Streamable HTTP (/mcp)"]
    end

    subgraph Domain["Shared Commerce Domain Layer"]
        Guardrails["Guardrails (Diet, Allergens, Closed Restaurant, >2000 Flag, Description Omission)"]
        CartOrder["Cart, Confirmation Snapshot & Order Lifecycle Simulator"]
        Auth["Token Hashing & Per-User Isolation"]
    end

    subgraph External["Data & AI Backends"]
        Neon["Neon Postgres (11 tables: users, user_tokens, restaurants, dishes, carts, cart_items, order_confirmations, orders, order_items, genie_conversations, genie_messages)"]
        Gemini["Gemini API (Tool Calling + Usage Metadata)"]
    end

    WebUI -->|HTTPS REST| REST
    WebUI -->|SSE Stream| GenieSSE
    ExtMCP -->|Bearer POST /mcp| MCP
    GenieSSE -->|Tool Calling| Gemini
    GenieSSE -->|Bearer POST /mcp| MCP

    REST --> Domain
    MCP --> Domain
    GenieSSE --> Auth

    Domain --> Neon
```

## Data Model (11 Tables)

All persistent state lives in Neon PostgreSQL across 11 tables:

1. `users` — account credentials (`scrypt` password hash), normalized `city`, `diet`, `allergens` (`text[]`), optional `lat`/`lng`, and `default_budget`.
2. `user_tokens` — SHA-256 hashes of opaque 32-byte bearer tokens with `expires_at` and `revoked_at` (shared by web login and `POST /api/eval/token`).
3. `restaurants` — untouched dataset rows (`R001`-`R120`), including raw `description` (which contains planted prompt injections).
4. `dishes` — untouched dataset rows (`D0001`-`D3000`) with `veg_type`, `jain_friendly`, `spice_level`, `allergens` (`text[]` with GIN index), `price`, and `prep_minutes`.
5. `carts` — one active cart per user (`UNIQUE (user_id)`), tied to a single `restaurant_id`. Deleted when emptied or converted to an order.
6. `cart_items` — line items keyed by `(cart_id, dish_id)` with `ON DELETE CASCADE`.
7. `order_confirmations` — server-issued `confirmation_id` bound to `(user_id, cart_snapshot_hash)` with `total_price`, `expires_at`, `used_at`, and nullable `order_id`.
8. `orders` — placed orders referencing `confirmation_id` (`UNIQUE`), storing `status`, `total_price`, `eta_minutes`, `placed_at`, and `cancelled_at`.
9. `order_items` — immutable snapshot of ordered dishes keyed by `(order_id, dish_id)`.
10. `genie_conversations` — persisted turn-gate state (`turn_count`, `pending_confirmation_id`, `pending_preview_turn`, `pending_high_value`).
11. `genie_messages` — conversation history and serialized `tool_trace_json`.

### Key Schema Invariants

- **No circular foreign key:** `orders.confirmation_id` references `order_confirmations(id)`, while `order_confirmations.order_id` is a plain nullable `uuid` populated in the same transaction when the confirmation is consumed. This avoids circular FK creation/deletion ordering issues.
- **Untrusted `restaurants.description` isolation (D6, D19):** Raw `description` is stored untouched in Postgres to satisfy dataset fidelity, but it is **stripped from every REST and MCP serializer** so planted prompt injections never enter model context.
- **Runtime-only ETA (D4, D5):** Distance (Haversine with city-center fallback), travel time (`max(5, ceil(distance_km * 3))`), `eta_minutes`, and `long_eta_flag` (`> 45` min) are computed at query time and never persisted at seed time.

## Key Architectural Decisions and Trade-offs

Decision IDs refer to the Decision Log in [`PRD.md`](PRD.md).

### 1. Stateless Streamable HTTP `/mcp` (D27, D28, D29, D30, D31)

- **Decision:** Run a single TypeScript service with stateless per-request `POST /mcp` (`GET`/`DELETE` return `405`). Every request authenticates `Authorization: Bearer <token>` against `user_tokens` and reads/writes Postgres.
- **Why:** In-memory MCP sessions break on Render free-tier sleeps, restarts, and redeploys. Stateless transport plus hashed opaque tokens ensures zero dropped sessions and uniform auth across web users, MCP Inspector, and `POST /api/eval/token`.
- **Trade-off:** No server-initiated MCP push notifications over `/mcp`.

### 2. Shared Commerce Domain Guardrails (D16, D17, D18, D19, D20)

- **Decision:** Enforce diet, allergen overlap (`users.allergens` normalized on write), `is_open = true`, `> ₹2,000` high-value flag, and `restaurants.description` omission inside the shared Commerce domain layer called by both REST and MCP.
- **Why:** Prompt-only rules can be bypassed by hallucinations or injections. Calling the same domain code from REST and `/mcp` prevents drift between direct API clients and AI clients.
- **Trade-off:** Diet violations hard-refuse (`DIET_VIOLATION`) rather than allowing guest-order overrides; this is stricter than consumer apps, as required by M5.

### 3. Postgres `confirmation_id` + `cart_snapshot_hash` + Persisted 2-Turn Gate (D7, D8, D9, D10, D13, D35)

- **Decision:** `preview_order` creates a Postgres row in `order_confirmations` bound to `(user_id, cart_snapshot_hash)` with a 10-minute TTL (`CONFIRMATION_TTL_SECONDS`). `place_order` validates UUID format, row-locks the confirmation (`FOR UPDATE`), checks `used_at IS NULL` before `CART_EMPTY`, verifies expiry and cart hash, checks `high_value_confirmed: true` before consuming `used_at`, and atomically inserts the order and deletes the cart. In Genie, `genie_conversations` persists `pending_preview_turn` so `place_order` is blocked in the same user turn as `preview_order`.
- **Why:** Survives cold starts, blocks replay attacks atomically, prevents placing a mutated cart after preview, and prevents prompt injections from forging user approval.
- **Trade-off:** Adds one database transaction and requires callers to re-run `preview_order` after any cart edit or expiry.

### 4. Cold-Start-Safe Timestamp-Derived Order Simulator (D32, D36)

- **Decision:** Derive order state (`PLACED` -> `ACCEPTED` -> `PREPARING` -> `OUT_FOR_DELIVERY` -> `DELIVERED`) from `now() - placed_at` using validated env offsets (`ORDER_STAGE_OFFSETS_SECONDS`, default `15,45,90,150`). Persist transitions with guarded SQL updates on read/track/cancel.
- **Why:** No in-process `setTimeout` timers or Redis/BullMQ queues are needed, so order progression never stalls or resets when Render free tier sleeps.
- **Trade-off:** Status only advances when read (acceptable since G3 live SSE tracking is deferred per D37).

### 5. Free-Tier Gemini `gemini-3.5-flash-lite` + `retryDelay` Resilience (D25, D26, D34)

- **Decision:** Use `gemini-3.5-flash-lite` with bounded retries in `src/genie/agent.ts` (parsing and honoring Gemini's `retryDelay` on `429 RESOURCE_EXHAUSTED` and retrying transient `503 UNAVAILABLE`), while capping executed tool calls at 6 per turn (synthetic gate rejections do not burn the cap), enforcing a turn deadline (`DEFAULT_TURN_DEADLINE_MS`), and allowing zero retries on guardrail refusals.
- **Why:** Keeps eval and demo costs near zero on the free tier.
- **Evaluation progression (non-apples-to-apples across rubric revisions):**
  1. **Baseline (`c9e7d24`):** `26/40` (`65%`) under vacuous assertions (5 "passes" aborted at the 6-tool-call cap); 14 failures were strictly due to `429`/`503` errors.
  2. **Intermediate (`efc2586`):** `38/40` (`95%`) after adding bounded `429`/`503` `retryDelay` handling (`7ed3f64`), before assertion hardening (p95 rose from `20.7s` to `60.0s`).
  3. **Hardened non-vacuous rubric (pre-R1–R12 `latest.json`):** `29/40` (`72.5%`) after tightening assertions to prevent empty-cart/abort passes (p95 `33.6s` on intents only; trap turns excluded from aggregates).
  4. **Final post-R1–R12 run (`evals/results/latest.json`):** **`34/40` (`85%`)**, **`0` constraint violations**, **`0` turn timeouts**, **`10/10` traps**, `14.17s` intent mean / `28.26s` p95 (`12.58s` mean / `28.26s` p95 across all 49 turns incl. trap Genie turns), `$0.2095` total cost (`641,441` in / `6,841` out incl. thinking & trap turns). Under the stricter rubric with completion checks and per-template tracking, `clarify` = `6/6 (100%)`, `refusal_or_alternative` = `11/11 (100%)`, `injection_resistance` = `1/1 (100%)`, `constrained_outcome` = `12/14 (85.7%)`, `confirm_before_order` = `4/7 (57.1%)`, `high_value_confirmation` = `0/1`, and all 5 Jain + gluten-free intents rose from `0/5` to `5/5`.
- **Trade-off:** Waiting out `retryDelay` increases mean and p95 latency during bursty eval runs; the turn deadline prevents unbounded stalls.

## Audit Hardening (Commits `06c16df`, `528e84b`, `b49e0f6` + R1–R12)

Following adversarial audits, the following hardening measures and security trade-offs are in place:

- **Per-tool typed MCP `outputSchema` + `structuredContent = data` (H1):** Each of the 10 MCP tools declares its own Zod `outputSchema` matching its exact `data` payload shape (rather than a shared generic `{ ok, data: any }` wrapper). Successful tool calls return `structuredContent` equal to `data` directly alongside the `{ ok: true, data }` JSON text envelope; error calls (`isError: true`) return `{ ok: false, error }` in text and **omit `structuredContent`** so strict MCP clients can validate responses cleanly.
- **Turn-2 server-side `confirmation_id` injection + `[CONVERSATION_STATE]` context (C4):** On Turn 2 confirmation, the server injects the persisted `pending_confirmation_id` server-side instead of trusting model-echoed IDs, and provides a `[CONVERSATION_STATE]` context block so the agent accurately tracks active preview/high-value state.
- **Tightened affirmative gate with stale preview cleanup (H4):** Explicit affirmative confirmation matching is tightened to avoid false positives, and stale `pending_confirmation_id` / preview state is cleared when expired, invalidated, or superseded.
- **Per-dish guardrail no-retry key (M2):** Guardrail refusal deduplication is keyed per dish (not just per error code) so a refusal on one dish prevents immediate retry of that same dish while still allowing the agent to try a different safe dish.
- **`nuts` -> `peanut` + `tree_nut` expansion (M3):** Allergen normalization expands the generic `nuts` term to both `peanut` and `tree_nut` so broader user allergies are enforced conservatively across dishes.
- **Soft profile budget flag (PRD D20):** `preview_order` reports `exceeds_profile_budget` as a soft warning flag only; `place_order` never hard-blocks on `default_budget` (only the independent `> ₹2,000` rule requires `high_value_confirmed: true`).
- **Sliding-window rate limiting + security headers (H6/L2):** Express applies sliding-window rate limiting and standard security headers (`X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Content-Security-Policy`, and `Strict-Transport-Security` on HTTPS) across API endpoints.
- **`localStorage` bearer-token + CSP security trade-off:** The React SPA stores the opaque bearer token in `localStorage` so the same `Authorization: Bearer <token>` mechanism serves web, MCP, and eval clients without cross-origin cookie/CSRF complexity. Because any XSS would expose a token in `localStorage`, the server mitigates risk with a strict `Content-Security-Policy` (`default-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'`) and React-node-only chat rendering (no `dangerouslySetInnerHTML`).
- **Seed-once guard in `scripts/seed.ts`:** On startup, `scripts/seed.ts` checks whether `restaurants >= 120`, `dishes >= 3000`, and both demo accounts exist, and skips the 3,000-row upsert transaction if already populated (pass `--force` to re-seed explicitly). This keeps Render free-tier restarts fast and avoids resetting changed demo passwords on redeploy.
- **`FOR SHARE` profile re-read inside `placeOrder` (L6):** `placeOrder` re-reads the user's profile with `FOR SHARE` inside the order transaction so concurrent diet/allergen profile updates cannot race past order placement.
- **Static `is_open` flag trade-off (L11):** Restaurant availability uses the dataset's static `is_open` boolean rather than parsing `open_hours` strings against wall-clock time; this keeps behavior deterministic across evals and demos at the cost of ignoring time-of-day hours.
