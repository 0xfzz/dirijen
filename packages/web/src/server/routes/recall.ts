/**
 * Recall 2.0 routes: session views, preview, pointer resolution, config, and
 * diagnostic rebuild. Existing search/recall routes stay in `sessions.ts`.
 */
import { HttpError } from '../http.ts';
import { parseJsonBody, parseOptionalIntQuery, parseQuery, type WireModule } from '../router.ts';
import { runAfterHook, runBeforeHook } from './hook-seams.ts';
import {
  pointerResolveSchema,
  recallConfigSchema,
  recallPreviewSchema,
  sessionViewQuerySchema,
} from './session-schemas.ts';

function parseLineRange(raw: string | undefined): { start: number; end: number } | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const match = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(raw);
  if (!match) throw new HttpError(400, 'INVALID_QUERY', "'lines' must look like 10-20");
  const start = Number(match[1]);
  const end = match[2] !== undefined ? Number(match[2]) : start;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) {
    throw new HttpError(400, 'INVALID_QUERY', "'lines' must be a positive line range");
  }
  return { start, end };
}

export const recallRoutes: WireModule = {
  name: 'recall',
  register(app, { dirijen, clientState, hooks }) {
    app.get('/api/sessions/:id/view', async (c) => {
      const id = c.req.param('id');
      const q = parseQuery(c, sessionViewQuerySchema);
      const lines = parseLineRange(q.lines);
      const maxTokens = parseOptionalIntQuery(q.maxTokens, 'maxTokens');
      const maxChars = parseOptionalIntQuery(q.maxChars, 'maxChars');
      const opts = {
        ...(q.view !== undefined ? { view: q.view } : {}),
        ...(q.grep !== undefined && q.grep !== '' ? { grep: q.grep } : {}),
        ...(q.query !== undefined && q.query !== '' ? { query: q.query } : {}),
        ...(q.q !== undefined && q.q !== '' && q.query === undefined ? { query: q.q } : {}),
        ...(lines !== undefined ? { lines } : {}),
        ...(maxTokens !== undefined ? { maxTokens } : {}),
      };
      const before = await runBeforeHook(
        hooks,
        'sessions.beforeView',
        { sessionId: id, opts: { ...opts } },
        { status: 409, code: 'INVALID_STATE', reason: 'session view blocked by plugin hook' },
      );
      const viewOpts = before.opts as typeof opts;
      let view = await dirijen.sessions.view(id, viewOpts);
      if (maxChars !== undefined && view.markdown.length > maxChars) {
        view = { ...view, markdown: view.markdown.slice(0, maxChars), truncated: true };
      }
      const after = await runAfterHook(hooks, 'sessions.afterView', { sessionId: id, view });
      return c.json(after.view, 200);
    });

    app.post('/api/sessions/:id/recall/preview', async (c) => {
      const id = c.req.param('id');
      const body = await parseJsonBody(c, recallPreviewSchema, { optional: true });
      const query = (body?.text ?? body?.query ?? '').trim();
      const opts = {
        ...(query !== '' ? { query } : {}),
        ...(body?.scope !== undefined ? { scope: body.scope } : {}),
        ...(body?.maxSessions !== undefined ? { maxSessions: body.maxSessions } : {}),
        ...(body?.maxTokens !== undefined ? { maxTokens: body.maxTokens } : {}),
      };
      const before = await runBeforeHook(
        hooks,
        'recall.beforeInject',
        { sessionId: id, opts: { ...opts } },
        { status: 409, code: 'INVALID_STATE', reason: 'recall preview blocked by plugin hook' },
      );
      const previewOpts = before.opts as typeof opts;
      const preview = await dirijen.sessions.recallPreview(id, previewOpts);
      const after = await runAfterHook(hooks, 'recall.afterInject', {
        sessionId: id,
        preview,
        references: preview.candidates,
      });
      return c.json(after.preview ?? preview, 200);
    });

    app.post('/api/sessions/:id/pointer', async (c) => {
      const id = c.req.param('id');
      const body = await parseJsonBody(c, pointerResolveSchema);
      const rawSource = body.source;
      const source =
        rawSource === 'dirijen-log' || (typeof rawSource === 'string' && rawSource.startsWith('native:'))
          ? (rawSource as 'dirijen-log' | `native:${string}`)
          : undefined;
      const resolution = await dirijen.sessions.resolvePointer(
        {
          sessionId: id,
          view: 'full',
          startLine: body.startLine,
          endLine: Math.max(body.startLine, body.endLine),
          ...(body.projectionHeadSeq !== undefined ? { projectionHeadSeq: body.projectionHeadSeq } : {}),
          ...(source !== undefined ? { source } : {}),
        },
        {
          ...(body.maxTokens !== undefined ? { maxTokens: body.maxTokens } : {}),
          ...(body.contextLines !== undefined ? { contextLines: body.contextLines } : {}),
        },
      );
      return c.json(resolution, 200);
    });

    app.get('/api/recall/config', async (c) => {
      return c.json(clientState.getRecallConfig(), 200);
    });

    app.put('/api/recall/config', async (c) => {
      const body = await parseJsonBody(c, recallConfigSchema);
      const config = {
        ...(body.scope !== undefined ? { scope: body.scope } : {}),
        ...(body.maxSessions !== undefined ? { maxSessions: body.maxSessions } : {}),
        ...(body.maxTokens !== undefined ? { maxTokens: body.maxTokens } : {}),
        ...(body.minScore !== undefined ? { minScore: body.minScore } : {}),
        ...(body.timeoutMs !== undefined ? { timeoutMs: body.timeoutMs } : {}),
        ...(body.redact !== undefined ? { redact: body.redact } : {}),
        ...(body.include !== undefined
          ? {
              include: {
                ...(body.include.adapterIds !== undefined ? { adapterIds: body.include.adapterIds } : {}),
                ...(body.include.sessionIds !== undefined ? { sessionIds: body.include.sessionIds } : {}),
              },
            }
          : {}),
        ...(body.exclude !== undefined
          ? {
              exclude: {
                ...(body.exclude.sessionIds !== undefined ? { sessionIds: body.exclude.sessionIds } : {}),
              },
            }
          : {}),
      };
      const saved = await clientState.setRecallConfig(config);
      return c.json(saved, 200);
    });

    app.post('/api/recall/rebuild', async (c) => {
      const stats = await dirijen.sessions.rebuildRecallIndex();
      return c.json(stats, 200);
    });
  },
};
