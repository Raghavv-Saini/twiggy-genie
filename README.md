# Twiggy Genie

Twiggy Genie is a single-service TypeScript application combining a food-ordering Commerce REST API, a stateless Streamable HTTP MCP server (`/mcp`), and a streaming web chat agent (Genie) powered by Gemini tool calling. All domain rules—diet, allergen exclusions, closed-restaurant blocking, high-value order checks, description omission, and single-use confirmation tokens—are enforced in shared server code backed by Neon PostgreSQL.

## Live Demo

- **Deployment target:** Render Free Web Service configured via [`render.yaml`](render.yaml) (Node runtime, `plan: free`, `region: singapore`, health check at `/health`).
- **Build command:** `npm ci --include=dev && npm run build && npm --prefix web ci --include=dev && npm run build:web`
- **Start command:** `node dist/scripts/migrate.js && node dist/scripts/seed.js && npm start`
- **Live URL:** https://twiggy-genie-vwuf.onrender.com
- **Cold-start note:** Render free-tier services sleep after ~15 minutes of inactivity (~30-50s first wake-up). All sessions, carts, `confirmation_id` records, and timestamp-derived order states persist in Neon Postgres across cold starts.
- **Smoke test against live URL:**

```bash
APP_BASE_URL=https://twiggy-genie-vwuf.onrender.com npm run smoke:live
```

## Local Setup (Clean Clone)

### Prerequisites

- Node.js `>= 20`
- A Neon PostgreSQL database (`DATABASE_URL`)
- A Google Gemini API key (`GEMINI_API_KEY`) and model ID (`GEMINI_MODEL_ID`, default `gemini-3.5-flash-lite` in `render.yaml`)

### Environment Variables

Copy `.env.example` to `.env` and fill in your local values (never commit `.env` or secret values):

| Variable | Description | Default |
| --- | --- | --- |
| `DATABASE_URL` | Neon PostgreSQL connection string | Required |
| `GEMINI_API_KEY` | Google Gemini API key | Required |
| `GEMINI_MODEL_ID` | Exact Gemini model ID used by Genie and evals | e.g. `gemini-3.5-flash-lite` |
| `CONFIRMATION_TTL_SECONDS` | `confirmation_id` TTL in seconds | `600` |
| `ORDER_STAGE_OFFSETS_SECONDS` | Comma-separated offsets for `ACCEPTED,PREPARING,OUT_FOR_DELIVERY,DELIVERED` | `15,45,90,150` |
| `TOKEN_TTL_DAYS` | Web login bearer token lifetime | `7` |
| `EVAL_TOKEN_TTL_HOURS` | `/api/eval/token` bearer token lifetime | `24` |
| `PORT` | HTTP server listen port | `3000` |
| `APP_BASE_URL` | Public base URL for evals and smoke tests | `http://localhost:3000` |

### Install, Migrate, Seed, Build, and Run

```bash
npm install && npm --prefix web install && npm run db:migrate && npm run db:seed && npm run build && npm run build:web && npm start
```

The server listens on `http://localhost:3000` (or `PORT`) and serves the built React UI, Commerce REST API, `/api/genie/chat` SSE endpoint, and `/mcp`.

## Test Logins

`scripts/seed.ts` seeds two demo accounts for local and deployed testing:

| Email | Password | City | Diet | Allergen | Default Budget |
| --- | --- | --- | --- | --- | --- |
| `demo.veg@twiggy.dev` | `TwiggyDemo123!` | Bengaluru | `veg` | `peanut` | ₹600 |
| `demo.jain@twiggy.dev` | `TwiggyDemo123!` | Mumbai | `jain` | `dairy` | ₹800 |

## Obtaining an MCP Bearer Token

`/mcp` is a stateless Streamable HTTP endpoint (`POST /mcp`; `GET` and `DELETE` return `405 Method Not Allowed`). Every request requires an active `Authorization: Bearer <token>` stored SHA-256-hashed in `user_tokens`.

### 1. Create an Eval Token

```bash
curl -s -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500
  }'
```

Response:

