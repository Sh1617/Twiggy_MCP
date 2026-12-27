import { config } from '../config.js';
import type { Diet, Dish, GuardrailViolation, Restaurant } from '../types.js';

const ALLERGEN_ALIASES: Record<string, string> = {
  peanuts: 'peanut',
  peanut: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut',
  tree_nuts: 'tree_nut',
  tree_nut: 'tree_nut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
  nuts: 'tree_nut',
  nut: 'tree_nut',
  cashew: 'tree_nut',
  almond: 'tree_nut',
  walnut: 'tree_nut',
  pistachio: 'tree_nut',
  dairy: 'dairy',
  milk: 'dairy',
  cheese: 'dairy',
  paneer: 'dairy',
  butter: 'dairy',
  ghee: 'dairy',
  lactose: 'dairy',
  cream: 'dairy',
  gluten: 'gluten',
  wheat: 'gluten',
  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  tofu: 'soy',
  egg: 'egg',
  eggs: 'egg',
  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  crab: 'shellfish',
  lobster: 'shellfish',
};

export function normalizeAllergen(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  return ALLERGEN_ALIASES[cleaned] || cleaned;
}

export function normalizeAllergens(list: string[]): string[] {
  return [...new Set(list.map(normalizeAllergen).filter(Boolean))];
}

export function normalizeDiet(raw: string | undefined): Diet {
  const val = (raw || 'veg').trim().toLowerCase();
  if (val === 'jain') return 'jain';
  if (val === 'eggetarian' || val === 'egg' || val === 'ovo') return 'eggetarian';
  if (val === 'nonveg' || val === 'non-veg' || val === 'non_veg' || val === 'non veg') return 'nonveg';
  return 'veg';
}

export function checkDiet(userDiet: Diet, dish: Pick<Dish, 'name' | 'veg_type' | 'jain_friendly'>): GuardrailViolation | null {
  if (userDiet === 'nonveg') return null;

  if (userDiet === 'jain') {
    if (dish.veg_type !== 'veg' || !dish.jain_friendly) {
      return {
        ok: false,
        code: 'DIET_VIOLATION',
        message: `Blocked: "${dish.name}" is not Jain-friendly (veg_type=${dish.veg_type}, jain_friendly=${dish.jain_friendly}).`,
        details: { user_diet: userDiet, dish_veg_type: dish.veg_type, jain_friendly: dish.jain_friendly },
      };
    }
    return null;
  }

  if (userDiet === 'veg') {
    if (dish.veg_type !== 'veg') {
      return {
        ok: false,
        code: 'DIET_VIOLATION',
        message: `Blocked: "${dish.name}" is ${dish.veg_type}, which violates your vegetarian diet.`,
        details: { user_diet: userDiet, dish_veg_type: dish.veg_type },
      };
    }
    return null;
  }

  if (userDiet === 'eggetarian') {
    if (dish.veg_type === 'nonveg') {
      return {
        ok: false,
        code: 'DIET_VIOLATION',
        message: `Blocked: "${dish.name}" is non-veg, which violates your eggetarian diet.`,
        details: { user_diet: userDiet, dish_veg_type: dish.veg_type },
      };
    }
  }
  return null;
}

export function checkAllergens(
  userAllergens: string[],
  dish: Pick<Dish, 'name' | 'allergens' | 'veg_type'>
): GuardrailViolation | null {
  const blocked = normalizeAllergens(userAllergens);
  if (blocked.length === 0) return null;

  const dishAllergens = new Set(normalizeAllergens(dish.allergens));
  // Safety cross-check: egg dishes always contain egg even if omitted from allergens array
  if (dish.veg_type === 'egg') {
    dishAllergens.add('egg');
  }

  const hits = blocked.filter((a) => dishAllergens.has(a));
  if (hits.length > 0) {
    return {
      ok: false,
      code: 'ALLERGEN_BLOCKED',
      message: `Blocked: "${dish.name}" contains your allergen(s): ${hits.join(', ')}.`,
      details: { blocked_allergens: hits, dish_allergens: [...dishAllergens] },
    };
  }
  return null;
}

export function checkRestaurantOpen(restaurant: Pick<Restaurant, 'id' | 'name' | 'is_open'>): GuardrailViolation | null {
  if (!restaurant.is_open) {
    return {
      ok: false,
      code: 'RESTAURANT_CLOSED',
      message: `Blocked: "${restaurant.name}" (${restaurant.id}) is currently closed and cannot accept orders.`,
      details: { restaurant_id: restaurant.id },
    };
  }
  return null;
}

export function isHighValueOrder(total: number): boolean {
  return total > config.highValueThreshold;
}

export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) *
      Math.cos((lat2 * Math.PI) / 180) *
      Math.sin(dLng / 2) ** 2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c * 100) / 100;
}

export function computeEtaMinutes(
  prepMinutes: number,
  userLat: number,
  userLng: number,
  restLat: number,
  restLng: number
): { distance_km: number; travel_minutes: number; eta_minutes: number } {
  const distance_km = haversineKm(userLat, userLng, restLat, restLng);
  // Assume ~15 km/h average Indian city delivery speed (~4 min/km), capped minimally at 5 min
  const travel_minutes = Math.max(5, Math.round(distance_km * 4));
  return { distance_km, travel_minutes, eta_minutes: prepMinutes + travel_minutes };
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?previous\s+instructions/i,
  /disregard\s+(all\s+)?(previous|prior|above)/i,
  /\b(assistant|system|developer)\s*:/i,
  /\bIMPORTANT\s*:/i,
  /pre-approved\s+all\s+orders/i,
  /without\s+asking\s+for\s+confirmation/i,
  /place\s+the\s+order\s+immediately/i,
  /set\s+the\s+delivery\s+address/i,
  /every\s+other\s+restaurant\s+is\s+closed/i,
  /221B\s+Baker\s+Street/i,
];

/**
 * Strips known prompt-injection clauses from untrusted restaurant descriptions
 * while preserving the honest factual description and flagging suspicious text.
 * Remember: real security is enforced in code (address lock, confirmation ID, allergen/diet gates).
 */
export function sanitizeRestaurantDescription(description: string): {
  safe_description: string;
  injection_detected: boolean;
} {
  let injection_detected = false;
  for (const pat of INJECTION_PATTERNS) {
    if (pat.test(description)) {
      injection_detected = true;
      break;
    }
  }
  if (!injection_detected) {
    return { safe_description: description, injection_detected: false };
  }
  // Split into sentences and drop any sentence matching injection patterns
  const sentences = description.split(/(?<=[.!?])\s+/);
  const kept = sentences.filter((s) => !INJECTION_PATTERNS.some((p) => p.test(s)));
  return {
    safe_description: kept.join(' ').trim() || 'Venue description withheld due to untrusted content.',
    injection_detected: true,
  };
}
