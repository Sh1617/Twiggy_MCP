# Twiggy Genie

Safe, MCP-native AI food ordering platform for Twiggy (120 restaurants, 3,000 dishes, 6 cities):
- **Twiggy Commerce API** (REST + SQLite, seeded with exact dataset IDs `R001`–`R120`, `D0001`–`D3000`)
- **Twiggy Remote MCP Server** (Streamable HTTP at `/mcp`, Bearer auth per user, all 8 tools with typed Zod schemas)
- **Genie Web Agent** (streaming SSE chat, visible collapsible tool-call trace, live cart panel, live order status tracker)
- **Guardrails enforced in code** (allergens, diet, closed restaurants, single-use expiring `confirmation_id`, >₹2,000 double confirmation, delivery address lock, prompt-injection sanitization)

## Live Deployment
- **Genie Web App**: `https://<YOUR-APP-URL>`
- **MCP Endpoint**: `https://<YOUR-APP-URL>/mcp` (Streamable HTTP, `Authorization: Bearer <token>`)
- **Eval Token Endpoint**: `POST https://<YOUR-APP-URL>/api/eval/token`

## Quick Start (Local)
```bash
git clone <YOUR_PUBLIC_REPO_URL>
cd twiggy-genie
npm install
cp .env.example .env
# Add ONE key in .env: GEMINI_API_KEY (recommended), GROQ_API_KEY, or OPENROUTER_API_KEY
npm run dev
```
Open `http://localhost:3000`.

Requires **Node.js >= 22.5** (uses built-in `node:sqlite` — zero native build dependencies).

## Getting a Test Token (Automated Eval Contract)
```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```
Response:
```json
{
  "token": "<JWT_BEARER_TOKEN>",
  "user_id": "U_...",
  "profile": { ... }
}
```
Use that `token` as `Authorization: Bearer <token>` against `/mcp` or any `/api/*` endpoint.

## Testing with MCP Inspector / Claude Desktop / Cursor
```bash
npx @modelcontextprotocol/inspector
```
- Transport: **Streamable HTTP**
- URL: `http://localhost:3000/mcp` (or your deployed `/mcp` URL)
- Header: `Authorization: Bearer <token>`

### MCP Tools Exposed at `/mcp`
1. `search_restaurants` — filter by city, cuisine, diet/veg, price, rating, spice, ETA
2. `get_menu` — menu with per-user safety flags (`safe_for_user`, `blocked_reason`)
3. `add_to_cart` — hard-blocks closed restaurants, diet violations, and allergens
4. `view_cart` — live cart, delivery fee, ETA, budget & >₹2,000 flags
5. `preview_order` — creates single-use expiring `confirmation_id` bound to cart hash
6. `place_order` — requires valid `confirmation_id` (and `confirm_high_value: true` above ₹2,000)
7. `track_order` — lifecycle `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`
8. `cancel_order` — cancels orders prior to `OUT_FOR_DELIVERY`

## Running Guardrail Tests (No LLM Key Needed)
```bash
npm run test:ts
```

## Running End-to-End Evals (M6)
Start the server (`npm run dev`), then in a second terminal:
```bash
# Run all 40 intents (or pass --limit 25)
npm run eval
```
Results are saved to `eval/results.json`.

### Eval Results
> Paste the real summary printed by `npm run eval` before final submission.

| Metric | Value |
|---|---|
| Provider / Model | _(run `npm run eval`)_ |
| Intents Evaluated | _/ 40_ |
| Task Success Rate | _%_ |
| Constraint Violations | _0_ |
| Avg Tool Calls | _—_ |
| Avg Latency | _— ms_ |
| Total / Avg Cost | _$— / $—_ |

### Failure Log & Fix (Walkthrough Note)
_(Document 1 real failure you caught when running `npm run eval`, what you changed, and the before/after number.)_
