import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isRecord } from '@dirijen/protocol';
import * as fc from 'fast-check';
import { compileRules } from '../src/adapters/common/rules.ts';

const forbiddenMarker = '__dirijen_audit_forbidden_marker';

function inputOptions() {
  return {
    format: 'ndjson' as const,
    structured: false,
    attention: { canAsk: false, interactive: false, onNoAnswer: 'deny' as const },
  };
}

test('mapped fields reject inherited-object paths without losing valid nested metadata', async (t) => {
  t.after(() => {
    Reflect.deleteProperty(Object.prototype, forbiddenMarker);
  });
  const mapper = compileRules(
    [
      {
        event: 'session.started',
        set: {
          [`__proto__.${forbiddenMarker}`]: () => true,
          [`prototype.${forbiddenMarker}`]: () => true,
          [`constructor.prototype.${forbiddenMarker}`]: () => true,
          '__proto__.safe.metadata': () => true,
          'usage.inputTokens': () => 23,
          'usage.outputTokens': () => 7,
        },
      },
    ],
    inputOptions(),
  );
  const events = await mapper('{"type":"session.started", "sessionId":"synthetic"}');
  assert.equal(Reflect.get(Object.prototype, forbiddenMarker), undefined);
  const session = events.find((event) => event.type === 'session.started');
  const rawSession: unknown = { ...session };
  if (!isRecord(rawSession) || !isRecord(rawSession['usage'])) assert.fail('expected nested session usage');
  assert.equal(rawSession['usage']['inputTokens'], 23);
  assert.equal(rawSession['usage']['outputTokens'], 7);
});

test('mapped fields with forbidden segments never mutate object prototypes', async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.constantFrom('safe', '__proto__', 'prototype', 'constructor'), {
        minLength: 1,
        maxLength: 3,
      }),
      async (segments) => {
        const field = [...segments.slice(0, -1), forbiddenMarker].join('.');
        const mapper = compileRules(
          [
            {
              event: 'session.started',
              set: { [field]: () => true },
            },
          ],
          inputOptions(),
        );
        try {
          await mapper('{"type":"session.started"}');
          assert.equal(Object.hasOwn(Object.prototype, forbiddenMarker), false);
        } finally {
          Reflect.deleteProperty(Object.prototype, forbiddenMarker);
        }
      },
    ),
    { numRuns: 64 },
  );
});
