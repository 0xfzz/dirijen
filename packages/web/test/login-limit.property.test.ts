import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { type LoginAttempt, LoginRateLimiter } from '../src/server/auth/rate-limiter.ts';

type Held = Extract<LoginAttempt, { allowed: true }>;

const IPS = ['a', 'b', 'c'] as const;

const step = fc.oneof(
  fc.record({ kind: fc.constant('begin' as const), ip: fc.constantFrom(...IPS) }),
  fc.record({ kind: fc.constantFrom('fail', 'succeed', 'release'), pick: fc.nat() }),
);

// At a single instant nothing expires, so admission has an exact reference:
// failures plus unsettled attempts, per IP and overall, stay under the limits.
test('attempts are admitted exactly while failures plus pending ones leave room', async () => {
  await fc.assert(
    fc.property(
      fc.integer({ min: 1, max: 4 }),
      fc.integer({ min: 1, max: 6 }),
      fc.array(step, { maxLength: 60 }),
      (maxPerIp, maxGlobal, steps) => {
        const limiter = new LoginRateLimiter({ maxPerIp, maxGlobal, windowMs: 1000, lockoutMs: 5000 });
        const pending: { ip: string; attempt: Held }[] = [];
        const failures = new Map<string, number>();
        let globalFailures = 0;

        for (const action of steps) {
          if (action.kind === 'begin') {
            const heldByIp = pending.filter((item) => item.ip === action.ip).length;
            const expected =
              (failures.get(action.ip) ?? 0) + heldByIp < maxPerIp &&
              globalFailures + pending.length < maxGlobal;
            const attempt = limiter.beginAttempt(action.ip, 0);
            assert.equal(attempt.allowed, expected);
            if (attempt.allowed) pending.push({ ip: action.ip, attempt });
            continue;
          }
          if (pending.length === 0) continue;
          const [item] = pending.splice(action.pick % pending.length, 1) as [(typeof pending)[number]];
          if (action.kind === 'fail') {
            item.attempt.fail(0);
            failures.set(item.ip, (failures.get(item.ip) ?? 0) + 1);
            globalFailures += 1;
          } else if (action.kind === 'succeed') {
            item.attempt.succeed();
            failures.delete(item.ip);
          } else {
            item.attempt.release();
          }
          // A settled attempt cannot settle again.
          item.attempt.fail(0);
        }
      },
    ),
  );
});
