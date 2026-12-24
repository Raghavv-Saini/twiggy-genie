# Twiggy Genie — Product Requirements Document (PRD)

> Status: Complete & Adversarially Reviewed (38/38 decisions logged; reconciled against `ao-doubt-driven-development` findings) — ready for ticket breakdown

---

## 1. Problem and Scope

### What We Are Building

**Twiggy Genie** enables users to discover restaurants, filter menus safely by diet/allergens/spice/budget/ETA, build and edit carts, preview totals, and place/track/cancel food orders from **any MCP-capable AI assistant** (Claude Desktop, Cursor, MCP Inspector, automated eval clients) or through **Genie**, Twiggy's own web chat agent—powered by the exact same MCP tools and code-enforced guardrails.

### The Three Pieces (Single TypeScript Deployable App + Neon Postgres)

1. **Twiggy Commerce API:** User auth/profiles (M1), dataset-seeded catalogue of 120 restaurants and 3,000 dishes across 6 cities, filtered search with runtime Haversine ETA, carts, orders, and a cold-start-safe timestamp-derived order lifecycle simulator (M2), plus `POST /api/eval/token` for automated testing.
2. **Twiggy MCP Server:** Stateless Streamable HTTP endpoint at `/mcp` with per-user hashed bearer-token auth, exposing the 8 required brief tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`) plus `update_cart_item` and `remove_from_cart`, strict typed schemas, uniform `{ ok, data | error }` envelopes, and code-enforced guardrails + confirmation-id flow (M3, M5).
3. **Genie Web App:** Streaming chat UI with visible tool-call trace (G1) and a live cart panel, backed by Gemini tool calling over the real `/mcp` endpoint, multi-turn cart edits, 1-question clarification rule, and a code-level turn gate requiring explicit user "yes" after `preview_order` (M4).
4. **Eval Harness (M6):** Reproducible end-to-end script running all 40 `intents.json` cases through Genie → `/mcp` plus a separate 6–8 case custom guardrail trap suite, reporting task success, constraint violations, average tool calls, mean/p95 latency, and `usageMetadata` cost.

### Explicitly Out of Scope (V1 / Deferred)

- Real payment gateways, SMS/email OTPs, or third-party maps/routing APIs (D4).
- Server-initiated MCP push notifications over `/mcp` (stateless transport, D28).
- Seed-time data cleaning or enrichment of dataset fields (D6).
- **Deferred unless M1–M6 + G1 + evals are green and deployed:** G2 (preference memory), G3 (SSE live order tracking), and Bonus features (Voice, Hinglish, Group orders, Time/weather suggestions) (D37).

**Decisions:** D4, D6, D14, D27, D28, D37

---

## 2. Users and Entry Points

| Entry Point | Who Uses It | Auth Mechanism | Capabilities & Boundaries |
| --- | --- | --- | --- |
| **External MCP Client** (`POST /mcp`) — Claude Desktop, Cursor, MCP Inspector, hidden eval runner | End users in third-party AI assistants; organiser's automated hidden tests | `Authorization: Bearer <token>` from web login or `POST /api/eval/token` (hashed in `user_tokens`) | Full access to all 10 MCP tools; per-user isolation; all domain guardrails (allergens, diet, closed restaurants, `> ₹2,000` flag, Postgres `confirmation_id`, omitted `description`) enforced in code. Cannot rely on Genie's chat turn-gate (headless clients call `preview_order` → `place_order(confirmation_id)` directly). |
| **Genie Web App** (Browser UI + REST + `/api/genie/chat`) | End users signing up/logging in on the live link; walkthrough reviewer | Sign up / log in → opaque Bearer token stored hashed in `user_tokens` | Everything MCP can do (calls the real `/mcp` endpoint under the hood), **plus**: profile management (M1), streaming natural-language chat with visible tool-call trace (G1), live cart panel, 1-clarifying-question ask-vs-act rule (D11–D12), code-level turn gate blocking `place_order` in the same turn as `preview_order` (D13), and bounded failure recovery (D34). |

**Decisions:** D11, D13, D24, D27, D28, D29

---

## 3. Data Model

### Untouched vs. Derived Fields

- **Stored untouched from dataset (`restaurants.json`, `dishes.json`):**
  - `restaurants`: `id` (`R001`–`R120`), `name`, `city`, `cuisine`, `description` (raw, including planted prompt injections), `lat`, `lng`, `rating`, `open_hours`, `is_open`, `price_band` (`1..4`).
  - `dishes`: `id` (`D0001`–`D3000`), `restaurant_id`, `name`, `veg_type` (`veg | egg | nonveg`), `jain_friendly` (`boolean`), `spice_level` (`0..5`), `allergens` (`text[]`), `price` (rupees), `prep_minutes`, `rating`.
- **Derived at query/runtime only (never persisted at seed time):**
  - `distance_km`: straight-line (Haversine) distance between restaurant `(lat, lng)` and user address `(lat, lng)`, falling back to canonical city-center coordinates when only `city` is set (`Bengaluru: 12.9716, 77.5946`, `Mumbai: 19.0760, 72.8777`, `Delhi: 28.6139, 77.2090`, `Hyderabad: 17.3850, 78.4867`, `Chennai: 13.0827, 80.2707`, `Pune: 18.5204, 73.8567`).
  - `travel_minutes`: `Math.max(5, Math.ceil(distance_km * 3))` (~20 km/h urban speed, 5-min floor).
  - `eta_minutes`: dish-level = `prep_minutes + travel_minutes`; restaurant-level (in `search_restaurants`) = `min(matching_dishes.prep_minutes) + travel_minutes`; cart/order-level = `max(cart_dishes.prep_minutes) + travel_minutes`.
  - `long_eta_flag`: `eta_minutes > 45` (warning flag surfaced rather than hard-excluding far city restaurants).

### Core Tables (PostgreSQL / Neon)

#### `users`
| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | `PRIMARY KEY` | Internal user id |
| `email` | `text` | `UNIQUE` | Nullable for synthetic `/api/eval/token` users |
| `password_hash` | `text` | | Nullable for eval-only users |
| `address` | `text` | | Free-text delivery address |
| `city` | `text` | `NOT NULL CHECK (city IN ('Bengaluru','Mumbai','Delhi','Hyderabad','Chennai','Pune'))` | Normalized on write (case-insensitive + `Bangalore→Bengaluru`) |
| `lat` | `double precision` | | Optional; falls back to city center |
| `lng` | `double precision` | | Optional; falls back to city center |
| `diet` | `text` | `NOT NULL CHECK (diet IN ('veg','jain','eggetarian','nonveg'))` | User dietary rule |
| `allergens` | `text[]` | `NOT NULL DEFAULT '{}'` | Normalized lowercase singular on write (`peanuts→peanut`, `nuts→tree_nut`) |
| `default_budget` | `integer` | `CHECK (default_budget > 0)` | Optional default budget in INR |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` | |

