/**
 * The login limit must hold while passwords are still being checked: requests
 * sent all at once must not each get a guess.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type TestContext, test } from 'node:test';
import { createAuthService } from '../src/server/auth.ts';

const PASSWORD = 'synthetic passphrase';

/** A hasher whose checks stay pending until `open()`, and which counts them. */
function gatedHasher() {
  const gate = Promise.withResolvers<void>();
  let checks = 0;
  let broken = false;
  return {
    open: () => gate.resolve(),
    checks: () => checks,
    breakChecks: (value: boolean) => {
      broken = value;
    },
    hasher: {
      saltBytes: 16,
      async hash(password: string) {
        return Buffer.from(password);
      },
      async verify(candidate: string, _salt: Uint8Array, digest: Uint8Array) {
        checks += 1;
        await gate.promise;
        if (broken) throw new Error('hasher unavailable');
        return Buffer.from(candidate).equals(Buffer.from(digest));
      },
    },
  };
}

async function service(t: TestContext, limits: { perIp: number; global: number }) {
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-login-limit-'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));
  const gate = gatedHasher();
  const auth = await createAuthService({
    password: PASSWORD,
    stateDir,
    passwordHasher: gate.hasher,
    maxFailedAttemptsPerIp: limits.perIp,
    maxFailedAttemptsGlobal: limits.global,
  });
  t.after(() => auth.close());
  const attempt = (password: string, clientIp = '192.0.2.1'): Promise<number> =>
    auth.login({ password, delivery: 'json', clientIp }).then(
      () => 200,
      (error: { status?: number }) => error.status ?? 500,
    );
  return { gate, attempt };
}

const count = (statuses: readonly number[], status: number): number =>
  statuses.filter((value) => value === status).length;

test('a burst of wrong passwords gets only as many guesses as the per-IP limit', async (t) => {
  const { gate, attempt } = await service(t, { perIp: 3, global: 100 });
  const burst = Array.from({ length: 20 }, () => attempt('wrong'));
  gate.open();
  const statuses = await Promise.all(burst);
  assert.equal(gate.checks(), 3);
  assert.equal(count(statuses, 401), 3);
  assert.equal(count(statuses, 429), 17);
});

test('a burst from many addresses is held to the global limit', async (t) => {
  const { gate, attempt } = await service(t, { perIp: 3, global: 5 });
  const burst = Array.from({ length: 20 }, (_, i) => attempt('wrong', `192.0.2.${i}`));
  gate.open();
  await Promise.all(burst);
  assert.equal(gate.checks(), 5);
});

test('a correct password sent behind a burst that used up the limit is refused', async (t) => {
  const { gate, attempt } = await service(t, { perIp: 2, global: 100 });
  const burst = [attempt('wrong'), attempt('wrong'), attempt(PASSWORD)];
  gate.open();
  assert.deepEqual(await Promise.all(burst), [401, 401, 429]);
});

test('correct passwords within the limit all succeed, and free their places', async (t) => {
  const { gate, attempt } = await service(t, { perIp: 3, global: 3 });
  const burst = [attempt(PASSWORD), attempt(PASSWORD), attempt(PASSWORD)];
  gate.open();
  assert.deepEqual(await Promise.all(burst), [200, 200, 200]);
  assert.equal(await attempt(PASSWORD), 200);
});

test('a check that errors gives its place back without counting as a failure', async (t) => {
  const { gate, attempt } = await service(t, { perIp: 2, global: 2 });
  gate.open();
  gate.breakChecks(true);
  assert.deepEqual(await Promise.all([attempt('wrong'), attempt('wrong')]), [500, 500]);
  gate.breakChecks(false);
  assert.equal(await attempt(PASSWORD), 200);
});
