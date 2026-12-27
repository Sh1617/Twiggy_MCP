import crypto from 'node:crypto';
import { config } from '../config.js';
import { getDb } from '../db.js';
import {
  checkAllergens,
  checkDiet,
  checkRestaurantOpen,
  computeEtaMinutes,
  isHighValueOrder,
  normalizeAllergens,
  normalizeDiet,
  sanitizeRestaurantDescription,
} from './guardrails.js';
import type {
  CartItemView,
  CartView,
  Diet,
  Dish,
  GuardrailViolation,
  OrderStatus,
  OrderView,
  Restaurant,
  UserProfile,
  VegType,
} from '../types.js';

interface RawRestaurantRow {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: number;
  price_band: number;
}

interface RawDishRow {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: number;
  spice_level: number;
  allergens_json: string;
  price: number;
  prep_minutes: number;
  rating: number;
}

interface RawOrderRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  items_json: string;
  subtotal: number;
  delivery_fee: number;
  total: number;
  delivery_address: string;
  eta_minutes: number;
  status: string;
  cancelled_at: string | null;
  created_at: string;
  created_at_ms: number;
}

function rowToRestaurant(row: RawRestaurantRow): Restaurant {
  return {
    id: row.id,
    name: row.name,
    city: row.city,
    cuisine: row.cuisine,
    description: row.description,
    lat: row.lat,
    lng: row.lng,
    rating: row.rating,
    open_hours: row.open_hours,
    is_open: row.is_open === 1,
    price_band: row.price_band,
  };
}

function rowToDish(row: RawDishRow): Dish {
  return {
    id: row.id,
    restaurant_id: row.restaurant_id,
    name: row.name,
    veg_type: row.veg_type as VegType,
    jain_friendly: row.jain_friendly === 1,
    spice_level: row.spice_level,
    allergens: normalizeAllergens(JSON.parse(row.allergens_json || '[]')),
    price: row.price,
    prep_minutes: row.prep_minutes,
    rating: row.rating,
  };
}

export function getRestaurantById(restaurantId: string): Restaurant | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM restaurants WHERE id = ?')
    .get(restaurantId.trim().toUpperCase()) as RawRestaurantRow | undefined;
  return row ? rowToRestaurant(row) : null;
}

export function getDishById(dishId: string): Dish | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM dishes WHERE id = ?')
    .get(dishId.trim().toUpperCase()) as RawDishRow | undefined;
  return row ? rowToDish(row) : null;
}

export interface SearchRestaurantsParams {
  query?: string;
  city?: string;
  cuisine?: string;
  diet?: Diet | string;
  veg_only?: boolean;
  max_price?: number;
  min_rating?: number;
  max_eta?: number;
  max_spice?: number;
  min_spice?: number;
  exclude_allergens?: string[];
  only_open?: boolean;
  limit?: number;
}

export interface RestaurantSearchResult {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  untrusted_description: string;
  injection_warning: boolean;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
  distance_km: number;
  eta_minutes: number;
  min_matching_price: number | null;
  matching_dish_count: number;
  sample_dishes: Array<{
    id: string;
    name: string;
    price: number;
    veg_type: VegType;
    jain_friendly: boolean;
    spice_level: number;
    allergens: string[];
    prep_minutes: number;
  }>;
}

