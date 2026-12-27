import { Router } from 'express';
import { z } from 'zod';
import { runGenieTurn } from '../agent/genie.js';
import { requireAuth } from '../auth.js';

export const chatRouter = Router();

const chatSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(['user', 'assistant']),
        content: z.string().min(1).max(4000),
      })
    )
    .min(1)
    .max(40),
});

chatRouter.post('/chat', requireAuth, async (req, res) => {
  const parsed = chatSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid chat payload', issues: parsed.error.issues });
    return;
  }

  // Server-Sent Events stream for live tokens, tool traces, cart & order updates
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  const sendEvent = (data: unknown) => {
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  try {
    await runGenieTurn({
      user: req.user!,
      bearerToken: req.token!,
      messages: parsed.data.messages,
      onEvent: sendEvent,
    });
  } catch (err) {
    sendEvent({
      type: 'error',
      message: err instanceof Error ? err.message : 'Genie encountered an error.',
    });
  } finally {
    res.end();
  }
});
