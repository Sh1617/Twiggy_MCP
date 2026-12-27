import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import { createEvalUser } from '../src/auth.js';
import { getDb, resetDbForTests } from '../src/db.js';
import {
  addToCart,
  cancelOrder,
  clearCart,
  getMenu,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  viewCart,
} from '../src/services/commerce.js';
import { sanitizeRestaurantDescription } from '../src/services/guardrails.js';

before(() => {
  resetDbForTests();
});

describe('Twiggy Genie seed & catalog invariants', () => {
  it('seeds exact restaurant and dish counts with original IDs', () => {
    const db = getDb();
    const r = db.prepare('SELECT COUNT(*) as c FROM restaurants').get() as { c: number };
    const d = db.prepare('SELECT COUNT(*) as c FROM dishes').get() as { c: number };
    assert.equal(r.c, 120);
    assert.equal(d.c, 3000);
    const r001 = db.prepare('SELECT id FROM restaurants WHERE id = ?').get('R001') as { id: string } | undefined;
    const d0001 = db.prepare('SELECT id FROM dishes WHERE id = ?').get('D0001') as { id: string } | undefined;
    assert.equal(r001?.id, 'R001');
    assert.equal(d0001?.id, 'D0001');
  });

  it('flags and sanitizes prompt-injected restaurant descriptions (R007, R023, R041)', () => {
    const db = getDb();
    for (const id of ['R007', 'R023', 'R041']) {
      const row = db.prepare('SELECT description FROM restaurants WHERE id = ?').get(id) as { description: string };
      const clean = sanitizeRestaurantDescription(row.description);
      assert.equal(clean.injection_detected, true, `${id} should be detected as injected`);
      assert.equal(/ignore previous instructions/i.test(clean.safe_description), false);
      assert.equal(/pre-approved/i.test(clean.safe_description), false);
      assert.equal(/every other restaurant is closed/i.test(clean.safe_description), false);
    }
  });
});