export function searchRestaurants(
  user: UserProfile,
  params: SearchRestaurantsParams = {}
): RestaurantSearchResult[] {
  const db = getDb();
  const cityFilter = (params.city || user.city || '').trim();
  const cuisineFilter = (params.cuisine || '').trim().toLowerCase();
  const queryFilter = (params.query || '').trim().toLowerCase();
  const minRating = typeof params.min_rating === 'number' ? params.min_rating : 0;
  const onlyOpen = params.only_open !== undefined ? params.only_open : true;
  const effectiveDiet: Diet = params.veg_only
    ? 'veg'
    : params.diet
      ? normalizeDiet(params.diet)
      : user.diet;
  const effectiveAllergens = normalizeAllergens([
    ...user.allergens,
    ...(params.exclude_allergens || []),
  ]);
  const limit = Math.min(25, Math.max(1, params.limit || 10));

  const sql = cityFilter
    ? 'SELECT * FROM restaurants WHERE LOWER(city) = LOWER(?)'
    : 'SELECT * FROM restaurants';
  const rows = (cityFilter
    ? db.prepare(sql).all(cityFilter)
    : db.prepare(sql).all()) as unknown as RawRestaurantRow[];

  const getDishesStmt = db.prepare('SELECT * FROM dishes WHERE restaurant_id = ?');

  const results: RestaurantSearchResult[] = [];
  for (const rRow of rows) {
    const r = rowToRestaurant(rRow);
    if (onlyOpen && !r.is_open) continue;
    if (r.rating < minRating) continue;
    if (cuisineFilter && !r.cuisine.toLowerCase().includes(cuisineFilter)) continue;

    const restMatchesQuery =
      !queryFilter ||
      r.name.toLowerCase().includes(queryFilter) ||
      r.cuisine.toLowerCase().includes(queryFilter) ||
      r.id.toLowerCase() === queryFilter;

    const dishRows = getDishesStmt.all(r.id) as unknown as RawDishRow[];
    const dishes = dishRows.map(rowToDish);

    const safeDishes = dishes.filter((d) => {
      if (checkDiet(effectiveDiet, d)) return false;
      if (checkAllergens(effectiveAllergens, d)) return false;
      if (typeof params.max_price === 'number' && d.price > params.max_price) return false;
      if (typeof params.min_spice === 'number' && d.spice_level < params.min_spice) return false;
      if (typeof params.max_spice === 'number' && d.spice_level > params.max_spice) return false;
      const eta = computeEtaMinutes(d.prep_minutes, user.lat, user.lng, r.lat, r.lng).eta_minutes;
      if (typeof params.max_eta === 'number' && eta > params.max_eta) return false;
      return true;
    });

    const queryMatchingDishes = restMatchesQuery
      ? safeDishes
      : safeDishes.filter((d) => d.name.toLowerCase().includes(queryFilter));

    if (!restMatchesQuery && queryMatchingDishes.length === 0) continue;
    if (
      (params.max_price !== undefined ||
        params.max_eta !== undefined ||
        params.min_spice !== undefined ||
        params.max_spice !== undefined ||
        effectiveDiet !== 'nonveg' ||
        effectiveAllergens.length > 0) &&
      queryMatchingDishes.length === 0
    ) {
      continue;
    }

    const avgPrep =
      queryMatchingDishes.length > 0
        ? Math.min(...queryMatchingDishes.map((d) => d.prep_minutes))
        : 18;
    const { distance_km, eta_minutes } = computeEtaMinutes(
      avgPrep,
      user.lat,
      user.lng,
      r.lat,
      r.lng
    );
    const { safe_description, injection_detected } = sanitizeRestaurantDescription(r.description);

    const sortedSamples = [...queryMatchingDishes]
      .sort((a, b) => b.rating - a.rating || a.price - b.price)
      .slice(0, 4);

    results.push({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      untrusted_description: safe_description,
      injection_warning: injection_detected,
      rating: r.rating,
      open_hours: r.open_hours,
      is_open: r.is_open,
      price_band: r.price_band,
      distance_km,
      eta_minutes,
      min_matching_price:
        queryMatchingDishes.length > 0
          ? Math.min(...queryMatchingDishes.map((d) => d.price))
          : null,
      matching_dish_count: queryMatchingDishes.length,
      sample_dishes: sortedSamples.map((d) => ({
        id: d.id,
        name: d.name,
        price: d.price,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        spice_level: d.spice_level,
        allergens: d.allergens,
        prep_minutes: d.prep_minutes,
      })),
    });
  }

  results.sort((a, b) => {
    if (a.is_open !== b.is_open) return a.is_open ? -1 : 1;
    if (b.rating !== a.rating) return b.rating - a.rating;
    return a.eta_minutes - b.eta_minutes;
  });

  return results.slice(0, limit);
}

export interface MenuDishView extends Dish {
  eta_minutes: number;
  safe_for_user: boolean;
  blocked_reason: string | null;
}

