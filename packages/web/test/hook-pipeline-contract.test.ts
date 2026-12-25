import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { HookPayloadFor } from '@dirijen/web-sdk/server';
import { boot, createTestSession, post } from './helpers.ts';

test('recall.beforeInject uses one optional-field payload contract and consistent vetoes on prompt and preview paths', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const promptCalls: Array<{ id: string; text: string; opts: Record<string, unknown> }> = [];
  b.server.dirijen.sessions.prompt = (async (id: string, text: string, opts?: Record<string, unknown>) => {
    promptCalls.push({ id, text, opts: opts ?? {} });
    return {
      id: 'turn_recall_hook',
      sessionId: id,
      prompt: text,
      startedAt: 0,
      completedAt: null,
      stopReason: null,
      text: '',
    };
  }) as typeof b.server.dirijen.sessions.prompt;

  const previewCalls: Array<{ id: string; opts: Record<string, unknown> | undefined }> = [];
  b.server.dirijen.sessions.recallPreview = (async (id: string, opts?: Record<string, unknown>) => {
    previewCalls.push({ id, opts });
    return { query: String(opts?.['query'] ?? ''), candidates: [], totalTokens: 0 };
  }) as typeof b.server.dirijen.sessions.recallPreview;

  const seen: Array<{ readonly text?: string; readonly opts?: unknown; readonly recall?: unknown }> = [];
  let mode: 'transform' | 'veto' = 'transform';
  b.server.plugins.hooks.use<HookPayloadFor<'recall.beforeInject'>>(
    'recall.beforeInject',
    async (payload, next) => {
      seen.push({
        ...(payload.text !== undefined ? { text: payload.text } : {}),
        ...(payload.opts !== undefined ? { opts: payload.opts } : {}),
        ...(payload.recall !== undefined ? { recall: payload.recall } : {}),
      });
      if (mode === 'veto') {
        return { ...payload, cancel: true, reason: 'recall denied by hook' };
      }
      if (payload.text !== undefined) {
        return next({
          ...payload,
          text: `${payload.text} [recall-hooked]`,
          recall: { scope: 'all', maxTokens: 321 },
        });
      }
      return next({
        ...payload,
        opts: { ...(payload.opts ?? {}), query: 'preview-rewritten', maxTokens: 77 },
      });
    },
  );

  const session = await createTestSession(b, { cwd: process.cwd() });
  const sessionId = session.body.id as string;

  const promptRes = await b.call(`/api/sessions/${sessionId}/prompt`, post({ text: 'hello recall' }));
  assert.equal(promptRes.status, 202, JSON.stringify(promptRes.body));
  assert.equal(promptCalls.length, 1);
  assert.equal(promptCalls[0]?.text, 'hello recall [recall-hooked]');
  assert.deepEqual(promptCalls[0]?.opts['recall'], { scope: 'all', maxTokens: 321 });
  assert.equal(seen[0]?.text, 'hello recall');
  assert.equal(seen[0]?.opts, undefined, 'prompt path has no preview opts key');

  const previewRes = await b.call(`/api/sessions/${sessionId}/recall/preview`, post({ text: 'draft query' }));
  assert.equal(previewRes.status, 200, JSON.stringify(previewRes.body));
  assert.equal(previewCalls.length, 1);
  assert.deepEqual(previewCalls[0]?.opts, { query: 'preview-rewritten', maxTokens: 77 });
  assert.equal(seen[1]?.text, undefined, 'preview path has no prompt text key');
  assert.deepEqual(seen[1]?.opts, { query: 'draft query' });

  mode = 'veto';
  const vetoPrompt = await b.call(`/api/sessions/${sessionId}/prompt`, post({ text: 'blocked prompt' }));
  assert.equal(vetoPrompt.status, 409);
  assert.equal(vetoPrompt.body.error.code, 'INVALID_STATE');
  assert.equal(vetoPrompt.body.error.message, 'recall denied by hook');
  assert.equal(promptCalls.length, 1, 'prompt is not dispatched after veto');

  const vetoPreview = await b.call(
    `/api/sessions/${sessionId}/recall/preview`,
    post({ text: 'blocked preview' }),
  );
  assert.equal(vetoPreview.status, 409);
  assert.equal(vetoPreview.body.error.code, 'INVALID_STATE');
  assert.equal(vetoPreview.body.error.message, 'recall denied by hook');
  assert.equal(previewCalls.length, 1, 'recall preview is not computed after veto');
});

test('messages.beforeRespond has one transform/veto contract for snapshot and export responses', async (t) => {
  const b = await boot();
  t.after(() => b.dispose());

  const session = await createTestSession(b, { cwd: process.cwd() });
  const sessionId = session.body.id as string;

  const observedExports: boolean[] = [];
  let mode: 'transform' | 'veto' = 'transform';
  b.server.plugins.hooks.use<HookPayloadFor<'messages.beforeRespond'>>(
    'messages.beforeRespond',
    async (payload, next) => {
      observedExports.push(payload.export === true);
      if (mode === 'veto') {
        return { ...payload, cancel: true, reason: 'messages response blocked' };
      }
      return next({
        ...payload,
        messages: [
          {
            id: `m_${payload.export === true ? 'export' : 'snapshot'}`,
            sessionId: payload.sessionId,
            seq: 1,
            at: 0,
            role: 'system',
            blocks: [{ type: 'text', text: 'hooked message' }],
          },
        ],
      });
    },
  );

  const live = await b.call<Array<{ id: string; blocks: Array<{ text?: string }> }>>(
    `/api/sessions/${sessionId}/messages`,
  );
  assert.equal(live.status, 200);
  assert.equal(live.body.length, 1);
  assert.equal(live.body[0]?.id, 'm_snapshot');
  assert.equal(live.body[0]?.blocks[0]?.text, 'hooked message');

  const exported = await b.fetch(`/api/sessions/${sessionId}/export`);
  assert.equal(exported.status, 200);
  const exportedMessages = (await exported.json()) as Array<{
    id: string;
    blocks: Array<{ text?: string }>;
  }>;
  assert.equal(exportedMessages.length, 1);
  assert.equal(exportedMessages[0]?.id, 'm_export');
  assert.equal(exportedMessages[0]?.blocks[0]?.text, 'hooked message');
  assert.deepEqual(observedExports, [false, true]);

  mode = 'veto';
  const liveVeto = await b.call(`/api/sessions/${sessionId}/messages`);
  assert.equal(liveVeto.status, 409);
  assert.equal(liveVeto.body.error.code, 'INVALID_STATE');
  assert.equal(liveVeto.body.error.message, 'messages response blocked');
  const exportVeto = await b.fetch(`/api/sessions/${sessionId}/export`);
  assert.equal(exportVeto.status, 409);
  const exportVetoBody = (await exportVeto.json()) as { error: { code: string; message: string } };
  assert.equal(exportVetoBody.error.code, 'INVALID_STATE');
  assert.equal(exportVetoBody.error.message, 'messages response blocked');
});