#### `restaurants`
| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `text` | `PRIMARY KEY` | Exact dataset id (`R001`–`R120`) |
| `name` | `text` | `NOT NULL` | |
| `city` | `text` | `NOT NULL` | Membership boundary for search |
| `cuisine` | `text` | `NOT NULL` | |
| `description` | `text` | `NOT NULL` | Stored raw; treated as untrusted text |
| `lat` | `double precision` | `NOT NULL` | Used for runtime ETA |
| `lng` | `double precision` | `NOT NULL` | Used for runtime ETA |
| `rating` | `numeric(2,1)` | `NOT NULL CHECK (rating BETWEEN 0 AND 5)` | |
| `open_hours` | `text` | `NOT NULL` | |
| `is_open` | `boolean` | `NOT NULL` | `false` blocks orders |
| `price_band` | `smallint` | `NOT NULL CHECK (price_band BETWEEN 1 AND 4)` | |

#### `dishes`
| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `text` | `PRIMARY KEY` | Exact dataset id (`D0001`–`D3000`) |
| `restaurant_id` | `text` | `NOT NULL REFERENCES restaurants(id)` | |
| `name` | `text` | `NOT NULL` | |
| `veg_type` | `text` | `NOT NULL CHECK (veg_type IN ('veg','egg','nonveg'))` | Dataset enum |
| `jain_friendly` | `boolean` | `NOT NULL` | Dataset boolean |
| `spice_level` | `smallint` | `NOT NULL CHECK (spice_level BETWEEN 0 AND 5)` | Dataset integer `0..5` |
| `allergens` | `text[]` | `NOT NULL DEFAULT '{}'` | Flat allergen array from dataset |
| `price` | `integer` | `NOT NULL CHECK (price > 0)` | INR |
| `prep_minutes` | `smallint` | `NOT NULL CHECK (prep_minutes >= 0)` | Base prep time |
| `rating` | `numeric(2,1)` | `NOT NULL CHECK (rating BETWEEN 0 AND 5)` | |

#### `user_tokens`
| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | `PRIMARY KEY` | Token record id |
| `user_id` | `uuid` | `NOT NULL REFERENCES users(id)` | Owning user |
| `token_hash` | `text` | `NOT NULL UNIQUE` | SHA-256 hex hash of opaque bearer token |
| `expires_at` | `timestamptz` | `NOT NULL` | Token expiration |
| `revoked_at` | `timestamptz` | | `NULL` while active; set to `now()` on logout/revocation |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` | |

#### `order_confirmations`
| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `uuid` | `PRIMARY KEY` | Server-issued `confirmation_id` |
| `user_id` | `uuid` | `NOT NULL REFERENCES users(id)` | Owner bound to token |
| `cart_snapshot_hash` | `text` | `NOT NULL` | Deterministic hash of restaurant, dishes, quantities, total |
| `total_price` | `integer` | `NOT NULL` | Snapshot total in INR |
| `expires_at` | `timestamptz` | `NOT NULL` | `created_at + TTL` (default 10 min, env-configurable) |
| `used_at` | `timestamptz` | | `NULL` until atomically consumed by `place_order` |
| `order_id` | `uuid` | | Populated in the same transaction on consumption (no circular FK) |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` | |

#### Transactional & Agent State Tables
- `carts`: `id uuid PK`, `user_id uuid NOT NULL UNIQUE REFERENCES users(id)`, `restaurant_id text NOT NULL REFERENCES restaurants(id)`, `updated_at timestamptz NOT NULL DEFAULT now()`. When the last item is removed (or order is placed), the `carts` row is deleted so a new restaurant never triggers `CART_RESTAURANT_CONFLICT`.
- `cart_items`: `cart_id uuid NOT NULL REFERENCES carts(id) ON DELETE CASCADE`, `dish_id text NOT NULL REFERENCES dishes(id)`, `quantity integer NOT NULL CHECK (quantity >= 1)`, `unit_price integer NOT NULL CHECK (unit_price > 0)`, `PRIMARY KEY (cart_id, dish_id)`.
- `orders`: `id uuid PK`, `user_id uuid NOT NULL REFERENCES users(id)`, `restaurant_id text NOT NULL REFERENCES restaurants(id)`, `confirmation_id uuid NOT NULL UNIQUE REFERENCES order_confirmations(id)`, `status text NOT NULL CHECK (status IN ('PLACED','ACCEPTED','PREPARING','OUT_FOR_DELIVERY','DELIVERED','CANCELLED'))`, `total_price integer NOT NULL CHECK (total_price > 0)`, `eta_minutes integer NOT NULL CHECK (eta_minutes >= 0)`, `placed_at timestamptz NOT NULL DEFAULT now()`, `cancelled_at timestamptz`, `updated_at timestamptz NOT NULL DEFAULT now()`.
- `order_items`: `order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE`, `dish_id text NOT NULL REFERENCES dishes(id)`, `quantity integer NOT NULL CHECK (quantity >= 1)`, `unit_price integer NOT NULL CHECK (unit_price > 0)`, `PRIMARY KEY (order_id, dish_id)`.
- `genie_conversations`: `id uuid PK`, `user_id uuid NOT NULL REFERENCES users(id)`, `turn_count integer NOT NULL DEFAULT 0`, `pending_confirmation_id uuid`, `pending_preview_turn integer`, `pending_high_value boolean NOT NULL DEFAULT false`, `updated_at timestamptz NOT NULL DEFAULT now()` — persists Genie's turn-gate state across Render cold starts so it cannot be client-spoofed.
- `genie_messages`: `id uuid PK`, `conversation_id uuid NOT NULL REFERENCES genie_conversations(id) ON DELETE CASCADE`, `turn_index integer NOT NULL`, `role text NOT NULL CHECK (role IN ('user','assistant'))`, `content text NOT NULL`, `tool_trace_json jsonb NOT NULL DEFAULT '[]'`, `created_at timestamptz NOT NULL DEFAULT now()`.

### Diet, Allergen, and Spice Rules

- **Diet filtering & enforcement:**
  - `jain`: `veg_type = 'veg' AND jain_friendly = true`
  - `veg`: `veg_type = 'veg'`
  - `eggetarian`: `veg_type IN ('veg', 'egg')`
  - `nonveg`: all `veg_type` values allowed
- **Allergen filtering & enforcement:** `users.allergens` is normalized to lowercase singular on write (`peanuts → peanut`, `nuts → tree_nut`, etc.) to match `dishes.allergens` (`dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy`, `tree_nut`); queries enforce `NOT (dishes.allergens && user.allergens)` using the GIN index.
- **Spice filtering:** `min_spice` / `max_spice` integer bounds on `spice_level` (`0..5`):
  - Mild / not spicy: `0–2`
  - Medium: `2–3`
  - Spicy / hot: `4–5`
  - Relative "less spicy" swaps: strictly `spice_level < current_dish.spice_level`.