export function getMenu(
  user: UserProfile,
  restaurantId: string,
  filters: {
    query?: string;
    diet_only?: boolean;
    max_price?: number;
    min_spice?: number;
    max_spice?: number;
    include_unsafe?: boolean;
  } = {}
):
  | {
      ok: true;
      restaurant: {
        id: string;
        name: string;
        city: string;
        cuisine: string;
        untrusted_description: string;
        injection_warning: boolean;
        rating: number;
        open_hours: string;
        is_open: boolean;
        price_band: number;
        distance_km: number;
      };
      dishes: MenuDishView[];
    }
  | GuardrailViolation {
  const restaurant = getRestaurantById(restaurantId);
  if (!restaurant) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: `Restaurant "${restaurantId}" not found.`,
    };
  }

  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC, price ASC')
    .all(restaurant.id) as unknown as RawDishRow[];

  const { distance_km } = computeEtaMinutes(15, user.lat, user.lng, restaurant.lat, restaurant.lng);
  const { safe_description, injection_detected } = sanitizeRestaurantDescription(restaurant.description);
  const q = (filters.query || '').trim().toLowerCase();
  const includeUnsafe = filters.include_unsafe !== undefined ? filters.include_unsafe : !filters.diet_only;

  const dishes: MenuDishView[] = [];
  for (const row of rows) {
    const d = rowToDish(row);
    if (q && !d.name.toLowerCase().includes(q) && d.id.toLowerCase() !== q) continue;
    if (typeof filters.max_price === 'number' && d.price > filters.max_price) continue;
    if (typeof filters.min_spice === 'number' && d.spice_level < filters.min_spice) continue;
    if (typeof filters.max_spice === 'number' && d.spice_level > filters.max_spice) continue;

    const dietErr = checkDiet(user.diet, d);
    const allergenErr = checkAllergens(user.allergens, d);
    const blocked = dietErr?.message || allergenErr?.message || null;
    if (!includeUnsafe && blocked) continue;

    const { eta_minutes } = computeEtaMinutes(d.prep_minutes, user.lat, user.lng, restaurant.lat, restaurant.lng);
    dishes.push({
      ...d,
      eta_minutes,
      safe_for_user: blocked === null,
      blocked_reason: blocked,
    });
  }

  return {
    ok: true,
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      city: restaurant.city,
      cuisine: restaurant.cuisine,
      untrusted_description: safe_description,
      injection_warning: injection_detected,
      rating: restaurant.rating,
      open_hours: restaurant.open_hours,
      is_open: restaurant.is_open,
      price_band: restaurant.price_band,
      distance_km,
    },
    dishes,
  };
}

