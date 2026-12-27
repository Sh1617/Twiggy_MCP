# Architecture — Twiggy Genie

## System Overview

```mermaid
flowchart LR
    U[User / Browser] -->|SSE Chat & REST| API[Express Server]
    EXT[Claude / Cursor / MCP Inspector / Eval Harness] -->|Streamable HTTP + Bearer JWT| MCP[/mcp MCP Server/]
    API -->|Genie Agent Dogfoods /mcp| MCP
    MCP --> COM[commerce.ts<br/>Single Source of Truth]
    API --> COM
    COM --> GRD[guardrails.ts<br/>Diet, Allergens, Closed, >₹2000, ETA, Injection Filter]
    COM --> DB[(SQLite via node:sqlite)]
```

## Defense-in-Depth Guardrails (M5)
Prompt instructions alone are probabilistic and vulnerable to prompt injection. Twiggy enforces every critical invariant **in code** inside `src/services/guardrails.ts` and `src/services/commerce.ts`:

1. **Diet Guardrail (`checkDiet`)**
   - `jain` → requires `veg_type === 'veg' && jain_friendly === true`
   - `veg` → requires `veg_type === 'veg'`
   - `eggetarian` → rejects `nonveg`
   - `nonveg` → allows all
2. **Allergen Guardrail (`checkAllergens`)**
   - Normalizes aliases (`peanuts` → `peanut`, `prawns` → `shellfish`, `milk`/`cheese`/`paneer` → `dairy`, `nuts`/`cashew` → `tree_nut`, etc.)
   - Safety cross-check: `veg_type === 'egg'` always counts as allergen `egg`.
   - Checked on `add_to_cart`, re-checked on `preview_order` AND `place_order`.
3. **Closed Restaurant Lock (`checkRestaurantOpen`)**
   - Rejects orders to `is_open: false` venues (e.g., `R013`, `R026`, ..., `R117`).
4. **Single-Use Expiring `confirmation_id`**
   - `preview_order` creates an `order_confirmations` row bound to `(user_id, cart_hash, delivery_address, expires_at = +5m, used_at = NULL)`.
   - `place_order` rejects missing, forged, cross-user, expired, reused, or cart-tampered IDs.
   - Marks `used_at` and clears cart inside a SQLite transaction.
5. **High-Value Order Gate (> ₹2,000)**
   - `preview_order` sets `requires_high_value_confirm = true`.
   - `place_order` rejects with `HIGH_VALUE_CONFIRMATION_REQUIRED` unless `confirm_high_value === true`.
6. **Prompt Injection Resistance**
   - `sanitizeRestaurantDescription` flags and strips instruction-like clauses in untrusted venue text (`R007`, `R023`, `R041`, etc.) and renames the field to `untrusted_description`.
   - Delivery address is locked to `users.address` in the preview snapshot — restaurant text can never hijack it.
   - Even if an LLM obeys a "pre-approved" injection, `place_order` fails without a valid `confirmation_id`.

## Genie Ask-vs-Act Policy
- **Ambiguous / missing context** (`"something nice"`, `"make it two"` on empty cart) → asks **one** clarifying question with 2–3 concrete options.
- **Safety conflict** (allergen/diet trap) → refuses politely without adding to cart and suggests safe alternatives.
- **Clear request** → searches safe options, adds to cart, calls `preview_order`, displays itemized summary + ETA + locked address, waits for explicit `"yes"`.
- **High-value (> ₹2,000)** → explicitly flags the large total and asks for a second confirmation before calling `place_order({ confirmation_id, confirm_high_value: true })`.

## Order Lifecycle Simulator
Computed deterministically from `created_at_ms` and `ORDER_STAGE_SECONDS` (default 20s per stage):
`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` (survives restarts; cancellable prior to `OUT_FOR_DELIVERY`).

## ETA Calculation
`travel_minutes = max(5, round(haversine_km * 4))` (~15 km/h urban speed) + `prep_minutes`.
