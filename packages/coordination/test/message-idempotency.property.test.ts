import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { CoordError, type ParticipantId } from '../src/index.ts';
import { type MessagePayload, messagePayloadFingerprint } from '../src/messaging/idempotency.ts';
import { fcParams } from './setup-fc.ts';

const payloadFor = (meta: unknown): MessagePayload => ({
  rootId: 'p_root' as ParticipantId,
  from: 'agent:p_root' as MessagePayload['from'],
  to: 'agent:p_child' as MessagePayload['to'],
  kind: 'notice',
  body: 'stable payload',
  ...(meta !== undefined ? { meta: { value: meta } as Readonly<Record<string, unknown>> } : {}),
});

test('message idempotency fingerprints are stable across JSON persistence and object key order', async () => {
  const left = payloadFor({ a: 1, nested: { x: true, y: null } });
  const right = payloadFor({ nested: { y: null, x: true }, a: 1 });
  assert.equal(messagePayloadFingerprint(left), messagePayloadFingerprint(right));

  await fc.assert(
    fc.property(fc.jsonValue(), (meta) => {
      const input = payloadFor(meta);
      const fingerprint = messagePayloadFingerprint(input);
      assert.equal(fingerprint, messagePayloadFingerprint(input));
      const persisted = JSON.parse(JSON.stringify(input)) as MessagePayload;
      assert.equal(messagePayloadFingerprint(persisted), fingerprint);
    }),
    fcParams,
  );
});

test('message idempotency fingerprinting never leaks raw errors for unknown metadata', async () => {
  await fc.assert(
    fc.property(fc.anything(), (meta) => {
      let thrown: unknown = null;
      try {
        messagePayloadFingerprint(payloadFor(meta));
      } catch (error) {
        thrown = error;
      }
      if (thrown !== null) assert.ok(thrown instanceof CoordError);
    }),
    fcParams,
  );
});