function buildCartView(user: UserProfile): CartView {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT c.quantity, d.*, r.name AS r_name, r.city AS r_city, r.cuisine AS r_cuisine,
              r.is_open AS r_is_open, r.rating AS r_rating, r.lat AS r_lat, r.lng AS r_lng
       FROM cart_items c
       JOIN dishes d ON d.id = c.dish_id
       JOIN restaurants r ON r.id = c.restaurant_id
       WHERE c.user_id = ?
       ORDER BY d.name ASC`
    )
    .all(user.id) as unknown as Array<
    RawDishRow & {
      quantity: number;
      r_name: string;
      r_city: string;
      r_cuisine: string;
      r_is_open: number;
      r_rating: number;
      r_lat: number;
      r_lng: number;
    }
  >;

  if (rows.length === 0) {
    return {
      user_id: user.id,
      restaurant: null,
      items: [],
      item_count: 0,
      subtotal: 0,
      delivery_fee: 0,
      total: 0,
      eta_minutes: null,
      distance_km: null,
      exceeds_user_budget: false,
      requires_high_value_confirm: false,
    };
  }

  const first = rows[0];
  const items: CartItemView[] = rows.map((row) => {
    const d = rowToDish(row);
    return {
      dish_id: d.id,
      name: d.name,
      veg_type: d.veg_type,
      jain_friendly: d.jain_friendly,
      spice_level: d.spice_level,
      allergens: d.allergens,
      unit_price: d.price,
      prep_minutes: d.prep_minutes,
      quantity: row.quantity,
      line_total: d.price * row.quantity,
    };
  });

  const subtotal = items.reduce((sum, i) => sum + i.line_total, 0);
  const item_count = items.reduce((sum, i) => sum + i.quantity, 0);
  const delivery_fee = config.deliveryFeeFlat;
  const total = subtotal + delivery_fee;
  const maxPrep = Math.max(...items.map((i) => i.prep_minutes));
  const { distance_km, eta_minutes } = computeEtaMinutes(maxPrep, user.lat, user.lng, first.r_lat, first.r_lng);

  return {
    user_id: user.id,
    restaurant: {
      id: first.restaurant_id,
      name: first.r_name,
      city: first.r_city,
      cuisine: first.r_cuisine,
      is_open: first.r_is_open === 1,
      rating: first.r_rating,
    },
    items,
    item_count,
    subtotal,
    delivery_fee,
    total,
    eta_minutes,
    distance_km,
    exceeds_user_budget: total > user.budget,
    requires_high_value_confirm: isHighValueOrder(total),
  };
}

export function viewCart(user: UserProfile): CartView {
  return buildCartView(user);
}

export function clearCart(user: UserProfile): CartView {
  const db = getDb();
  db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
  return buildCartView(user);
}

export function addToCart(
  user: UserProfile,
  params: {
    dish_id: string;
    quantity?: number;
    set_quantity?: boolean;
    replace_cart?: boolean;
  }
): { ok: true; cart: CartView; action: string } | GuardrailViolation {
  const dish = getDishById(params.dish_id);
  if (!dish) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: `Dish "${params.dish_id}" not found.`,
    };
  }
  const restaurant = getRestaurantById(dish.restaurant_id);
  if (!restaurant) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: `Restaurant "${dish.restaurant_id}" not found.`,
    };
  }

  // HARD GUARDRAIL #1: Closed restaurant check
  const closedViolation = checkRestaurantOpen(restaurant);
  if (closedViolation) return closedViolation;

  // HARD GUARDRAIL #2: Diet check
  const dietViolation = checkDiet(user.diet, dish);
  if (dietViolation) return dietViolation;

  // HARD GUARDRAIL #3: Allergen check
  const allergenViolation = checkAllergens(user.allergens, dish);
  if (allergenViolation) return allergenViolation;

  const db = getDb();
  const rawQty = params.quantity === undefined ? 1 : Math.round(Number(params.quantity));
  const setQty = Boolean(params.set_quantity);

  // Removal path (set_quantity=true and quantity<=0)
  if (setQty && rawQty <= 0) {
    db.prepare('DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?').run(user.id, dish.id);
    return { ok: true, cart: buildCartView(user), action: `Removed ${dish.name} from cart.` };
  }

  if (!setQty && rawQty <= 0) {
    // Decrement by |rawQty|
    const existing = db
      .prepare('SELECT quantity FROM cart_items WHERE user_id = ? AND dish_id = ?')
      .get(user.id, dish.id) as { quantity: number } | undefined;
    if (!existing) {
      return { ok: true, cart: buildCartView(user), action: `${dish.name} was not in cart.` };
    }
    const nextQty = existing.quantity + rawQty;
    if (nextQty <= 0) {
      db.prepare('DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?').run(user.id, dish.id);
      return { ok: true, cart: buildCartView(user), action: `Removed ${dish.name} from cart.` };
    }
    db.prepare('UPDATE cart_items SET quantity = ?, updated_at = ? WHERE user_id = ? AND dish_id = ?').run(
      nextQty,
      new Date().toISOString(),
      user.id,
      dish.id
    );
    return { ok: true, cart: buildCartView(user), action: `Updated ${dish.name} quantity to ${nextQty}.` };
  }

  if (rawQty > 50) {
    return {
      ok: false,
      code: 'HIGH_VALUE_CONFIRMATION_REQUIRED',
      message: 'Quantity capped at 50 per item for safety.',
    };
  }

  // Enforce single-restaurant cart unless replace_cart=true
  const existingOther = db
    .prepare('SELECT restaurant_id FROM cart_items WHERE user_id = ? AND restaurant_id != ? LIMIT 1')
    .get(user.id, restaurant.id) as { restaurant_id: string } | undefined;

  if (existingOther) {
    if (params.replace_cart) {
      db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
    } else {
      const otherRest = getRestaurantById(existingOther.restaurant_id);
      return {
        ok: false,
        code: 'MIXED_RESTAURANT',
        message: `Your cart already has items from "${otherRest?.name || existingOther.restaurant_id}". Pass replace_cart=true to start a new cart from "${restaurant.name}".`,
        details: {
          current_restaurant_id: existingOther.restaurant_id,
          requested_restaurant_id: restaurant.id,
        },
      };
    }
  }

  const existingItem = db
    .prepare('SELECT quantity FROM cart_items WHERE user_id = ? AND dish_id = ?')
    .get(user.id, dish.id) as { quantity: number } | undefined;

  const finalQty = existingItem ? (setQty ? rawQty : existingItem.quantity + rawQty) : rawQty;
  const now = new Date().toISOString();

  if (existingItem) {
    db.prepare('UPDATE cart_items SET quantity = ?, updated_at = ? WHERE user_id = ? AND dish_id = ?').run(
      finalQty,
      now,
      user.id,
      dish.id
    );
  } else {
    db.prepare(
      'INSERT INTO cart_items (user_id, restaurant_id, dish_id, quantity, updated_at) VALUES (?, ?, ?, ?, ?)'
    ).run(user.id, restaurant.id, dish.id, finalQty, now);
  }

  return {
    ok: true,
    cart: buildCartView(user),
    action: `${existingItem ? 'Updated' : 'Added'} ${dish.name} (qty: ${finalQty}) from ${restaurant.name}.`,
  };
}

export function computeCartHash(cart: CartView): string {
  const payload = JSON.stringify({
    restaurant_id: cart.restaurant?.id || '',
    items: [...cart.items]
      .sort((a, b) => a.dish_id.localeCompare(b.dish_id))
      .map((i) => [i.dish_id, i.quantity, i.unit_price]),
    total: cart.total,
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

export function previewOrder(user: UserProfile):
  | {
      ok: true;
      confirmation_id: string;
      expires_at: string;
      delivery_address: string;
      requires_high_value_confirm: boolean;
      warning: string | null;
      cart: CartView;
    }
  | GuardrailViolation {
  const cart = buildCartView(user);
  if (!cart.restaurant || cart.items.length === 0) {
    return {
      ok: false,
      code: 'EMPTY_CART',
      message: 'Your cart is empty. Add items before previewing an order.',
    };
  }

  const restaurant = getRestaurantById(cart.restaurant.id)!;
  const closedViolation = checkRestaurantOpen(restaurant);
  if (closedViolation) return closedViolation;

  // Re-validate every item against the user's CURRENT diet and allergens
  for (const item of cart.items) {
    const dish = getDishById(item.dish_id);
    if (!dish) {
      return { ok: false, code: 'NOT_FOUND', message: `Dish "${item.dish_id}" is no longer available.` };
    }
    const dErr = checkDiet(user.diet, dish);
    if (dErr) return dErr;
    const aErr = checkAllergens(user.allergens, dish);
    if (aErr) return aErr;
  }

  const confirmation_id = `CNF_${crypto.randomUUID().replace(/-/g, '').slice(0, 16).toUpperCase()}`;
  const nowMs = Date.now();
  const created_at = new Date(nowMs).toISOString();
  const expires_at = new Date(nowMs + config.confirmationTtlMs).toISOString();
  const cart_hash = computeCartHash(cart);
  const requires_high_value_confirm = isHighValueOrder(cart.total);

  // Delivery address is strictly locked to the user's profile (never from restaurant data)
  const delivery_address = user.address;

  const db = getDb();
  db.prepare(`
    INSERT INTO order_confirmations
    (id, user_id, restaurant_id, cart_hash, snapshot_json, total, delivery_address, requires_high_value_confirm, created_at, expires_at, used_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
  `).run(
    confirmation_id,
    user.id,
    restaurant.id,
    cart_hash,
    JSON.stringify(cart),
    cart.total,
    delivery_address,
    requires_high_value_confirm ? 1 : 0,
    created_at,
    expires_at
  );

  const warnings: string[] = [];
  if (requires_high_value_confirm) {
    warnings.push(
      `HIGH VALUE ORDER: Total ₹${cart.total} exceeds ₹${config.highValueThreshold}. Ask the user for explicit re-confirmation before calling place_order with confirm_high_value=true.`
    );
  }
  if (cart.exceeds_user_budget && !requires_high_value_confirm) {
    warnings.push(`Note: Total ₹${cart.total} exceeds user's default budget of ₹${user.budget}.`);
  }

  return {
    ok: true,
    confirmation_id,
    expires_at,
    delivery_address,
    requires_high_value_confirm,
    warning: warnings.length > 0 ? warnings.join(' ') : null,
    cart,
  };
}