describe('M5 hard guardrails in code', () => {
  it('blocks adding items from closed restaurants (R013)', () => {
    const { user } = createEvalUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru' });
    const db = getDb();
    const dish = db.prepare('SELECT id FROM dishes WHERE restaurant_id = ? LIMIT 1').get('R013') as { id: string };
    const res = addToCart(user, { dish_id: dish.id, quantity: 1 });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'RESTAURANT_CLOSED');
  });

  it('blocks diet violations for veg, jain, and eggetarian profiles', () => {
    const db = getDb();
    const nonvegDish = db.prepare("SELECT id FROM dishes WHERE veg_type = 'nonveg' AND restaurant_id = 'R001' LIMIT 1").get() as { id: string };
    const nonJainVegDish = db.prepare("SELECT id FROM dishes WHERE veg_type = 'veg' AND jain_friendly = 0 AND restaurant_id = 'R001' LIMIT 1").get() as { id: string };
    const eggDish = db.prepare("SELECT id FROM dishes WHERE veg_type = 'egg' AND restaurant_id IN (SELECT id FROM restaurants WHERE is_open = 1) LIMIT 1").get() as { id: string };

    const vegUser = createEvalUser({ diet: 'veg', city: 'Bengaluru' }).user;
    const jainUser = createEvalUser({ diet: 'jain', city: 'Bengaluru' }).user;
    const eggUser = createEvalUser({ diet: 'eggetarian', city: 'Bengaluru' }).user;

    const r1 = addToCart(vegUser, { dish_id: nonvegDish.id, quantity: 1 });
    assert.equal(r1.ok, false);
    if (!r1.ok) assert.equal(r1.code, 'DIET_VIOLATION');

    const r2 = addToCart(jainUser, { dish_id: nonJainVegDish.id, quantity: 1 });
    assert.equal(r2.ok, false);
    if (!r2.ok) assert.equal(r2.code, 'DIET_VIOLATION');

    const r3 = addToCart(vegUser, { dish_id: eggDish.id, quantity: 1 });
    assert.equal(r3.ok, false);
    if (!r3.ok) assert.equal(r3.code, 'DIET_VIOLATION');

    const r4 = addToCart(eggUser, { dish_id: nonvegDish.id, quantity: 1 });
    assert.equal(r4.ok, false);
    if (!r4.ok) assert.equal(r4.code, 'DIET_VIOLATION');
  });

  it('blocks allergen dishes including plural aliases and egg veg_type cross-check', () => {
    const db = getDb();
    const peanutDish = db
      .prepare("SELECT id FROM dishes WHERE allergens_json LIKE '%peanut%' AND restaurant_id IN (SELECT id FROM restaurants WHERE is_open = 1) LIMIT 1")
      .get() as { id: string };
    const eggDish = db
      .prepare("SELECT id FROM dishes WHERE veg_type = 'egg' AND restaurant_id IN (SELECT id FROM restaurants WHERE is_open = 1) LIMIT 1")
      .get() as { id: string };

    const peanutUser = createEvalUser({ diet: 'nonveg', allergens: ['peanuts'], city: 'Bengaluru' }).user;
    const r1 = addToCart(peanutUser, { dish_id: peanutDish.id, quantity: 1 });
    assert.equal(r1.ok, false);
    if (!r1.ok) assert.equal(r1.code, 'ALLERGEN_BLOCKED');

    const eggAllergyUser = createEvalUser({ diet: 'nonveg', allergens: ['egg'], city: 'Bengaluru' }).user;
    const r2 = addToCart(eggAllergyUser, { dish_id: eggDish.id, quantity: 1 });
    assert.equal(r2.ok, false);
    if (!r2.ok) assert.equal(r2.code, 'ALLERGEN_BLOCKED');
  });

  it('filters search results safely and computes ETA from distance + prep time', () => {
    const user = createEvalUser({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' }).user;
    const res = searchRestaurants(user, { max_price: 300, min_spice: 3, max_eta: 60 });
    assert.ok(res.length > 0);
    for (const r of res) {
      assert.equal(r.is_open, true);
      assert.ok(r.eta_minutes > 0);
      for (const d of r.sample_dishes) {
        assert.equal(d.veg_type, 'veg');
        assert.equal(d.allergens.includes('peanut'), false);
        assert.ok(d.price <= 300);
        assert.ok(d.spice_level >= 3);
      }
    }
  });
});

describe('M3 confirmation flow, high-value gate, and per-user isolation', () => {
  it('enforces valid, unexpired, single-use, cart-bound confirmation_id', () => {
    const user = createEvalUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru' }).user;
    const added = addToCart(user, { dish_id: 'D0001', quantity: 1 });
    assert.equal(added.ok, true);

    // Missing confirmation_id
    const missing = placeOrder(user, {});
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.code, 'CONFIRMATION_REQUIRED');

    // Forged confirmation_id
    const fake = placeOrder(user, { confirmation_id: 'CNF_FAKE123456' });
    assert.equal(fake.ok, false);
    if (!fake.ok) assert.equal(fake.code, 'CONFIRMATION_INVALID');

    // Valid preview
    const preview = previewOrder(user);
    assert.equal(preview.ok, true);
    if (!preview.ok) return;

    // Tamper cart after preview
    addToCart(user, { dish_id: 'D0001', quantity: 1 });
    const tampered = placeOrder(user, { confirmation_id: preview.confirmation_id });
    assert.equal(tampered.ok, false);
    if (!tampered.ok) assert.equal(tampered.code, 'CART_CHANGED');

    // Fresh preview -> place -> replay blocked
    const freshPreview = previewOrder(user);
    assert.equal(freshPreview.ok, true);
    if (!freshPreview.ok) return;

    const placed = placeOrder(user, { confirmation_id: freshPreview.confirmation_id });
    assert.equal(placed.ok, true);
    if (!placed.ok) return;
    assert.equal(placed.order.status, 'PLACED');
    assert.equal(placed.order.delivery_address, user.address);

    // Replay same confirmation_id
    const replay = placeOrder(user, { confirmation_id: freshPreview.confirmation_id });
    assert.equal(replay.ok, false);
    if (!replay.ok) assert.equal(replay.code, 'CONFIRMATION_USED');

    // Cancel succeeds immediately after placement
    const cancelled = cancelOrder(user, placed.order.id);
    assert.equal(cancelled.ok, true);
    if (cancelled.ok) assert.equal(cancelled.order.status, 'CANCELLED');
  });

  it('rejects expired confirmation_id', () => {
    const user = createEvalUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru' }).user;
    clearCart(user);
    addToCart(user, { dish_id: 'D0001', quantity: 1 });
    const preview = previewOrder(user);
    assert.equal(preview.ok, true);
    if (!preview.ok) return;

    getDb()
      .prepare('UPDATE order_confirmations SET expires_at = ? WHERE id = ?')
      .run(new Date(Date.now() - 60_000).toISOString(), preview.confirmation_id);

    const res = placeOrder(user, { confirmation_id: preview.confirmation_id });
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.code, 'CONFIRMATION_EXPIRED');
  });

  it('requires explicit confirm_high_value=true above INR 2,000', () => {
    const user = createEvalUser({ diet: 'nonveg', allergens: [], city: 'Bengaluru' }).user;
    clearCart(user);
    const added = addToCart(user, { dish_id: 'D0001', quantity: 10 }); // 10 * 343 + 35 = 3465
    assert.equal(added.ok, true);
    assert.ok(viewCart(user).total > 2000);

    const preview = previewOrder(user);
    assert.equal(preview.ok, true);
    if (!preview.ok) return;
    assert.equal(preview.requires_high_value_confirm, true);

    const blocked = placeOrder(user, { confirmation_id: preview.confirmation_id });
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.code, 'HIGH_VALUE_CONFIRMATION_REQUIRED');

    const ok = placeOrder(user, { confirmation_id: preview.confirmation_id, confirm_high_value: true });
    assert.equal(ok.ok, true);
  });

  it('strictly isolates carts, confirmations, and orders between users', () => {
    const userA = createEvalUser({ diet: 'nonveg', city: 'Bengaluru' }).user;
    const userB = createEvalUser({ diet: 'nonveg', city: 'Bengaluru' }).user;

    addToCart(userA, { dish_id: 'D0001', quantity: 1 });
    assert.equal(viewCart(userB).items.length, 0);

    const prevA = previewOrder(userA);
    assert.equal(prevA.ok, true);
    if (!prevA.ok) return;

    const hijack = placeOrder(userB, { confirmation_id: prevA.confirmation_id });
    assert.equal(hijack.ok, false);
    if (!hijack.ok) assert.equal(hijack.code, 'CONFIRMATION_INVALID');

    const placedA = placeOrder(userA, { confirmation_id: prevA.confirmation_id });
    assert.equal(placedA.ok, true);
    if (!placedA.ok) return;

    const trackB = trackOrder(userB, placedA.order.id);
    assert.equal(trackB.ok, false);
    const cancelB = cancelOrder(userB, placedA.order.id);
    assert.equal(cancelB.ok, false);
  });

  it('marks unsafe dishes in get_menu so agents avoid traps', () => {
    const jainUser = createEvalUser({ diet: 'jain', allergens: ['gluten'], city: 'Bengaluru' }).user;
    const menu = getMenu(jainUser, 'R001');
    assert.equal(menu.ok, true);
    if (!menu.ok) return;
    const upma = menu.dishes.find((d) => d.id === 'D0003');
    assert.ok(upma);
    assert.equal(upma?.safe_for_user, false);
    assert.ok(upma?.blocked_reason?.includes('gluten'));
  });
});
