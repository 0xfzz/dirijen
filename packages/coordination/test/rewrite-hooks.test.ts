/**
 * Rewrite hooks (plan T-15): a hook may reword a brief, a wake or a settlement
 * summary, but it cannot change who a child is or what it may do.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sleep, until, withWorld } from './world.ts';

test('beforeDispatch rewrites the brief the child receives', async () => {
  await withWorld(
    { hooks: { beforeDispatch: async ({ brief }) => ({ brief: `${brief} (rewritten by plugin)` }) } },
    async (w) => {
      const { coord } = await w.origin();
      await w.spawn('ok', { rootId: coord.rootId, parentId: coord.id, brief: 'summarise the repo' });
      await until('child received the rewritten brief', () =>
        w.promptsFor('ok').some((p) => p.text.includes('summarise the repo (rewritten by plugin)')),
      );
    },
  );
});

test('beforeDispatch can stop a spawn', async () => {
  await withWorld(
    { hooks: { beforeDispatch: async () => ({ cancel: true, reason: 'policy' }) } },
    async (w) => {
      const { coord } = await w.origin();
      await assert.rejects(w.spawn('ok', { rootId: coord.rootId, parentId: coord.id }), /policy/);
    },
  );
});

test('beforeSettle rewrites the summary but never the outcome', async () => {
  await withWorld(
    { hooks: { beforeSettle: async ({ report }) => ({ summary: `[checked] ${report.summary}` }) } },
    async (w) => {
      const { coord } = await w.origin();
      const child = await w.spawn('ok', { rootId: coord.rootId, parentId: coord.id });
      await until('child settled', async () => (await w.get(child.id)).state === 'completed');
      const report = (await w.get(child.id)).report;
      assert.equal(report?.outcome, 'succeeded');
      assert.match(report?.summary ?? '', /^\[checked\] /);
    },
  );
});

test('beforeWake rewrites a wake, and cancel skips it while the mail stays in the inbox', async () => {
  let mode: 'rewrite' | 'cancel' = 'rewrite';
  await withWorld(
    {
      hooks: {
        beforeWake: async ({ text }) =>
          mode === 'cancel' ? { cancel: true } : { text: `${text}\nplugin-note` },
      },
    },
    async (w) => {
      const { coord } = await w.origin();
      const child = await w.spawn('ok', {
        rootId: coord.rootId,
        parentId: coord.id,
        autoSettle: 'explicit_only',
      });
      await until('child idle', async () => (await w.get(child.id)).state === 'waiting');
      w.prompts.length = 0;
      await w.service.mailbox.send({
        from: coord.address,
        to: child.address,
        kind: 'instruction',
        body: 'first',
      });
      await until('rewritten wake delivered', () => w.prompts.some((p) => p.text.includes('plugin-note')));

      mode = 'cancel';
      w.prompts.length = 0;
      const second = await w.service.mailbox.send({
        from: coord.address,
        to: child.address,
        kind: 'instruction',
        body: 'second',
      });
      await sleep(300);
      assert.equal(
        w.prompts.some((p) => p.text.includes('second')),
        false,
      );
      assert.ok((await w.service.mailbox.get(second.id)) !== null, 'the mail is still stored');
    },
  );
});