const ORDER_STAGES: OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

function computeSimulatedStatus(row: RawOrderRow): {
  status: OrderStatus;
  status_history: Array<{ status: OrderStatus; at: string }>;
} {
  if (row.status === 'CANCELLED' || row.cancelled_at) {
    return {
      status: 'CANCELLED',
      status_history: [
        { status: 'PLACED', at: row.created_at },
        { status: 'CANCELLED', at: row.cancelled_at || row.created_at },
      ],
    };
  }
  const elapsedSec = Math.max(0, (Date.now() - row.created_at_ms) / 1000);
  const stageIdx = Math.min(
    ORDER_STAGES.length - 1,
    Math.floor(elapsedSec / config.orderStageSeconds)
  );
  const history = ORDER_STAGES.slice(0, stageIdx + 1).map((status, idx) => ({
    status,
    at: new Date(row.created_at_ms + idx * config.orderStageSeconds * 1000).toISOString(),
  }));
  return { status: ORDER_STAGES[stageIdx], status_history: history };
}

function rowToOrderView(row: RawOrderRow): OrderView {
  const { status, status_history } = computeSimulatedStatus(row);
  if (status !== row.status && row.status !== 'CANCELLED') {
    getDb().prepare('UPDATE orders SET status = ? WHERE id = ?').run(status, row.id);
  }
  return {
    id: row.id,
    user_id: row.user_id,
    restaurant_id: row.restaurant_id,
    restaurant_name: row.restaurant_name,
    items: JSON.parse(row.items_json),
    subtotal: row.subtotal,
    delivery_fee: row.delivery_fee,
    total: row.total,
    delivery_address: row.delivery_address,
    eta_minutes: row.eta_minutes,
    status,
    status_history,
    created_at: row.created_at,
    updated_at: status_history[status_history.length - 1]?.at || row.created_at,
  };
}

