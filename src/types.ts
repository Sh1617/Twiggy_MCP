export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type VegType = 'veg' | 'egg' | 'nonveg';
export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  budget: number;
  is_eval: boolean;
  created_at: string;
}

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface CartItemView {
  dish_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  unit_price: number;
  prep_minutes: number;
  quantity: number;
  line_total: number;
}

export interface CartView {
  user_id: string;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    is_open: boolean;
    rating: number;
  } | null;
  items: CartItemView[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  total: number;
  eta_minutes: number | null;
  distance_km: number | null;
  exceeds_user_budget: boolean;
  requires_high_value_confirm: boolean;
}

export interface OrderView {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  items: CartItemView[];
  subtotal: number;
  delivery_fee: number;
  total: number;
  delivery_address: string;
  eta_minutes: number;
  status: OrderStatus;
  status_history: Array<{ status: OrderStatus; at: string }>;
  created_at: string;
  updated_at: string;
}

export interface GuardrailViolation {
  ok: false;
  code:
    | 'ALLERGEN_BLOCKED'
    | 'DIET_VIOLATION'
    | 'RESTAURANT_CLOSED'
    | 'MIXED_RESTAURANT'
    | 'EMPTY_CART'
    | 'NOT_FOUND'
    | 'FORBIDDEN'
    | 'CONFIRMATION_REQUIRED'
    | 'CONFIRMATION_INVALID'
    | 'CONFIRMATION_EXPIRED'
    | 'CONFIRMATION_USED'
    | 'CART_CHANGED'
    | 'HIGH_VALUE_CONFIRMATION_REQUIRED'
    | 'CANNOT_CANCEL';
  message: string;
  details?: Record<string, unknown>;
}
