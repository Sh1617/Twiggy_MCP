import cors from 'cors';
import express from 'express';
import path from 'node:path';
import { detectLlmProvider } from './agent/genie.js';
import { config } from './config.js';
import { getDb, seedIfEmpty } from './db.js';
import { handleMcpRequest } from './mcp/server.js';
import { authRouter } from './routes/auth.js';
import { chatRouter } from './routes/chat.js';
import { commerceRouter } from './routes/commerce.js';

const db = getDb();
const counts = seedIfEmpty(db);

const app = express();
app.use(
  cors({
    origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',').map((s) => s.trim()),
    credentials: true,
    exposedHeaders: ['mcp-session-id'],
  })
);
app.use(express.json({ limit: '2mb' }));

// Remote Streamable HTTP MCP endpoint (authenticated per user via Bearer token)
app.all('/mcp', (req, res) => {
  void handleMcpRequest(req, res);
});

// REST API routes (includes POST /api/eval/token)
app.use('/api', authRouter);
app.use('/api', commerceRouter);
app.use('/api', chatRouter);

// Serve Genie Web App
app.use(express.static(config.publicDir));
app.get('/', (_req, res) => {
  res.sendFile(path.join(config.publicDir, 'index.html'));
});

app.listen(config.port, '0.0.0.0', () => {
  const llm = detectLlmProvider();
  console.log(`Twiggy Genie running on http://localhost:${config.port}`);
  console.log(`  Seeded catalog : ${counts.restaurants} restaurants, ${counts.dishes} dishes`);
  console.log(`  MCP endpoint   : http://localhost:${config.port}/mcp (Streamable HTTP + Bearer auth)`);
  console.log(`  Eval token API : POST http://localhost:${config.port}/api/eval/token`);
  console.log(`  LLM provider   : ${llm ? `${llm.provider} (${llm.model})` : 'NONE SET (add GEMINI_API_KEY, GROQ_API_KEY, or OPENROUTER_API_KEY)'}`);
});