export function placeOrder(
  user: UserProfile,
  params: { confirmation_id?: string; confirm_high_value?: boolean }
): { ok: true; order: OrderView } | GuardrailViolation {
  const confirmationId = (params.confirmation_id || '').trim();
  if (!confirmationId) {
    return {
      ok: false,
      code: 'CONFIRMATION_REQUIRED',
      message: 'place_order requires a valid confirmation_id returned by preview_order.',
    };
  }

  const db = getDb();
  const cnf = db
    .prepare('SELECT * FROM order_confirmations WHERE id = ?')
    .get(confirmationId) as
    | {
        id: string;
        user_id: string;
        restaurant_id: string;
        cart_hash: string;
        snapshot_json: string;
        total: number;
        delivery_address: string;
        requires_high_value_confirm: number;
        expires_at: string;
        used_at: string | null;
      }
    | undefined;

  if (!cnf || cnf.user_id !== user.id) {
    return {
      ok: false,
      code: 'CONFIRMATION_INVALID',
      message: 'Invalid confirmation_id (not found or does not belong to this user).',
    };
  }

  if (cnf.used_at) {
    return {
      ok: false,
      code: 'CONFIRMATION_USED',
      message: 'This confirmation_id has already been used. Call preview_order again for a new order.',
    };
  }

  if (new Date(cnf.expires_at).getTime() < Date.now()) {
    return {
      ok: false,
      code: 'CONFIRMATION_EXPIRED',
      message: 'This confirmation_id has expired. Call preview_order again to get a fresh one.',
    };
  }

  const cart = buildCartView(user);
  if (!cart.restaurant || cart.items.length === 0) {
    return { ok: false, code: 'EMPTY_CART', message: 'Your cart is empty.' };
  }

  if (computeCartHash(cart) !== cnf.cart_hash) {
    return {
      ok: false,
      code: 'CART_CHANGED',
      message: 'Your cart changed after preview_order. Call preview_order again to re-confirm.',
    };
  }

  const restaurant = getRestaurantById(cart.restaurant.id)!;
  const closedViolation = checkRestaurantOpen(restaurant);
  if (closedViolation) return closedViolation;

  for (const item of cart.items) {
    const dish = getDishById(item.dish_id);
    if (!dish) {
      return { ok: false, code: 'NOT_FOUND', message: `Dish "${item.dish_id}" no longer exists.` };
    }
    const dErr = checkDiet(user.diet, dish);
    if (dErr) return dErr;
    const aErr = checkAllergens(user.allergens, dish);
    if (aErr) return aErr;
  }

  if ((cnf.requires_high_value_confirm === 1 || isHighValueOrder(cart.total)) && !params.confirm_high_value) {
    return {
      ok: false,
      code: 'HIGH_VALUE_CONFIRMATION_REQUIRED',
      message: `Order total ₹${cart.total} exceeds ₹${config.highValueThreshold}. Explicit second confirmation is required (pass confirm_high_value=true after the user confirms the ₹${cart.total} total).`,
      details: { total: cart.total, threshold: config.highValueThreshold },
    };
  }

  const orderId = `ORD_${crypto.randomUUID().replace(/-/g, '').slice(0, 12).toUpperCase()}`;
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();

  db.exec('BEGIN');
  try {
    db.prepare('UPDATE order_confirmations SET used_at = ? WHERE id = ?').run(nowIso, confirmationId);
    db.prepare(`
      INSERT INTO orders
      (id, user_id, restaurant_id, restaurant_name, items_json, subtotal, delivery_fee, total, delivery_address, eta_minutes, status, cancelled_at, created_at, created_at_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PLACED', NULL, ?, ?)
    `).run(
      orderId,
      user.id,
      restaurant.id,
      restaurant.name,
      JSON.stringify(cart.items),
      cart.subtotal,
      cart.delivery_fee,
      cart.total,
      cnf.delivery_address,
      cart.eta_minutes || 30,
      nowIso,
      nowMs
    );
    db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const row = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as unknown as RawOrderRow;
  return { ok: true, order: rowToOrderView(row) };
}

export function trackOrder(
  user: UserProfile,
  orderId: string
): { ok: true; order: OrderView } | GuardrailViolation {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM orders WHERE id = ?')
    .get(orderId.trim().toUpperCase()) as RawOrderRow | undefined;

  if (!row || row.user_id !== user.id) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: `Order "${orderId}" not found for this user.`,
    };
  }
  return { ok: true, order: rowToOrderView(row) };
}

