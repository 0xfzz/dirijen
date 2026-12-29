import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import {
  type Address,
  CoordError,
  createCoordService,
  MAX_MESSAGE_BYTES,
  type MessageId,
  type MessageKind,
  type ParticipantId,
} from '../src/index.ts';
import { fcParams } from './setup-fc.ts';

test('mailbox.property: arbitrary send/reply/ack/expire sequences never double-answer and preserve CAS invariants', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(
        fc.oneof(
          fc.record({
            op: fc.constant('send' as const),
            kind: fc.constantFrom<MessageKind>('instruction', 'question', 'escalation', 'progress', 'notice'),
            body: fc
              .string({ minLength: 1, maxLength: 80 })
              .filter((s) => s.trim() !== '' && !s.includes('\0')),
          }),
          fc.record({
            op: fc.constant('reply' as const),
            idx: fc.nat({ max: 20 }),
            answer: fc.string({ minLength: 1, maxLength: 40 }).filter((s) => s.trim() !== ''),
          }),
          fc.record({
            op: fc.constant('expire' as const),
            idx: fc.nat({ max: 20 }),
          }),
          fc.record({
            op: fc.constant('inbox_ack' as const),
          }),
        ),
        { minLength: 1, maxLength: 30 },
      ),
      async (ops) => {
        const service = createCoordService({ path: ':memory:' });
        const rootId = 'p_root' as ParticipantId;
        const from = 'agent:p_a' as Address;
        const to = 'agent:p_b' as Address;
        // Mail may only be addressed to a participant that exists.
        for (const id of ['p_a', 'p_b'] as ParticipantId[]) {
          service.store.putParticipant({
            id,
            address: `agent:${id}` as Address,
            rootId,
            parentId: rootId,
            depth: 1,
            role: 'worker',
            sessionId: null,
            adapterId: null,
            model: null,
            cwd: '/workspace',
            state: 'waiting',
            turnCount: 0,
            createdAt: 1,
            updatedAt: 1,
          });
        }
        const sentIds: MessageId[] = [];
        const model = new Map<MessageId, { kind: MessageKind; status: string }>();

        try {
          for (const op of ops) {
            if (op.op === 'send') {
              const msg = await service.mailbox.send({
                from,
                to,
                rootId,
                kind: op.kind,
                body: op.body,
              });
              sentIds.push(msg.id);
              model.set(msg.id, { kind: op.kind, status: 'pending' });
            } else if (op.op === 'reply') {
              if (sentIds.length === 0) continue;
              const id = sentIds[op.idx % sentIds.length];
              if (!id) continue;
              const state = model.get(id);
              if (!state) continue;
              const answerable = state.kind === 'question' || state.kind === 'escalation';
              const open = state.status === 'pending' || state.status === 'delivered';
              if (answerable && open) {
                const ans = await service.mailbox.reply(id, { answer: op.answer });
                assert.equal(ans.kind, 'answer');
                assert.equal(ans.replyToId, id);
                state.status = 'answered';
              } else {
                await assert.rejects(
                  () => service.mailbox.reply(id, { answer: op.answer }),
                  (err: unknown) => err instanceof CoordError && err.code === 'INVALID_STATE',
                );
              }
            } else if (op.op === 'expire') {
              if (sentIds.length === 0) continue;
              const id = sentIds[op.idx % sentIds.length];
              if (!id) continue;
              const state = model.get(id);
              if (!state) continue;
              const answerable = state.kind === 'question' || state.kind === 'escalation';
              if (!answerable) {
                await assert.rejects(
                  () => service.mailbox.expire(id),
                  (err: unknown) => err instanceof CoordError && err.code === 'INVALID_STATE',
                );
              } else {
                await service.mailbox.expire(id);
                if (state.status === 'pending' || state.status === 'delivered') {
                  state.status = 'expired';
                }
              }
            } else if (op.op === 'inbox_ack') {
              await service.mailbox.inbox({ to, rootId, markDelivered: true });
              for (const [, st] of model) {
                if (st.status === 'pending' && st.kind !== 'question' && st.kind !== 'escalation') {
                  st.status = 'delivered';
                }
              }
            }
          }

          for (const id of sentIds) {
            const persisted = await service.mailbox.get(id);
            assert.equal(persisted?.status, model.get(id)?.status);
          }
        } finally {
          await service.close();
        }
      },
    ),
    fcParams,
  );
});

test('mailbox.property: rejects NUL bytes and bodies exceeding MAX_MESSAGE_BYTES', async () => {
  const service = createCoordService({ path: ':memory:' });
  try {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 50 }),
        fc.string({ minLength: 1, maxLength: 50 }),
        async (prefix, suffix) => {
          await assert.rejects(
            () =>
              service.mailbox.send({
                from: 'agent:p_a' as Address,
                to: 'agent:p_b' as Address,
                kind: 'notice',
                body: `${prefix}\0${suffix}`,
              }),
            (err: unknown) => err instanceof CoordError && err.code === 'INVALID_STATE',
          );
        },
      ),
      { ...fcParams, numRuns: 30 },
    );

    await assert.rejects(
      () =>
        service.mailbox.send({
          from: 'agent:p_a' as Address,
          to: 'agent:p_b' as Address,
          kind: 'notice',
          body: 'x'.repeat(MAX_MESSAGE_BYTES + 1),
        }),
      (err: unknown) => err instanceof CoordError && err.code === 'CAP_EXCEEDED',
    );
  } finally {
    await service.close();
  }
});