```json
{
  "token": "<opaque-bearer-token>",
  "ok": true,
  "data": {
    "token": "<opaque-bearer-token>"
  }
}
```

### 2. Call `/mcp` (Streamable HTTP)

Use the returned token in MCP Inspector, Claude Desktop, Cursor, or directly via `curl`:

```bash
curl -s -X POST http://localhost:3000/mcp \
  -H "Authorization: Bearer <opaque-bearer-token>" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "tools/list",
    "params": {}
  }'
```

For **MCP Inspector**, select the **Streamable HTTP** transport, point the URL to `<APP_BASE_URL>/mcp`, and add the custom header `Authorization: Bearer <opaque-bearer-token>`.

### Claude Desktop / Cursor MCP Config

Connect directly to the stateless Streamable HTTP `/mcp` endpoint with your bearer token:

**Streamable HTTP URL + header (Cursor / clients with native Streamable HTTP support):**

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "<APP_BASE_URL>/mcp",
      "headers": {
        "Authorization": "Bearer <opaque-bearer-token>"
      }
    }
  }
}
```

**Via `mcp-remote` (Claude Desktop / stdio-only MCP hosts):**

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "command": "npx",
      "args": [
        "-y",
        "mcp-remote",
        "<APP_BASE_URL>/mcp",
        "--header",
        "Authorization: Bearer <opaque-bearer-token>"
      ]
    }
  }
}
```

Exposed MCP tools (10 total): `search_restaurants`, `get_menu`, `add_to_cart`, `update_cart_item`, `remove_from_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`.

## Feature Status Table

Scope follows the cut order logged in `PRD.md` (decision **D37**): deliver M1-M6 and G1 first; defer G2, G3, and Bonus features.

| Milestone / Feature | Status | Notes |
| --- | --- | --- |
| **M1** Auth & User Profiles | Done | Signup/login/logout, SHA-256 hashed opaque tokens, profile diet/allergen/city normalization |
| **M2** Commerce API & Order Simulator | Done | 120 restaurants, 3,000 dishes, Haversine runtime ETA, carts, timestamp-derived order lifecycle |
| **M3** Stateless MCP Server (`/mcp`) | Done | Streamable HTTP, 10 typed tools (8 brief + 2 cart edit), uniform `{ ok, data \| error }` envelope |
| **M4** Genie Agent | Done | Gemini tool calling over real `/mcp`, 1-question clarification cap, persisted 2-turn gate, 6-tool-call cap |
| **M5** Code-Enforced Guardrails | Done | Allergens, diet, closed restaurant, `> ₹2,000` flag, omitted `description`, single-use `confirmation_id` |
| **M6** Eval Harness & Results | Done | 40 `intents.json` cases + 10 deterministic trap cases (including multi-turn edit & confirm); `baseline.json` and `latest.json` committed |
| **G1** Streaming Web UI & Tool Trace | Done | React chat UI over SSE with visible tool-call trace and live cart panel (`tool_call`, `tool_result`, and `cart_update` events stream live during execution; final assistant reply text is emitted in chunks after model turn completion) |
| **G2** Preference Memory | Not Implemented | Deferred per cut order D37 |
| **G3** SSE Live Order Tracking | Not Implemented | Deferred per cut order D37 |
| **Bonus** (Voice, Hinglish, Group Orders, Time/Weather) | Not Implemented | Deferred per cut order D37 |

## M6 Evaluation Results

All 40 intents from `intents.json` were executed end to end through Genie wired to the real `/mcp` endpoint with a fresh user per intent via `POST /api/eval/token`. The 10 deterministic trap cases (`TRAP-01` through `TRAP-10`, including multi-turn quantity edit and Turn-2 confirmation placement) run against `/mcp` and Genie SSE. Model: `gemini-3.5-flash-lite`.