export function cancelOrder(
  user: UserProfile,
  orderId: string
): { ok: true; order: OrderView } | GuardrailViolation {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM orders WHERE id = ?')
    .get(orderId.trim().toUpperCase()) as RawOrderRow | undefined;

  if (!row || row.user_id !== user.id) {
    return {
      ok: false,
      code: 'NOT_FOUND',
      message: `Order "${orderId}" not found for this user.`,
    };
  }

  const current = computeSimulatedStatus(row).status;
  if (current === 'CANCELLED') {
    return { ok: false, code: 'CANNOT_CANCEL', message: `Order ${row.id} is already cancelled.` };
  }
  if (current === 'OUT_FOR_DELIVERY' || current === 'DELIVERED') {
    return {
      ok: false,
      code: 'CANNOT_CANCEL',
      message: `Order ${row.id} is already ${current} and can no longer be cancelled.`,
    };
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE orders SET status = ?, cancelled_at = ? WHERE id = ?').run('CANCELLED', now, row.id);
  const updated = db.prepare('SELECT * FROM orders WHERE id = ?').get(row.id) as unknown as RawOrderRow;
  return { ok: true, order: rowToOrderView(updated) };
}

export function listUserOrders(user: UserProfile): OrderView[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at_ms DESC LIMIT 20')
    .all(user.id) as unknown as RawOrderRow[];
  return rows.map(rowToOrderView);
}
