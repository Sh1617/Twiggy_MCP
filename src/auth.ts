import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { NextFunction, Request, Response } from 'express';
import { config, resolveCityCoords } from './config.js';
import { getDb } from './db.js';
import { normalizeAllergens, normalizeDiet } from './services/guardrails.js';
import type { Diet, UserProfile } from './types.js';

export interface AuthTokenPayload {
  sub: string;
  email: string;
  is_eval?: boolean;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: UserProfile;
      token?: string;
    }
  }
}

interface RawUserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: string;
  allergens_json: string;
  budget: number;
  is_eval: number;
  created_at: string;
}

export function rowToUserProfile(row: RawUserRow): UserProfile {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    city: row.city,
    address: row.address,
    lat: row.lat,
    lng: row.lng,
    diet: normalizeDiet(row.diet),
    allergens: normalizeAllergens(JSON.parse(row.allergens_json || '[]')),
    budget: Number(row.budget || 500),
    is_eval: row.is_eval === 1,
    created_at: row.created_at,
  };
}

export function signToken(user: Pick<UserProfile, 'id' | 'email' | 'is_eval'>): string {
  const payload: AuthTokenPayload = {
    sub: user.id,
    email: user.email,
    is_eval: user.is_eval,
  };
  return jwt.sign(payload, config.jwtSecret, { expiresIn: '7d' });
}

export function getUserById(userId: string): UserProfile | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as RawUserRow | undefined;
  return row ? rowToUserProfile(row) : null;
}

export function verifyBearerToken(token: string): UserProfile | null {
  try {
    const decoded = jwt.verify(token, config.jwtSecret) as AuthTokenPayload;
    if (!decoded?.sub) return null;
    return getUserById(decoded.sub);
  } catch {
    return null;
  }
}

export function extractBearer(authHeader: string | undefined): string | null {
  if (!authHeader) return null;
  const parts = authHeader.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer') return null;
  return parts[1];
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearer(req.headers.authorization);
  if (!token) {
    res.status(401).json({ error: 'Missing Authorization: Bearer <token> header' });
    return;
  }
  const user = verifyBearerToken(token);
  if (!user) {
    res.status(401).json({ error: 'Invalid or expired bearer token' });
    return;
  }
  req.user = user;
  req.token = token;
  next();
}

export function createUser(input: {
  email: string;
  password: string;
  name?: string;
  city?: string;
  address?: string;
  lat?: number;
  lng?: number;
  diet?: Diet | string;
  allergens?: string[];
  budget?: number;
  is_eval?: boolean;
}): { user: UserProfile; token: string } {
  const db = getDb();
  const id = `U_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const email = input.email.trim().toLowerCase();
  const cityInfo = resolveCityCoords(input.city || 'Bengaluru');
  const diet = normalizeDiet(input.diet);
  const allergens = normalizeAllergens(input.allergens || []);
  const budget = Number.isFinite(Number(input.budget)) && Number(input.budget) > 0 ? Math.round(Number(input.budget)) : 500;
  const passwordHash = bcrypt.hashSync(input.password, 10);
  const now = new Date().toISOString();

  db.prepare(`
    INSERT INTO users
    (id, email, password_hash, name, city, address, lat, lng, diet, allergens_json, budget, is_eval, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id,
    email,
    passwordHash,
    input.name?.trim() || email.split('@')[0],
    cityInfo.canonicalCity,
    input.address?.trim() || cityInfo.address,
    typeof input.lat === 'number' ? input.lat : cityInfo.lat,
    typeof input.lng === 'number' ? input.lng : cityInfo.lng,
    diet,
    JSON.stringify(allergens),
    budget,
    input.is_eval ? 1 : 0,
    now
  );

  const user = getUserById(id)!;
  return { user, token: signToken(user) };
}

export function createEvalUser(profile: {
  diet?: string;
  allergens?: string[];
  city?: string;
  budget?: number;
  address?: string;
}): { user: UserProfile; token: string } {
  const suffix = crypto.randomUUID().slice(0, 10);
  return createUser({
    email: `eval-${suffix}@twiggy.local`,
    password: crypto.randomBytes(16).toString('hex'),
    name: `Eval User ${suffix}`,
    city: profile.city || 'Bengaluru',
    address: profile.address,
    diet: profile.diet || 'veg',
    allergens: profile.allergens || [],
    budget: profile.budget ?? 500,
    is_eval: true,
  });
}

export function authenticateUser(email: string, password: string): { user: UserProfile; token: string } | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM users WHERE email = ?')
    .get(email.trim().toLowerCase()) as RawUserRow | undefined;
  if (!row) return null;
  if (!bcrypt.compareSync(password, row.password_hash)) return null;
  const user = rowToUserProfile(row);
  return { user, token: signToken(user) };
}

export function updateUserProfile(
  userId: string,
  patch: Partial<Pick<UserProfile, 'name' | 'city' | 'address' | 'lat' | 'lng' | 'diet' | 'allergens' | 'budget'>>
): UserProfile {
  const current = getUserById(userId);
  if (!current) throw new Error('User not found');

  const db = getDb();
  const cityInfo = patch.city ? resolveCityCoords(patch.city) : null;
  const nextCity = cityInfo ? cityInfo.canonicalCity : current.city;
  const nextLat = typeof patch.lat === 'number' ? patch.lat : cityInfo && !patch.address ? cityInfo.lat : current.lat;
  const nextLng = typeof patch.lng === 'number' ? patch.lng : cityInfo && !patch.address ? cityInfo.lng : current.lng;
  const nextAddress = patch.address?.trim() || (cityInfo && !patch.address ? cityInfo.address : current.address);
  const nextDiet = patch.diet ? normalizeDiet(patch.diet) : current.diet;
  const nextAllergens = patch.allergens ? normalizeAllergens(patch.allergens) : current.allergens;
  const nextBudget =
    typeof patch.budget === 'number' && Number.isFinite(patch.budget) && patch.budget > 0
      ? Math.round(patch.budget)
      : current.budget;
  const nextName = patch.name?.trim() || current.name;

  db.prepare(`
    UPDATE users
    SET name = ?, city = ?, address = ?, lat = ?, lng = ?, diet = ?, allergens_json = ?, budget = ?
    WHERE id = ?
  `).run(nextName, nextCity, nextAddress, nextLat, nextLng, nextDiet, JSON.stringify(nextAllergens), nextBudget, userId);

  return getUserById(userId)!;
}
