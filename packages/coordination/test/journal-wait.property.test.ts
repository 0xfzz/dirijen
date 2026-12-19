import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { createCoordService, type ParticipantId } from '../src/index.ts';
import { fcParams } from './setup-fc.ts';

test('journal-wait.property: monotonic seq, root isolation, replay cursor, and AbortSignal release', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.record({
          rootIdx: fc.integer({ min: 0, max: 2 }),
          type: fc.constantFrom('participant.spawned', 'message.sent', 'recipe.demo.step'),
          payload: fc.string({ maxLength: 30 }),
        }),
        { minLength: 2, maxLength: 25 },
      ),
      fc.integer({ min: 0, max: 2 }),
      fc.integer({ min: 0, max: 25 }),
      async (items, queryRootIdx, cursorOffset) => {
        const service = createCoordService({ path: ':memory:', retainEvents: 15 });
        const roots = ['p_r0', 'p_r1', 'p_r2'] as ParticipantId[];
        try {
          const appended: Array<{ seq: number; rootId: ParticipantId; type: string }> = [];
          for (const item of items) {
            const rootId = roots[item.rootIdx] ?? ('p_r0' as ParticipantId);
            const ev = await service.journal.append({
              type: item.type,
              rootId,
              data: { payload: item.payload },
            });
            appended.push({ seq: ev.seq, rootId, type: ev.type });
          }

          // Strict monotonic sequence
          for (let i = 1; i < appended.length; i += 1) {
            assert.ok((appended[i]?.seq ?? 0) > (appended[i - 1]?.seq ?? 0));
          }

          const targetRoot = roots[queryRootIdx] ?? ('p_r0' as ParticipantId);
          const afterSeq = Math.min(cursorOffset, appended.length);
          const readRes = await service.journal.read({ afterSeq, rootId: targetRoot });
          assert.ok(readRes.events.every((e) => e.rootId === targetRoot && e.seq > afterSeq));

          // AbortSignal immediately settles wait with settled=false
          const ac = new AbortController();
          const waitPromise = service.journal.wait({
            afterSeq: readRes.headSeq,
            rootId: targetRoot,
            timeoutMs: 5_000,
            signal: ac.signal,
          });
          ac.abort();
          const waitRes = await waitPromise;
          assert.equal(waitRes.settled, false);
          assert.equal(waitRes.events.length, 0);
        } finally {
          await service.close();
        }
      },
    ),
    fcParams,
  );
});