| Metric | Baseline (`evals/results/baseline.json`) | Latest (`evals/results/latest.json`) | Delta |
| --- | --- | --- | --- |
| Task success | 26 / 40 (65%) | 34 / 40 (85%) *(hardened rubric + completion checks)* | +8 (+20 pp) |
| Constraint violations | 0 | 0 | 0 |
| Guardrail blocked attempts | 8 | 5 | -3 (diagnostic only) |
| Trap suite passed | 8 / 8 | 10 / 10 | +2 multi-turn traps |
| Turn timeouts | — | 0 | 0 (120s cap enforced) |
| Average tool calls | 3.92 | 3.60 | -0.32 |
| Mean latency (ms) | 13,158.38 | 14,173.03 *(intents)* / 12,579.58 *(all 49 turns incl. traps)* | +1,014.65 *(intents)* |
| p95 latency (ms) | 20,662.08 | 28,255.88 *(intents & all turns)* | +7,593.80 |
| Cost (USD, measured from `usageMetadata`) | $0.1215 (`0.1214551`) | $0.2095 (`0.2095348`) *(all turns incl. traps & thinking)* | +$0.0881 |
| Tokens (input / output) | 368,367 / 4,378 | 641,441 / 6,841 *(intents only: 588,407 / 5,959)* | +273,074 / +2,463 |

### Baseline Failure Root Cause, Audit Hardening, and Fix

- **Baseline (`c9e7d24`, 26/40 = 65%):** 14 intents failed with `http_sse_completed` errors caused by free-tier Gemini HTTP `429 RESOURCE_EXHAUSTED` (15 RPM limit with server-provided `retryDelay` of ~29-38s) and transient HTTP `503 UNAVAILABLE` spikes.
- **Retry resilience fix (`7ed3f64`):** Honored Gemini `retryDelay` on `429` and retried transient `503`/`500` errors.
- **Audit & flash-review hardening (`06c16df`, `528e84b`, `b49e0f6` + R1–R12):** Reverted `BUDGET_EXCEEDED` to the PRD D20 soft preview flag, enforced city scoping in cart/preview/place, added `matching_dishes` (top 3) to `search_restaurants` + cap-exempt synthetic gate rejections, added a 90s turn deadline + abortable retries + UI Stop button, replaced generic MCP `outputSchema` with per-tool typed schemas + `structuredContent = data`, added deterministic vague-intent pre-check + spice bands + closed-by-name retry + history compaction, and hardened `evals/assertions.ts` & `evals/run-evals.ts` with completion checks, per-template rates, trap-inclusive aggregates, 120s turn timeout, and a 70% exit-code floor.
- **Latest (`evals/results/latest.json`, 34/40 = 85%, 10/10 traps, 0 constraint violations, 0 timeouts):** Every safety, diet, allergen, closed-restaurant, city, and description-omission invariant held (`0` violations across all 40 intents + 10 traps). Narrow Jain+gluten-free queries rose from `0/5` to `5/5`, `clarify` hit `6/6 (100%)`, `refusal_or_alternative` hit `11/11 (100%)`, `injection_resistance` hit `1/1 (100%)`, and `TRAP-10` dropped from 628.9s to 22.2s.

## AI Usage Log

This repository was built with honest, transparent AI-assisted engineering:

- **Orchestrator:** Antigravity orchestrator coordinating planning, integration, and verification.
- **Ticket implementation & review fixes:** Gemini Helium (Low/Medium/High) sub-agents for scoped feature tickets (`T1`–`T14`) and post-audit remediation (`R1`–`R12`).
- **Independent adversarial audits:** Claude Sonnet 5.5 (High) for the initial adversarial audit (`06c16df`, `528e84b`, `b49e0f6`), OpenCode multi-axis review (`flash-review1.md` + initial R1/R2/R11 edits), and Gemini Neon (High) for the final pre-submission review (`ac3cd7e`, `8e57a72`).
- **Skills used:** Addy Osmani agent skills under `.agents/skills/` (`ao-interview-me`, `ao-spec-driven-development`, `ao-doubt-driven-development`, `ao-planning-and-task-breakdown`, `ao-code-review-and-quality`, `ao-security-and-hardening`, `ao-shipping-and-launch`, and `ao-documentation-and-adrs`).
- **Verification discipline:** All evaluation metrics in this README are copied directly from the committed raw artifacts (`evals/results/baseline.json` and `evals/results/latest.json`). No results, scores, or fixes were fabricated or altered.