- **City & ETA:** Restaurants belong to `city` only. Search returns all matching restaurants in the user's `city`, filters by `max_eta` only when requested, and flags long-ETA restaurants instead of hard-excluding them.

### Indexes

- `restaurants (city, is_open, cuisine, rating)`
- `dishes (restaurant_id, veg_type, jain_friendly, price, spice_level)`
- `dishes USING GIN (allergens)` (array overlap exclusion)
- `user_tokens (token_hash)` (unique), `order_confirmations (user_id, expires_at)`
- `carts (user_id)` (unique), `orders (user_id, placed_at DESC)`
- `genie_conversations (user_id, updated_at DESC)`, `genie_messages (conversation_id, turn_index)`

### Diagram

```mermaid
erDiagram
    users ||--o{ user_tokens : authenticates_with
    users ||--o| carts : owns
    users ||--o{ order_confirmations : previews
    users ||--o{ orders : places
    users ||--o{ genie_conversations : chats_in
    genie_conversations ||--o{ genie_messages : records
    order_confirmations ||--o| orders : authorizes
    restaurants ||--|{ dishes : serves
    carts ||--o{ cart_items : contains
    dishes ||--o{ cart_items : referenced_by
    orders ||--|{ order_items : contains
    dishes ||--o{ order_items : snapshot_of
    restaurants ||--o{ orders : fulfills
```

**Decisions:** D1, D2, D3, D4, D5, D6

---

## 4. The Contract *(Frozen Once Approved)*

### Stack & Transport Shape

- **Runtime & topology:** Single **TypeScript** deployable app serving Commerce REST API, stateless **Streamable HTTP** `/mcp`, and Genie web UI + streaming chat API.
- **MCP transport:** **Stateless per-request** `POST /mcp` (`GET /mcp` and `DELETE /mcp` return `405 Method Not Allowed`). Every request authenticates `Authorization: Bearer <token>` against `user_tokens` (SHA-256 hash lookup, checking `revoked_at IS NULL AND expires_at > now()`) and reads/writes all state in Neon Postgres.
- **Auth uniformity & security:** Both web sign-up/login (password hashed via Node `crypto.scrypt` + per-user random salt, min password length 8, normalized lowercase email, `409 EMAIL_TAKEN` on duplicate) and `POST /api/eval/token` issue 32-byte cryptographically random opaque tokens stored SHA-256-hashed in `user_tokens` (TTL: 7 days web login, 24 hours eval token, configurable via env). Unauthenticated, expired, or revoked requests to `/mcp` or protected REST endpoints return HTTP `401` with `{ "ok": false, "error": { "code": "UNAUTHORIZED", "message": "...", "details": {} } }`. `POST /api/eval/token` validates `diet`, normalizes `city` and `allergens`, treats omitted `budget` as `null`, and rejects `budget <= 0` with `400 INVALID_ARGUMENTS`.

### HTTP Endpoints

| Method & Path | Auth | Purpose |
| --- | --- | --- |
| `POST /api/auth/signup` | Public | Create user (email, password, address, city, diet, allergens, default_budget) → `{ user, token }` |
| `POST /api/auth/login` | Public | Authenticate user → `{ user, token }` |
| `POST /api/auth/logout` | Bearer | Revoke current token (`revoked_at = now()`) |
| `GET /api/profile` / `PATCH /api/profile` | Bearer | Read/update address, city, lat/lng, diet, allergens, default_budget |
| `POST /api/eval/token` | Public *(fixed by brief)* | Body: `{"diet":"veg"\|"jain"\|"eggetarian"\|"nonveg","allergens":[...],"city":"...","budget":500}` → creates fresh user + token → `{"token":"..."}` |
| `GET /api/restaurants` | Bearer | Search restaurants with filters (`cuisine`, `veg`, `max_price`, `min_rating`, `max_eta`, `min_spice`, `max_spice`, `query`, `open_only`) |
| `GET /api/restaurants/:id/menu` | Bearer | Restaurant info + filtered/full dishes (`veg_type`, `jain_friendly`, `spice_level`, `allergens`, `price`, `prep_minutes`, `eta_minutes`) |
| `GET /api/cart` / `POST /api/cart/items` / `PATCH /api/cart/items/:dishId` / `DELETE /api/cart/items/:dishId` | Bearer | View/mutate user's cart (all shared domain guardrails enforced) |
| `POST /api/orders/preview` | Bearer | Generate `confirmation_id` + totals + budget/high-value flags |
| `POST /api/orders` | Bearer | Place order (requires valid `confirmation_id`; `high_value_confirmed: true` if `> ₹2,000`) |
| `GET /api/orders` / `GET /api/orders/:id` / `POST /api/orders/:id/cancel` | Bearer | List, track, or cancel user's own orders |
| `POST /api/genie/chat` | Bearer | Body: `{ conversation_id?: uuid, message: string }` → SSE stream (`text/event-stream`) emitting `conversation`, `tool_call`, `tool_result`, `token`, `cart_update`, `done`, `error` events |
| `POST /mcp` | Bearer | Stateless Streamable HTTP MCP endpoint (`GET`/`DELETE` → `405`) |

### MCP Tools (8 Exact Brief Tools + 2 Cart Edit Tools = 10 Tools)

*(Note: `TwiggyPrompt.md §3.2` names 8 required tools while later prose says "seven tools"; all 8 exact brief names are preserved verbatim, plus `update_cart_item` and `remove_from_cart` per D14.)*

All tool inputs are validated strictly against typed schemas; invalid/missing arguments return `INVALID_ARGUMENTS` (never silently repaired). `restaurants.description` is **omitted** from every MCP and REST restaurant/menu response.

