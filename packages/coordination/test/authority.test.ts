import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createAuthority, hashToken } from '../src/authority.ts';
import { newParticipantId } from '../src/ids.ts';
import { openCoordStore } from '../src/store.ts';
import { CoordError } from '../src/types.ts';

async function withStore<T>(
  fn: (ctx: { dir: string; store: ReturnType<typeof openCoordStore> }) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-coord-auth-'));
  const store = openCoordStore({ path: join(dir, 'dirijen.db') });
  try {
    return await fn({ dir, store });
  } finally {
    store.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test('authority: issues scoped tokens, verifies them, and rejects spoofed/revoked/expired tokens', async () => {
  await withStore(async ({ store }) => {
    let clock = 1_000;
    const authority = createAuthority({ store, now: () => clock });
    const subject = newParticipantId();
    const issued = await authority.issue({
      subjectId: subject,
      kind: 'participant',
      scopes: ['message', 'inbox'],
    });
    assert.match(issued.token, /^drj_agent_/);
    assert.notEqual(issued.token, hashToken(issued.token));
    const claims = await authority.verify(issued.token);
    assert.ok(claims !== null);
    assert.equal(claims.subjectId, subject);
    assert.equal(claims.kind, 'participant');
    assert.deepEqual(claims.scopes, ['message', 'inbox']);

    assert.equal(await authority.verify('drj_agent_not-a-real-token'), null);
    assert.equal(await authority.verify('not-a-token'), null);

    await authority.revoke(subject);
    assert.equal(await authority.verify(issued.token), null);

    const expiringSubject = newParticipantId();
    const expiring = await authority.issue({
      subjectId: expiringSubject,
      kind: 'coordinator',
      expiresAt: 1_500,
    });
    assert.match(expiring.token, /^drj_coord_/);
    assert.ok((await authority.verify(expiring.token)) !== null);
    clock = 2_000;
    assert.equal(await authority.verify(expiring.token), null);
  });
});

test('authority: authorize enforces scopes and depth ceilings', async () => {
  await withStore(async ({ store }) => {
    const authority = createAuthority({ store });
    const subject = newParticipantId();
    const issued = await authority.issue({
      subjectId: subject,
      kind: 'participant',
      depth: 1,
      scopes: ['message'],
      caps: { maxDepth: 1 },
    });
    authority.authorize(issued.claims, { scope: 'message' });
    assert.throws(
      () => authority.authorize(issued.claims, { scope: 'inbox' }),
      (error: unknown) => error instanceof CoordError && error.code === 'UNAUTHORISED',
    );
    const spawnSubject = newParticipantId();
    const spawner = await authority.issue({
      subjectId: spawnSubject,
      kind: 'coordinator',
      depth: 1,
      scopes: ['spawn'],
      caps: { maxDepth: 1 },
    });
    assert.throws(
      () => authority.authorize(spawner.claims, { scope: 'spawn' }),
      (error: unknown) => error instanceof CoordError && error.code === 'MAX_DEPTH_EXCEEDED',
    );
  });
});

test('authority: rejects caps above ceilings', async () => {
  await withStore(async ({ store }) => {
    const authority = createAuthority({ store });
    await assert.rejects(
      () =>
        authority.issue({
          subjectId: newParticipantId(),
          kind: 'coordinator',
          caps: { maxDepth: 99 },
        }),
      (error: unknown) => error instanceof CoordError && error.code === 'CAP_EXCEEDED',
    );
  });
});
