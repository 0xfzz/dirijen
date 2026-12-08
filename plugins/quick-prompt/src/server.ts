import type { PluginServerContext } from '@dirijen/web-sdk/server';
import { Hono } from 'hono';
import {
  DEFAULT_QUICK_PROMPTS,
  normalizeQuickPrompts,
  PLUGIN_ID,
  type QuickPromptItem,
  type QuickPromptListResponse,
} from './shared.ts';

const PROMPTS_KEY = 'prompts';

interface StoredQuickPrompts {
  readonly items?: readonly QuickPromptItem[];
}

function readStoredPrompts(ctx: PluginServerContext): QuickPromptListResponse {
  const stored = ctx.scopedDb.get<StoredQuickPrompts>(PROMPTS_KEY, 'global');
  if (stored === undefined || !Array.isArray(stored.items)) {
    return { items: [...DEFAULT_QUICK_PROMPTS], customized: false };
  }
  return {
    items: normalizeQuickPrompts(stored.items),
    customized: true,
  };
}

export function onStart(ctx: PluginServerContext): void {
  const app = new Hono();

  app.get('/prompts', (c) => {
    return c.json(readStoredPrompts(ctx), 200);
  });

  app.put('/prompts', async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: { code: 'BAD_REQUEST', message: 'invalid JSON body' } }, 400);
    }

    const rawItems =
      typeof body === 'object' && body !== null && 'items' in body
        ? (body as { items?: unknown }).items
        : undefined;
    if (!Array.isArray(rawItems)) {
      return c.json({ error: { code: 'BAD_REQUEST', message: 'items array is required' } }, 400);
    }

    const items = normalizeQuickPrompts(rawItems);
    ctx.scopedDb.set(PROMPTS_KEY, { items }, 'global');
    const payload: QuickPromptListResponse = { items, customized: true };
    ctx.events?.publish('prompts.updated', payload);
    return c.json(payload, 200);
  });

  app.post('/prompts/reset', (c) => {
    ctx.scopedDb.delete(PROMPTS_KEY, 'global');
    const payload: QuickPromptListResponse = {
      items: [...DEFAULT_QUICK_PROMPTS],
      customized: false,
    };
    ctx.events?.publish('prompts.updated', payload);
    return c.json(payload, 200);
  });

  ctx.routes?.mount(`/api/plugins/${PLUGIN_ID}`, app);
}

export function onStop(): void {}

export default { onStart, onStop };