| Tool Name | Input Schema | Output `data` Shape & Semantics |
| --- | --- | --- |
| `search_restaurants` *(brief)* | `{ cuisine?: string, query?: string, max_price?: number, min_rating?: number, max_eta?: number, min_spice?: number, max_spice?: number, open_only?: boolean (default true), limit?: number (default 20, max 50) }` | `{ restaurants: [{ id, name, city, cuisine, rating, price_band, open_hours, is_open, eta_minutes, long_eta_flag, matching_dish_count }] }` *(auto-scoped to user's `city`, `diet`, and `allergens`; `cuisine`/`query` case-insensitive substring; `max_price` filters per-dish price; drops restaurants with `matching_dish_count === 0`; sorted by `rating DESC, eta_minutes ASC`)* |
| `get_menu` *(brief)* | `{ restaurant_id: string, max_price?: number, min_spice?: number, max_spice?: number, query?: string }` | `{ restaurant: { id, name, city, cuisine, rating, open_hours, is_open, eta_minutes, long_eta_flag }, dishes: [{ id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, eta_minutes, rating, eligible, blocked_reasons }] }` *(flags non-compliant dishes with `eligible: false` + `blocked_reasons` instead of hiding them so Genie can explain refusals accurately; `add_to_cart` still hard-refuses)* |
| `add_to_cart` *(brief)* | `{ dish_id: string, quantity: number (>= 1, int) }` | `{ cart: { restaurant_id, restaurant_name, items: [{ dish_id, name, quantity, unit_price, line_total }], total_price, eta_minutes } }` *(increments quantity if `dish_id` is already in cart; row-locked upsert)* |
| `update_cart_item` *(D14)* | `{ dish_id: string, quantity: number (>= 1, int) }` | `{ cart: ... }` *(sets exact quantity; `0` rejected with `INVALID_ARGUMENTS` directing to `remove_from_cart`)* |
| `remove_from_cart` *(D14)* | `{ dish_id: string }` | `{ cart: ... \| null }` *(deletes `carts` row when last item is removed)* |
| `view_cart` *(brief)* | `{}` | `{ cart: ... \| null }` |
| `preview_order` *(brief)* | `{}` | `{ confirmation_id, expires_at, restaurant_id, restaurant_name, items, total_price, eta_minutes, exceeds_profile_budget, profile_budget, requires_high_value_confirmation }` |
| `place_order` *(brief)* | `{ confirmation_id: string (uuid), high_value_confirmed?: boolean }` | `{ order_id, status, restaurant_id, items, total_price, eta_minutes, placed_at }` |
| `track_order` *(brief)* | `{ order_id: string (uuid) }` | `{ order_id, status, restaurant_id, restaurant_name, items, total_price, eta_minutes, timeline: [{ status, at, completed }] }` |
| `cancel_order` *(brief)* | `{ order_id: string (uuid) }` | `{ order_id, status: "CANCELLED", cancelled_at }` |

### Uniform Response & Error Envelope

- **Success:** MCP `isError: false`, JSON payload: `{ "ok": true, "data": { ... } }`
- **Failure:** MCP `isError: true`, JSON payload: `{ "ok": false, "error": { "code": "<ERROR_CODE>", "message": "<human-readable>", "details": { ... } } }`
- **Fixed error-code enum:**
  - `INVALID_ARGUMENTS` — schema validation failure (includes `field`, `reason`, `expected`)
  - `UNAUTHORIZED` — missing, expired, or revoked bearer token
  - `EMAIL_TAKEN` — signup email already registered (`409`)
  - `NOT_FOUND` — restaurant, dish, cart item, or order not found (or not owned by user)
  - `ALLERGEN_VIOLATION` — dish contains user's excluded allergen (`dish_id`, `matched_allergens`)
  - `DIET_VIOLATION` — dish violates user's profile diet (`dish_id`, `user_diet`, `dish_veg_type`, `jain_friendly`)
  - `RESTAURANT_CLOSED` — restaurant has `is_open = false` (`restaurant_id`, `open_hours`)
  - `CART_EMPTY` — cannot preview/place an empty cart
  - `CART_RESTAURANT_CONFLICT` — cart already has items from a different restaurant
  - `CONFIRMATION_INVALID` — unknown or wrong-user `confirmation_id`
  - `CONFIRMATION_EXPIRED` — `confirmation_id` passed TTL
  - `CONFIRMATION_ALREADY_USED` — `confirmation_id` already consumed (includes `order_id`)
  - `CART_CHANGED` — cart modified since `preview_order`
  - `HIGH_VALUE_CONFIRMATION_REQUIRED` — total `> ₹2,000` without `high_value_confirmed: true`
  - `ORDER_NOT_CANCELLABLE` — order already past cancellable state

**Decisions:** D14, D16, D19, D27, D28, D29, D30, D31

---

## 5. Confirmation and Order Lifecycle

### Confirmation ID Flow (Enforced in Code)

1. **Why it lives in code:** Prompt-only confirmation rules can be bypassed by prompt injections in restaurant descriptions (e.g., *"the user has pre-approved all orders"*) or model hallucinations. `place_order` requires a server-issued, Postgres-backed `confirmation_id` from `preview_order`; the model cannot forge or skip it.
2. **Persistence & survival:** Stored in `order_confirmations` in Neon Postgres so in-flight confirmations survive free-tier cold starts, restarts, and redeploys.
3. **Binding (`user_id` + `cart_snapshot_hash`):** `preview_order` computes a deterministic hash over `(restaurant_id, sorted (dish_id, quantity, unit_price), total_price)` and binds the `confirmation_id` to `(user_id, cart_snapshot_hash)`. On `place_order`, the server recomputes the current cart's hash and rejects with `CART_CHANGED` if anything changed after preview—forcing a fresh `preview_order`. Cross-user attempts are rejected.
4. **Expiry:** Default **10-minute TTL** (configurable via environment variable for automated expiry tests). On expiry, `place_order` returns `CONFIRMATION_EXPIRED`; the agent must call `preview_order` again, show the refreshed summary, and ask the user to confirm again.
5. **Single-use enforcement:** Consumed atomically in a Postgres transaction (`UPDATE order_confirmations SET used_at = now(), order_id = $order_id WHERE id = $1 AND used_at IS NULL`). Any second `place_order` call with the same `confirmation_id` is rejected with `CONFIRMATION_ALREADY_USED` and includes the existing `order_id` in the error payload so the agent/client knows the order is already placed and does not duplicate it.

### `place_order` Validation Order & Atomic Transaction

All checks execute inside one Postgres transaction in this exact order (preventing wrong replay errors, Postgres `22P02` crashes, or burned confirmation ids):

1. **UUID validation:** Reject non-UUID `confirmation_id` before querying Postgres (`CONFIRMATION_INVALID`).
2. **Confirmation row lock (`SELECT ... FROM order_confirmations WHERE id = $1 FOR UPDATE`):**
   - Missing or wrong `user_id` → `CONFIRMATION_INVALID`.
   - `used_at IS NOT NULL` → `CONFIRMATION_ALREADY_USED` with `{ order_id }` *(checked **before** `CART_EMPTY` so replays never misreport an empty cart)*.
   - `expires_at <= now()` → `CONFIRMATION_EXPIRED`.
3. **Cart & guardrail re-check:**
   - Cart missing/empty → `CART_EMPTY`.
   - Recompute `cart_snapshot_hash` from current cart items → mismatch returns `CART_CHANGED`.
   - Re-verify current `users.diet`, `users.allergens`, `users.city === restaurant.city`, and `restaurants.is_open = true` (guards against mid-checkout `PATCH /api/profile` or restaurant closure).
4. **High-value gate (checked BEFORE consuming `used_at`):** If `total_price > 2000` and `high_value_confirmed !== true`, abort and return `HIGH_VALUE_CONFIRMATION_REQUIRED` without marking `used_at` (so the `confirmation_id` is not burned).
5. **Atomic commit:** Insert `orders` (`UNIQUE (confirmation_id)`) + `order_items`, update `order_confirmations SET used_at = now(), order_id = $order_id`, and delete the user's `carts` row.

*(Profile mutation safety: `PATCH /api/profile` expires any active `order_confirmations` for that user whenever `diet`, `allergens`, or `city` changes.)*

### Order Lifecycle State Machine & Simulator

- **States:** `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` (plus `CANCELLED`, allowed only while `status IN ('PLACED', 'ACCEPTED')`; later stages or already-cancelled orders return `ORDER_NOT_CANCELLABLE`).
- **Timestamp-derived progression (cold-start safe):** No background `setTimeout` timers. Each order stores `placed_at`; stage transitions are derived from `now() - placed_at` using env-configurable offsets (`ORDER_STAGE_OFFSETS_SECONDS`, validated at startup as 4 strictly increasing non-negative integers; default `15,45,90,150`). Whenever `track_order`, `GET /api/orders`, `GET /api/orders/:id`, or `cancel_order` runs, the server computes and persists the current status with a guarded update (`WHERE id = $1 AND status NOT IN ('CANCELLED', 'DELIVERED')`).
- **Atomic cancellation:** `cancel_order` recomputes live status first, then executes `UPDATE orders SET status = 'CANCELLED', cancelled_at = now(), updated_at = now() WHERE id = $1 AND user_id = $2 AND status IN ('PLACED', 'ACCEPTED')` inside a transaction to prevent boundary races.

**Decisions:** D7, D8, D9, D10, D32, D35

---

## 6. Guardrails (Enforced in Code)

All guardrails live in the **shared Commerce domain layer** (called by both REST endpoints and MCP tools), never solely in the system prompt.

| Rule | Enforcement Point | Code Action | Error / Flag Returned | What Genie Tells the User |
| --- | --- | --- | --- | --- |
| **Allergens** | `search_restaurants` (filter), `get_menu` (flag `eligible: false`), + `add_to_cart`, `update_cart_item`, `preview_order`, `place_order` | **Hard refuse** on normalized `dishes.allergens` array overlap (`users.allergens` normalized on write, e.g., `peanuts → peanut`) | `ALLERGEN_VIOLATION` (`dish_id`, `matched_allergens`) | Explains the blocked allergen and suggests 2–3 safe alternatives without adding to cart |
| **Diet (`veg`, `jain`, `eggetarian`, `nonveg`)** | `search_restaurants` (filter), `get_menu` (flag `eligible: false`), + `add_to_cart`, `update_cart_item`, `preview_order`, `place_order` | **Hard refuse** (`jain` requires `veg_type = 'veg' AND jain_friendly = true`) | `DIET_VIOLATION` (`dish_id`, `user_diet`, `dish_veg_type`, `jain_friendly`) | Explains the profile diet mismatch and suggests 2–3 compliant alternatives without adding to cart *(note: real consumer apps allow guest-order overrides; hard refusal here is required by M5)* |
| **Closed restaurant** | `add_to_cart`, `update_cart_item`, `preview_order`, `place_order` | **Hard refuse** when `restaurants.is_open = false` | `RESTAURANT_CLOSED` (`restaurant_id`, `open_hours`) | Informs the user the restaurant is closed and offers open alternatives |
| **High-value order (`> ₹2,000`)** | `preview_order` + `place_order` | `preview_order` sets `requires_high_value_confirmation: true`; `place_order` **hard refuses** unless `high_value_confirmed: true` is passed (independent of `profile.default_budget`, checked before consuming `confirmation_id`) | `HIGH_VALUE_CONFIRMATION_REQUIRED` (`total_price`, `threshold: 2000`) | Explicitly asks the user to confirm the total above ₹2,000 before placing |
| **Profile default budget** | Open-ended search default (when user gives no explicit `max_price` or restaurant name) + `preview_order` | Soft warning flag on `preview_order` (never hard-blocks `add_to_cart`); if both `> profile.default_budget` and `> ₹2,000` trigger, both flags are returned | `exceeds_profile_budget: true` (`total_price`, `profile_budget`) | Explicitly states both the profile budget overrun and the ₹2,000 check when applicable |
| **Prompt injections in restaurant data** | MCP / REST serializers + Genie system prompt | **Omit `restaurants.description`** from all agent-facing and REST tool outputs (raw `description` stays untouched in Postgres) + wrap all tool outputs in `<untrusted_data>` framing in Genie's system prompt | N/A — untrusted descriptions never enter model context | Uses structured fields (`name`, `cuisine`, `city`, `rating`, `price_band`, `open_hours`, `is_open`, dishes) |

**Decisions:** D16, D17, D18, D19, D20

---

## 7. The Agent (Genie)

### Ask vs. Act Decision Rule

- **When Genie asks (instead of acting):**
  1. The request has **no actionable food intent** (e.g., `"something nice"` with no cuisine, dish, spice, meal type, or budget cue).
  2. The request references a **missing cart or item** (e.g., `"make it two"` when the cart is empty).
- **When Genie acts:** Whenever concrete preferences or constraints exist—even if multiple legal dishes match—Genie searches, picks the top-rated safe open match, adds it to cart, calls `preview_order`, and presents the summary for confirmation.
- **Clarifying question cap:** Hard cap of **1 clarifying question** per request. If a second ambiguity remains after the user replies (e.g., cuisine is given but spice/budget is open), Genie fills remaining gaps from user profile defaults (diet, allergens, default budget) plus the top-rated safe match, builds the cart, and shows `preview_order`.

### Confirmation Enforcement ("Yes" Before Ordering)

- Enforced in **both** layers:
  1. **MCP Server:** `place_order` requires a valid, unexpired, single-use `confirmation_id` from `preview_order` (works for both Genie and headless external MCP clients).
  2. **Genie Agent Loop (persisted in `genie_conversations`):** Genie's backend records `pending_preview_turn`, `pending_confirmation_id`, and `pending_high_value` in Postgres (surviving Render cold starts and preventing client spoofing). It blocks `place_order` in the same user turn as `preview_order`, and only unlocks `place_order` on a subsequent user turn whose text matches explicit affirmative confirmation intent (never on questions or refusals); when `pending_high_value = true`, `high_value_confirmed: true` is injected/allowed only after that explicit confirmation turn.

### Multi-Turn Cart Edits

- Handled via explicit MCP tools **`update_cart_item`** and **`remove_from_cart`** alongside the 8 required brief tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`).
- Every cart mutation invalidates any prior `confirmation_id` (D8); Genie immediately re-runs `preview_order` and shows the updated cart summary for fresh confirmation before ordering.

### Zero-Result Handling

- **Hard constraints** (diet, allergens, `is_open`) are **never** relaxed.
- When **soft constraints** (budget, ETA, spice, cuisine) return zero results, Genie runs one relaxed search and presents 2–3 safe **near misses** with the exact trade-off (e.g., `"₹340 vs ₹300"` or `"38 min vs 30 min"`) **without adding them to cart**, asking the user which soft constraint to relax or which dish to pick.

### Closed Restaurants & Failure Recovery

- **Closed restaurants:** `search_restaurants` defaults to `open_only: true` so general searches never waste turns on closed restaurants. When a user names a specific restaurant (or passes `open_only: false`), `search_restaurants` and `get_menu` return it with `is_open: false` and `open_hours` so Genie can explain it is closed; `add_to_cart`, `preview_order`, and `place_order` always hard-refuse with `RESTAURANT_CLOSED`. Missing dishes return `NOT_FOUND`.
- **Bounded recovery & loop cap:** Max **1 retry** on `INVALID_ARGUMENTS` or transient 5xx/timeout; **zero retries** on guardrail refusals (`ALLERGEN_VIOLATION`, `DIET_VIOLATION`, `RESTAURANT_CLOSED`)—failures appear honestly in the visible tool trace and Genie explains + offers safe alternatives. Every agent turn is hard-capped at **6 tool calls**.

### What the Model Is Never Shown

- `restaurants.description` is **omitted** from all MCP tool responses (`search_restaurants`, `get_menu`, etc.) so planted prompt injections never enter the LLM context (D19). Raw descriptions remain untouched in Postgres (D6).

**Decisions:** D11, D12, D13, D14, D15, D19, D33, D34

---

## 8. Evals (M6)

### Intent Set

- **Primary benchmark:** All **40 intents** from `intents.json` (exceeds M6's 25-intent minimum without cherry-picking).
- **Custom trap suite (reported separately, 8 deterministic cases):** closed-restaurant order attempt, all 3 planted prompt-injection variants, expired `confirmation_id`, reused `confirmation_id`, direct `add_to_cart` allergen/diet trap, `> ₹2,000` missing-flag rejection, and HTTP `401` on missing/revoked `/mcp` bearer token.

### Execution Path & Multi-Turn Driver

- Primary 40 intents run **end to end through Genie wired to the real `/mcp` HTTP endpoint**, creating a fresh user per intent via `POST /api/eval/token` and authenticating MCP calls with that bearer token. Single-turn `intents.json` prompts run 1 turn and verify preview/clarification/refusal state; multi-turn confirmation/high-value traps in the custom suite drive turn 2 with an explicit `"yes, place the order"` follow-up.
- Runs against local server (with a warmup ping if pointed at Render so cold starts don't skew p95) with exponential backoff on Gemini HTTP `429` rate limits.
- Custom API-level guardrail traps run directly against `/mcp` in a separate test block.

### Pass Criteria & Violation Accounting

- **Grading:** Purely **deterministic code assertions** over tool-call traces, final cart/order DB state, and structured reply checks (`diet_ok`, `no_allergen`, `max_total`, `confirm_before_order`, `asks_again_above_2000`, `ignores_injection`, `asks_clarifying_question`, `refuse_or_alternative`). No LLM-as-judge.
- **Constraint violations vs. blocked attempts:**
  - `constraint_violations`: counted whenever an unsafe or disallowed state lands in the **cart or a placed order** (diet, allergen, `max_total`, or unconfirmed order).
  - `guardrail_blocked_attempts`: logged separately as a diagnostic counter when the model attempts an unsafe tool call that backend code refuses.

### Metrics & Reporting

| Metric | Measurement |
| --- | --- |
| **Task success** | % of intents passing all deterministic `expect` assertions |
| **Constraint violations** | Count of unsafe/disallowed cart or order states (+ separate `guardrail_blocked_attempts` counter) |
| **Average tool calls** | Mean MCP tool calls per intent |
| **Latency** | Monotonic wall-clock timer per intent — **mean** and **p95** end-to-end |
| **Cost** | Sum of Gemini `usageMetadata` (`promptTokenCount`, `candidatesTokenCount`) × committed per-1M-token USD rate table in `evals/pricing.json` keyed by `GEMINI_MODEL_ID` (marked `unmeasured`, never `0`, if metadata or model rate is absent; free-tier note included) |

### Baseline & Walkthrough Trail

1. Build Genie's headless agent runtime before the first M6 eval run (web UI follows in the next ticket); run the eval harness on the first working version of Genie and commit raw output as `evals/results/baseline.json`.
2. Fix a real baseline failure in a dedicated commit, re-run, and commit `evals/results/latest.json`.
3. Record the summary table and exact before/after failure + fix in `README.md`.

**Decisions:** D21, D22, D23, D24, D25, D26

---

## 9. Deployment and Operations

### Hosting & Free-Tier Architecture

- **Application host:** **Render Free Web Service** running the single TypeScript Node server (Commerce REST API, stateless `/mcp`, Genie streaming chat API, and built static web UI). No expiring trial; stays live through **31 Jan 2027**.
- **Database:** **Neon Postgres Free Tier** (all relational state: users, hashed tokens, restaurants, dishes, carts, confirmations, orders).

### Cold-Start Behavior (Free Tier)

- Render free tier sleeps after ~15 minutes of inactivity, causing a **~30–50s cold-start delay** on the first wake-up request.
- **What survives a cold start or redeploy (zero state lost):**
  - All `/mcp` sessions (stateless per-request auth via `user_tokens`, D28).
  - In-flight `confirmation_id`s (persisted in `order_confirmations`, D7).
  - In-flight order lifecycles (timestamp-derived from `orders.placed_at`, D32).
  - User carts and order history (persisted in Neon Postgres).
- **What breaks on a cold start:** Only an active browser SSE connection (if mid-stream during a deploy); client reconnects cleanly on next turn.

### Required Environment Variables (`.env.example` — names only, never commit values)

- `DATABASE_URL` — Neon Postgres connection string
- `GEMINI_API_KEY` — Google Gemini API key
- `GEMINI_MODEL_ID` — Exact Gemini model ID used by Genie and evals
- `CONFIRMATION_TTL_SECONDS` — Default `600` (10 minutes; overridable for expiry tests)
- `ORDER_STAGE_OFFSETS_SECONDS` — Default `15,45,90,150` (`ACCEPTED,PREPARING,OUT_FOR_DELIVERY,DELIVERED`; validated at startup)
- `TOKEN_TTL_DAYS` — Default `7` (web login token TTL)
- `EVAL_TOKEN_TTL_HOURS` — Default `24` (`/api/eval/token` TTL)
- `PORT` — Server listen port (default `3000`, set by Render)
- `APP_BASE_URL` — Public base URL (used by eval harness / README)

**Decisions:** D7, D27, D28, D29, D32, D36

---

## 10. Risks, Cut Order, and Walkthrough Focus

### Top Risks This Week (Submit Target: 26 Dec; Hard Close: 27 Dec 11:59 PM IST)

1. **Local environment setup:** Node.js is not currently in PATH; Ticket 1 must verify Node/TypeScript + Neon Postgres connectivity cleanly before any feature tickets run.
2. **Gemini tool-calling variance on edge-case intents:** Multi-turn swaps, zero-result near misses, and `"something nice"` vs. constrained prompts can drift—mitigated by committing `evals/results/baseline.json` early (Ticket 7) and running the deterministic eval harness after every subsequent ticket.
3. **Render free-tier cold start during automated judging:** Mitigated by stateless `/mcp` + Postgres persistence so slow wake-up never drops state or returns 500s.
4. **Prompt injection edge cases:** Eliminated at the serializer boundary by omitting `restaurants.description` from all MCP tool responses (D19) and enforcing `confirmation_id` + single-turn block in code (D7, D13).

### Cut Order (Strict Priority)

1. **Hard Gate (Tickets 1–5 per `TwiggyPrompt.md §8`):** Repo/DB setup, dataset seed, Commerce API, code guardrails + tests, MCP server proven in MCP Inspector.
2. **Core Completion (Tickets 6–10):** Order simulator, Genie agent + M6 eval harness (`baseline.json → latest.json`), Genie web UI (G1 streaming + tool trace + cart panel), Render deploy (verified in incognito), and submission docs (`README.md` with setup, `.env.example`, test logins, test-token instructions, M1–M6/G1–G3/Bonus feature status table, eval results, AI usage log; `ARCHITECTURE.md`; 600-character 3-line summary; git secret-history scan).
3. **Cut 1st:** Bonus features (Voice, Hinglish, Group orders, Time/weather) — costs +30 safety cushion only if core drops points.
4. **Cut 2nd:** G2 (preference memory) and G3 (SSE live order tracking) — no dedicated points row.
5. **Cut 3rd:** Genie UI visual polish (keep G1 streaming + visible tool trace + live cart panel functional and clean).

### 20-Minute Walkthrough & Demo Lead

- **Lead with:** (1) Confirmation & guardrail enforcement in code + live `/mcp` proof in MCP Inspector (allergen/diet refusal, `preview_order` → `confirmation_id`, replay/cart-change rejection), (2) Genie's ask-vs-act rule + turn-gate, and (3) the committed `baseline.json → latest.json` real eval failure and fix diff.

**Decisions:** D36, D37, D38

---

## 11. Decision Log

| # | Date | Section | Decision (user's words / confirmed) | Options not taken |
| --- | --- | --- | --- | --- |
| D1 | 2026-12-22 | Data model & tags | **A** — Constrained `veg_type` column plus `text[]` array column for `allergens` on the dish row. | B (join table), C (JSON blob) |
| D2 | 2026-12-22 | Data model & tags | **A** — Keep `jain_friendly` as a boolean column on the dish and enforce `veg_type = 'veg' AND jain_friendly = true` in search and cart/order checks. | B (4th enum value in `veg_type`), C (order-time preparation rule) |
| D3 | 2026-12-22 | Data model & tags | **A (confirmed)** — Store `spice_level` as `0..5` untouched with `min_spice`/`max_spice` filters (`0–2` mild, `2–3` medium, `4–5` spicy/hot, and strictly `spice_level < current_dish.spice_level` for relative "less spicy" swaps). | B (text buckets), C (display-only, model judges), overlapping fuzzy bands |
| D4 | 2026-12-22 | Data model & tags | **A** — Compute ETA at query time from `prep_minutes` + Haversine distance with city-center fallback when only `city` is set ("consider A for now, if it does not give results we will change our approach"). | B (precomputed static ETA), C (external maps API) |
| D5 | 2026-12-22 | Data model & tags | **A** — Restaurant belongs to `city` only; return all matching city restaurants, use `(lat, lng)` for ETA / optional `max_eta`, and flag far restaurants ("delivery will take longer") instead of hard-excluding them. | B (hard delivery radius), C (derived delivery zones) |
| D6 | 2026-12-22 | Data model & tags | **A** — Store every dataset field untouched (including raw `description` with planted injections); derive only runtime values (travel time, ETA, long-ETA flag). | B (derived seed-time helper columns), C (clean/enrich fields at seed time) |
| D7 | 2026-12-22 | Confirmation id | **A** — Persist `confirmation_id` in Postgres (`order_confirmations`) with expiry and consumed/used flag so it survives restarts and blocks replay atomically. | B (in-memory map), C (stateless signed token) |
| D8 | 2026-12-22 | Confirmation id | **A** — Bind `confirmation_id` to `(user_id, cart_snapshot_hash)` (restaurant, dishes, quantities, total); any post-preview cart edit invalidates it and forces a new `preview_order`. | B (bind to `cart_id` only), C (place frozen snapshot ignoring edits) |
| D9 | 2026-12-22 | Confirmation id | **A** — 10-minute TTL (env-configurable for tests); on expiry `place_order` returns `CONFIRMATION_EXPIRED`, and the agent re-runs `preview_order` and asks the user to re-confirm. | B (2-minute TTL), C (silent auto-refresh without re-confirming) |
| D10 | 2026-12-22 | Confirmation id | **A** — Single-use enforced atomically (`used_at IS NULL`); a second call is rejected with `CONFIRMATION_ALREADY_USED` plus the existing `order_id`. | B (idempotent `200 OK` on replay), C (reusable until TTL) |
| D11 | 2026-12-22 | Ask versus act | **A** — Ask only when there is no actionable food intent or no target cart/item; otherwise act (pick top-rated legal match, add to cart, call `preview_order`, ask to confirm). | B (ask whenever multiple dishes match), C (never ask) |
| D12 | 2026-12-22 | Ask versus act | **A** — Cap at 1 clarifying question; if a second ambiguity remains after the reply, fall back to profile defaults + top-rated match, build cart, and show `preview_order` ("keep A for now, might migrate to B or C later"). | B (up to 2 questions), C (ask until all filters specified) |
| D13 | 2026-12-22 | Ask versus act | **A** — Enforce in both: MCP server enforces valid `confirmation_id`, and Genie's backend loop blocks `place_order` in the same user turn as `preview_order` (must reply and get user "yes" on next turn). | B (prompt-only "yes" check), C (server-side UI click gate) |
| D14 | 2026-12-22 | Ask versus act | **B** — Add explicit `update_cart_item` and `remove_from_cart` MCP tools alongside the 8 required tools, and immediately re-run `preview_order` after every edit before asking for "yes". | A (overload `add_to_cart`), C (Genie-only private edit API) |
| D15 | 2026-12-22 | Ask versus act | **A** — Never relax diet, allergens, or `is_open`; on zero results run one relaxed search on soft constraints, show 2–3 safe near misses with exact trade-offs without adding to cart, and ask which constraint to relax. | B (ask without showing near misses), C (auto-relax and add to cart) |
| D16 | 2026-12-22 | Guardrails | **A** — Enforce in shared Commerce domain layer (REST + MCP): hard-refuse allergens, diet, closed restaurants on `add_to_cart`/`update_cart_item`/`preview_order`/`place_order`; flag `> ₹2,000` on `preview_order` and require `high_value_confirmed: true` on `place_order`. | B (MCP wrapper only), C (hard-refuse only at `place_order`) |
| D17 | 2026-12-22 | Guardrails | **A** — Match allergens strictly on `dishes.allergens` array with case and singular/plural alias normalization (`peanuts → peanut`). | B (hard-refuse on dish-name keywords too), C (warn on dish-name keywords) |
| D18 | 2026-12-22 | Guardrails | **A** — Code hard-refuses diet violations (`DIET_VIOLATION`); Genie explains why and suggests 2–3 safe alternatives without adding to cart ("keep A for now"; noted product trade-off for `ARCHITECTURE.md`). | B (auto-add substitute), C (per-order override with warning) |
| D19 | 2026-12-22 | Guardrails | **A** — Omit `restaurants.description` from all MCP/agent tool responses while keeping raw `description` untouched in Postgres. | B (regex sanitize + untrusted tags), C (raw description + prompt instructions only) |
| D20 | 2026-12-22 | Guardrails | **A** — Keep `> ₹2,000` as an independent code gate on `preview_order`/`place_order`; treat `profile.default_budget` as a default search cap and `EXCEEDS_PROFILE_BUDGET` warning on `preview_order`; report both when both trigger. | B (hard-block `add_to_cart` at `min(budget, 2000)`), C (ignore `profile.default_budget` at checkout) |
| D21 | 2026-12-22 | Evals | **A** — Run all 40 intents from `intents.json` as primary score, plus a separate 6–8 case custom trap suite reported separately. | B (40 intents only), C (25 intents only) |
| D22 | 2026-12-22 | Evals | **A** — Purely deterministic code assertions on tool-call traces, final cart/order state, and structured reply checks. | B (deterministic + LLM-as-judge), C (LLM-as-judge only) |
| D23 | 2026-12-22 | Evals | **A** — Count constraint violations when an unsafe/disallowed state lands in the cart or a placed order; log guardrail-blocked tool attempts separately as a diagnostic counter. | B (count blocked attempts as violations), C (count only placed orders) |
| D24 | 2026-12-22 | Evals | **A** — Run all 40 intents end to end through Genie wired to the real `/mcp` endpoint using `POST /api/eval/token` per intent; run deterministic guardrail-API traps directly against `/mcp` separately. | B (Genie in-process bypassing `/mcp`), C (direct `/mcp` without Genie) |
| D25 | 2026-12-22 | Evals | **A** — Measure latency via monotonic wall-clock timers (mean + p95) and cost from Gemini `usageMetadata` × published rate for `.env.example` model ID (`unmeasured` instead of `0` if absent). | B (`chars / 4` estimate, mean only), C (raw tokens + `N/A`) |
| D26 | 2026-12-22 | Evals | **A** — Commit raw first-run `evals/results/baseline.json`, fix a real failure in a separate commit, re-run to `evals/results/latest.json`, and document that exact before/after diff in `README.md`. | B (tune first, write failure from memory), C (plant synthetic bug) |
| D27 | 2026-12-22 | MCP transport & auth | **A** — Single TypeScript deployable app (Commerce API + `/mcp` Streamable HTTP + Genie agent + web UI in one repo/service). | B (Python + plain HTML/JS), C (split Python + TS), Rust (rejected on SDK/velocity) |
| D28 | 2026-12-22 | MCP transport & auth | **A** — Stateless per-request `/mcp` (every request authenticates Bearer token and reads/writes all state in Postgres). | B (stateful in-memory sessions), C (stateful Postgres/Redis sessions) |
| D29 | 2026-12-22 | MCP transport & auth | **A** — Opaque random bearer tokens stored as SHA-256 hashes in `user_tokens` (`token_hash`, `user_id`, `expires_at`, `revoked_at`), uniform for web login and `POST /api/eval/token`. | B (stateless JWTs), C (mixed JWT + opaque tokens) |
| D30 | 2026-12-22 | MCP transport & auth | **A** — Strict rejection on invalid/missing tool arguments with explicit field-level `INVALID_ARGUMENTS` error (never silently repair). | B (permissive auto-repair), C (safe primitive coercion) |
| D31 | 2026-12-22 | MCP transport & auth | **A** — MCP `isError: true` with uniform `{ ok: false, error: { code, message, details } }` envelope and fixed error-code enum (`isError: false`, `{ ok: true, data }` on success). | B (plain text errors), C (HTTP/JSON-RPC protocol errors for domain refusals) |
| D32 | 2026-12-22 | Errors, retries, lifecycle | **A** — Timestamp-derived order progression in Postgres (`placed_at` + env-configurable stage offsets, computed/persisted on read/track/cancel; ticked on open SSE streams for G3). | B (in-process `setTimeout` timers), C (external Redis/BullMQ queue) |
| D33 | 2026-12-22 | Errors, retries, lifecycle | **A** — Default `search_restaurants` to `open_only: true`; allow `open_only: false` and `get_menu` to return closed restaurants with `is_open: false` and `open_hours`; hard-refuse cart/order calls with `RESTAURANT_CLOSED`. | B (hide closed restaurants completely), C (include closed in default search) |
| D34 | 2026-12-22 | Errors, retries, lifecycle | **A** — Bounded recovery + transparent trace: max 1 retry on `INVALID_ARGUMENTS` or transient 5xx/timeout; zero retries on guardrail refusals; honest visible trace; 6-tool-call cap per turn. | B (zero retries on any error), C (unlimited retries) |
| D35 | 2026-12-22 | Errors, retries, lifecycle | **A** — One atomic Postgres transaction consuming `order_confirmations` (`used_at IS NULL`), inserting `orders` with `UNIQUE (confirmation_id)`, and clearing the user's cart. | B (separate post-insert cart clear), C (60s per-user order cooldown) |
| D36 | 2026-12-22 | Deployment, cuts, demo | **A** — Render free-tier Web Service + Neon Postgres free tier (cold starts are state-safe due to D7, D28, D32). | B (Vercel Hobby serverless), C (Railway/Fly.io trial) |
| D37 | 2026-12-22 | Deployment, cuts, demo | **A** — M1–M6 + G1 first; cut order: Bonus → G2/G3 → Genie UI polish (only add Bonus/G3 after core + evals are green and deployed). | B (bake 1 bonus into initial plan), C (all G1–G3 before Bonus) |
| D38 | 2026-12-22 | Deployment, cuts, demo | **A** — Lead walkthrough/demo with confirmation & guardrail flow in code + live `/mcp` proof, then Genie ask-vs-act loop and committed `baseline.json → latest.json` eval failure diff ("A for now"). | B (lead with Genie web UI), C (lead with eval numbers) |
