import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '..');

export const config = {
  port: Number(process.env.PORT || 3000),
  jwtSecret: process.env.JWT_SECRET || 'dev-twiggy-genie-secret-change-in-prod',
  dbPath: process.env.DB_PATH
    ? path.resolve(process.env.DB_PATH)
    : path.join(ROOT_DIR, 'data', 'twiggy.sqlite'),
  dataDir: path.join(ROOT_DIR, 'data'),
  publicDir: path.join(ROOT_DIR, 'public'),
  mcpBaseUrl:
    process.env.MCP_BASE_URL ||
    `http://127.0.0.1:${Number(process.env.PORT || 3000)}/mcp`,
  orderStageSeconds: Math.max(2, Number(process.env.ORDER_STAGE_SECONDS || 20)),
  confirmationTtlMs: 5 * 60 * 1000, // 5 minutes
  highValueThreshold: 2000, // INR 2,000 extra confirmation guardrail
  deliveryFeeFlat: 35,
  corsOrigin: process.env.CORS_ORIGIN || '*',
  llm: {
    geminiApiKey: process.env.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    groqApiKey: process.env.GROQ_API_KEY || '',
    groqModel: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
    openrouterApiKey: process.env.OPENROUTER_API_KEY || '',
    openrouterModel: process.env.OPENROUTER_MODEL || 'google/gemini-2.5-flash',
  },
} as const;

export const CITY_COORDS: Record<string, { lat: number; lng: number; address: string }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946, address: 'MG Road, Indiranagar, Bengaluru' },
  Mumbai: { lat: 19.076, lng: 72.8777, address: 'Bandra West, Mumbai' },
  Delhi: { lat: 28.6139, lng: 77.209, address: 'Connaught Place, New Delhi' },
  Hyderabad: { lat: 17.385, lng: 78.4867, address: 'Banjara Hills, Hyderabad' },
  Chennai: { lat: 13.0827, lng: 80.2707, address: 'T. Nagar, Chennai' },
  Pune: { lat: 18.5204, lng: 73.8567, address: 'Koregaon Park, Pune' },
};

export function resolveCityCoords(city: string): { lat: number; lng: number; address: string; canonicalCity: string } {
  const match = Object.keys(CITY_COORDS).find(
    (c) => c.toLowerCase() === city.trim().toLowerCase()
  );
  if (match) {
    return { ...CITY_COORDS[match], canonicalCity: match };
  }
  return { ...CITY_COORDS.Bengaluru, canonicalCity: city.trim() || 'Bengaluru' };
}
