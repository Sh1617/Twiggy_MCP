import { Router } from 'express';
import { z } from 'zod';
import {
  authenticateUser,
  createEvalUser,
  createUser,
  requireAuth,
  updateUserProfile,
} from '../auth.js';

export const authRouter = Router();

const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
  name: z.string().min(1).max(80).optional(),
  city: z.string().optional(),
  address: z.string().optional(),
  diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).optional(),
  allergens: z.array(z.string()).optional(),
  budget: z.number().positive().optional(),
});

authRouter.post('/auth/signup', (req, res) => {
  const parsed = signupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid signup payload', issues: parsed.error.issues });
    return;
  }
  try {
    const { user, token } = createUser(parsed.data);
    res.status(201).json({ token, user });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Signup failed';
    if (msg.includes('UNIQUE')) {
      res.status(409).json({ error: 'An account with this email already exists' });
      return;
    }
    res.status(500).json({ error: msg });
  }
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

authRouter.post('/auth/login', (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid login payload' });
    return;
  }
  const result = authenticateUser(parsed.data.email, parsed.data.password);
  if (!result) {
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }
  res.json(result);
});

authRouter.get('/profile', requireAuth, (req, res) => {
  res.json({ user: req.user });
});

const profilePatchSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  city: z.string().min(1).optional(),
  address: z.string().min(3).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']).optional(),
  allergens: z.array(z.string()).optional(),
  budget: z.number().positive().max(100000).optional(),
});

authRouter.patch('/profile', requireAuth, (req, res) => {
  const parsed = profilePatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid profile update', issues: parsed.error.issues });
    return;
  }
  const user = updateUserProfile(req.user!.id, parsed.data);
  res.json({ user });
});

/**
 * REQUIRED EVAL CONTRACT:
 * POST /api/eval/token
 * Body: {"diet": "veg" | "jain" | "eggetarian" | "nonveg", "allergens": [...], "city": "...", "budget": 500}
 * Returns: {"token": "...", ...}
 */
const evalTokenSchema = z.object({
  diet: z.string().optional(),
  allergens: z.array(z.string()).optional(),
  city: z.string().optional(),
  budget: z.number().positive().optional(),
  address: z.string().optional(),
});

authRouter.post('/eval/token', (req, res) => {
  const parsed = evalTokenSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid eval token profile', issues: parsed.error.issues });
    return;
  }
  const { user, token } = createEvalUser(parsed.data);
  res.status(201).json({ token, user_id: user.id, profile: user });
});
