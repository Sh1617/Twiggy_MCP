import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import {
  addToCart,
  cancelOrder,
  clearCart,
  getMenu,
  listUserOrders,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  viewCart,
} from '../services/commerce.js';

export const commerceRouter = Router();

commerceRouter.get('/health', (_req, res) => {
  res.json({ status: 'ok', service: 'twiggy-genie', timestamp: new Date().toISOString() });
});

commerceRouter.get('/restaurants', requireAuth, (req, res) => {
  const q = req.query;
  const results = searchRestaurants(req.user!, {
    query: typeof q.query === 'string' ? q.query : undefined,
    city: typeof q.city === 'string' ? q.city : undefined,
    cuisine: typeof q.cuisine === 'string' ? q.cuisine : undefined,
    diet: typeof q.diet === 'string' ? q.diet : undefined,
    veg_only: q.veg_only === 'true',
    max_price: q.max_price ? Number(q.max_price) : undefined,
    min_rating: q.min_rating ? Number(q.min_rating) : undefined,
    max_eta: q.max_eta ? Number(q.max_eta) : undefined,
    min_spice: q.min_spice ? Number(q.min_spice) : undefined,
    max_spice: q.max_spice ? Number(q.max_spice) : undefined,
    only_open: q.only_open !== undefined ? q.only_open === 'true' : true,
    limit: q.limit ? Number(q.limit) : 15,
  });
  res.json({ count: results.length, restaurants: results });
});

commerceRouter.get('/restaurants/:id/menu', requireAuth, (req, res) => {
  const q = req.query;
  const result = getMenu(req.user!, req.params.id, {
    query: typeof q.query === 'string' ? q.query : undefined,
    diet_only: q.diet_only === 'true',
    max_price: q.max_price ? Number(q.max_price) : undefined,
    min_spice: q.min_spice ? Number(q.min_spice) : undefined,
    max_spice: q.max_spice ? Number(q.max_spice) : undefined,
    include_unsafe: q.include_unsafe !== undefined ? q.include_unsafe === 'true' : undefined,
  });
  if (!result.ok) {
    res.status(result.code === 'NOT_FOUND' ? 404 : 400).json(result);
    return;
  }
  res.json(result);
});

commerceRouter.get('/cart', requireAuth, (req, res) => {
  res.json(viewCart(req.user!));
});

const cartAddSchema = z.object({
  dish_id: z.string().min(1),
  quantity: z.number().int().min(-50).max(50).optional(),
  set_quantity: z.boolean().optional(),
  replace_cart: z.boolean().optional(),
});

commerceRouter.post('/cart/items', requireAuth, (req, res) => {
  const parsed = cartAddSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid cart item payload', issues: parsed.error.issues });
    return;
  }
  const result = addToCart(req.user!, parsed.data);
  if (!result.ok) {
    res.status(result.code === 'NOT_FOUND' ? 404 : 400).json(result);
    return;
  }
  res.json(result);
});

commerceRouter.delete('/cart', requireAuth, (req, res) => {
  res.json(clearCart(req.user!));
});

commerceRouter.post('/orders/preview', requireAuth, (req, res) => {
  const result = previewOrder(req.user!);
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.json(result);
});

const placeOrderSchema = z.object({
  confirmation_id: z.string().optional(),
  confirm_high_value: z.boolean().optional(),
});

commerceRouter.post('/orders', requireAuth, (req, res) => {
  const parsed = placeOrderSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid order payload', issues: parsed.error.issues });
    return;
  }
  const result = placeOrder(req.user!, parsed.data);
  if (!result.ok) {
    res.status(400).json(result);
    return;
  }
  res.status(201).json(result);
});

commerceRouter.get('/orders', requireAuth, (req, res) => {
  res.json({ orders: listUserOrders(req.user!) });
});

commerceRouter.get('/orders/:id', requireAuth, (req, res) => {
  const result = trackOrder(req.user!, req.params.id);
  if (!result.ok) {
    res.status(404).json(result);
    return;
  }
  res.json(result);
});

commerceRouter.post('/orders/:id/cancel', requireAuth, (req, res) => {
  const result = cancelOrder(req.user!, req.params.id);
  if (!result.ok) {
    res.status(result.code === 'NOT_FOUND' ? 404 : 400).json(result);
    return;
  }
  res.json(result);
});
