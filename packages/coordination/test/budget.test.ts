import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  CoordError,
  type Participant,
  type ParticipantId,
  UNVERIFIED_USAGE_PROFILE,
  UsageProfileRegistry,
} from '../src/index.ts';
import { cleanupRecipeFailure } from '../src/recipes/cleanup.ts';
import { sleep, until, type World, type WorldOptions, withWorld } from './world.ts';

/** 100 tokens and a tenth of a dollar per turn. */
const USAGE = { inputTokens: 60, outputTokens: 40, costUsd: 0.1 };

const verifiedFake = (): UsageProfileRegistry =>
  new UsageProfileRegistry({ fake: { ...UNVERIFIED_USAGE_PROFILE, verified: true } });

const metered = (extra: WorldOptions = {}): WorldOptions => ({
  usage: USAGE,
  service: { usageProfiles: verifiedFake() },
  ...extra,
});

const overBudget = (error: unknown): boolean =>
  error instanceof CoordError && error.code === 'BUDGET_EXCEEDED';

const completed = (world: World, id: ParticipantId): Promise<Participant> =>
  until(`${id} completed`, async () => {
    const current = await world.get(id);
    return current.state === 'completed' ? current : null;
  });

const spent = (world: World, rootId: ParticipantId, tokens: number): Promise<boolean> =>
  until(`${tokens} tokens`, () => world.service.budgets.status(rootId).tokens.used === tokens);

const budgetEvents = async (world: World, rootId: ParticipantId, status: string) => {
  const { events } = await world.service.journal.read({ rootId, types: ['run.budget'], limit: 100 });
  return events.filter((event) => event.data['status'] === status);
};

/** A worker under `rootId` that does not wake the coordinator, so the spend is predictable. */
const quiet = (world: World, rootId: ParticipantId, extra: Parameters<World['spawn']>[1] = {}) =>
  world.spawn('ok', { rootId, wakeParentOnEvent: false, ...extra });

test('every depth rolls up to the root; at the limit spawns and prompts fail and finished work stays', async () => {
  await withWorld(metered(), async (world) => {
    const { coord } = await world.origin();
    const { rootId } = coord;
    world.service.budgets.setHostDefault({ tokens: 150, costUsd: 5 });

    const child = await quiet(world, rootId);
    await completed(world, child.id);
    await spent(world, rootId, 100);
    const grandchild = await quiet(world, rootId, { parentId: child.id });
    assert.equal(grandchild.depth, 2);
    await completed(world, grandchild.id);
    await spent(world, rootId, 200);

    const status = world.service.budgets.status(rootId);
    assert.deepEqual(
      { ...status.tokens },
      { used: 200, limit: 150, exhausted: true, enforcement: 'enforced', reasons: [] },
    );
    assert.equal(status.costUsd.used, 0.2);
    assert.equal(status.costUsd.exhausted, false);

    await assert.rejects(quiet(world, rootId), overBudget);
    await assert.rejects(quiet(world, rootId, { deferPrompt: true }), overBudget);
    await assert.rejects(world.service.participants.prompt(child.id, 'again'), overBudget);
    assert.equal((await world.get(child.id)).state, 'completed');
    assert.ok((await world.get(grandchild.id)).report);

    await until('announced', async () => (await budgetEvents(world, rootId, 'exhausted')).length > 0);
    await sleep(50);
    assert.equal((await budgetEvents(world, rootId, 'exhausted')).length, 1);
    const notices = world.service.store.listMessages({ rootId, kind: ['notice'] });
    assert.ok(notices.some((note) => note.body.startsWith('Run budget reached')));
  });
});

test('a running turn finishes, queued work stays queued, and raising the budget starts it', async () => {
  await withWorld(metered(), async (world) => {
    const { coord } = await world.origin();
    const { rootId } = coord;
    world.service.budgets.setHostDefault({ tokens: 100 });
    const caps = { maxConcurrent: 1 };
    const running = await world.spawn('hold', { rootId, caps, wakeParentOnEvent: false });
    const queued = await quiet(world, rootId, { caps, idempotencyKey: 'queued-once' });
    assert.equal(queued.state, 'queued');

    world.release();
    await completed(world, running.id);
    await spent(world, rootId, 100);
    await sleep(100);
    assert.equal((await world.get(queued.id)).state, 'queued');
    // A retry of an accepted spawn still returns it.
    const retried = await quiet(world, rootId, { caps, idempotencyKey: 'queued-once' });
    assert.equal(retried.id, queued.id);

    await world.service.budgets.setRunBudget(rootId, { tokens: 1_000 }, 'operator');
    await completed(world, queued.id);
    await spent(world, rootId, 200);
    const [updated] = await budgetEvents(world, rootId, 'updated');
    assert.equal(updated?.data['actor'], 'operator');
  });
});

test('a wake to the coordinator is held at the limit and delivered once the budget is raised', async () => {
  await withWorld(metered(), async (world) => {
    const { coord } = await world.origin();
    const { rootId } = coord;
    world.service.budgets.setHostDefault({ tokens: 100 });
    const child = await world.spawn('long', { rootId });
    await completed(world, child.id);
    await sleep(150);
    assert.equal(world.promptsFor('ok').length, 0);
    assert.ok(world.service.store.listDeliveries({ states: ['pending'] }).length > 0);

    await world.service.budgets.setRunBudget(rootId, { tokens: 10_000 });
    await until('coordinator woken', () => world.promptsFor('ok').length === 1);
  });
});

test('spend and the host default survive a restart, and replayed history is not counted twice', async () => {
  await withWorld(metered(), async (world) => {
    const { coord } = await world.origin();
    const { rootId } = coord;
    world.service.budgets.setHostDefault({ tokens: 100, costUsd: 1 });
    const child = await quiet(world, rootId);
    await completed(world, child.id);
    await spent(world, rootId, 100);

    await world.restart();
    await world.service.budgets.sync(rootId);
    assert.equal(world.service.budgets.status(rootId).tokens.used, 100);

    await world.reboot();
    await world.service.budgets.sync(rootId);
    const status = world.service.budgets.status(rootId);
    assert.equal(status.tokens.used, 100);
    assert.equal(status.costUsd.used, 0.1);
    assert.equal(status.tokens.limit, 100);
    assert.equal((await budgetEvents(world, rootId, 'exhausted')).length, 1);
    await assert.rejects(quiet(world, rootId), overBudget);

    // A run's own setting wins; `null` hands it back to the host default.
    await world.service.budgets.setRunBudget(rootId, { tokens: 'off' });
    assert.equal(world.service.budgets.status(rootId).tokens.limit, null);
    await world.service.budgets.setRunBudget(rootId, { tokens: null });
    assert.equal(world.service.budgets.status(rootId).tokens.limit, 100);
  });
});

test('adapters that report nothing are shown as unenforceable and are not refused', async () => {
  await withWorld({ service: { usageProfiles: verifiedFake() } }, async (world) => {
    const { coord } = await world.origin();
    const { rootId } = coord;
    world.service.budgets.setHostDefault({ tokens: 1 });
    const child = await quiet(world, rootId);
    await completed(world, child.id);
    await until(
      'unenforceable',
      () => world.service.budgets.status(rootId).tokens.enforcement === 'unenforceable',
    );
    assert.match(world.service.budgets.status(rootId).tokens.reasons.join(' '), /without a token report/);
    await until('announced', async () => (await budgetEvents(world, rootId, 'unenforced')).length === 1);
    await quiet(world, rootId);
  });
});

test('an adapter without a verified profile is reported as only partly enforced', async () => {
  await withWorld({ usage: USAGE }, async (world) => {
    const { coord } = await world.origin();
    const { rootId } = coord;
    world.service.budgets.setHostDefault({ tokens: 1_000 });
    const child = await quiet(world, rootId);
    await completed(world, child.id);
    await spent(world, rootId, 100);
    const { tokens } = world.service.budgets.status(rootId);
    assert.equal(tokens.enforcement, 'partial');
    assert.deepEqual(tokens.reasons, ["adapter 'fake' has no verified usage reporting"]);
  });
});

test('agents have no way to set a budget or to forge a budget event', async () => {
  await withWorld(metered(), async (world) => {
    const { session } = await world.origin();
    for (const method of ['budgets.set', 'budget.set', 'runs.budget', 'setRunBudget']) {
      assert.equal(world.service.methods.get(method), undefined);
    }
    await assert.rejects(
      world.call(session.id, 'events.append', { type: 'run.budget', data: { status: 'updated' } }),
      (error: unknown) => error instanceof CoordError && error.code === 'UNAUTHORISED',
    );
  });
});

test('operator settings are validated', async () => {
  await withWorld(metered(), async (world) => {
    const { coord } = await world.origin();
    for (const tokens of [0, -1, 1.5, Number.NaN]) {
      assert.throws(() => world.service.budgets.setHostDefault({ tokens }), CoordError);
    }
    await assert.rejects(
      world.service.budgets.setRunBudget(coord.rootId, { costUsd: Number.POSITIVE_INFINITY }),
      CoordError,
    );
    await assert.rejects(
      world.service.budgets.setRunBudget('par_missing' as ParticipantId, { tokens: 1 }),
      CoordError,
    );
  });
});

test('a budget stop does not make a recipe cancel its workers or close its run', async () => {
  await withWorld(metered(), async (world) => {
    const { coord } = await world.origin();
    const running = await world.spawn('hold', { rootId: coord.rootId, wakeParentOnEvent: false });
    const { participants, runs, mailbox, catalog, journal } = world.service;
    await cleanupRecipeFailure(
      { participants, runs, mailbox, catalog, journal, wait: journal },
      coord.rootId,
      [running],
      'recipe_aborted',
      new CoordError('BUDGET_EXCEEDED', 'spent'),
    );
    assert.equal((await world.get(running.id)).state, 'running');
    assert.equal((await world.service.runs.get(coord.rootId))?.state, 'active');
    world.release();
    await completed(world, running.id);
  });
});

test('a run an agent creates also bills the agent run, so it is not a fresh allowance', async () => {
  await withWorld(metered(), async (world) => {
    const { coord, session } = await world.origin();
    world.service.budgets.setHostDefault({ tokens: 100 });
    const second = (await world.call(session.id, 'runs.create', { cwd: world.dir })) as { id: ParticipantId };
    const child = await quiet(world, second.id);
    await completed(world, child.id);
    await spent(world, second.id, 100);
    assert.equal(world.service.budgets.status(coord.rootId).tokens.used, 100);

    await assert.rejects(world.call(session.id, 'runs.create', { cwd: world.dir }), overBudget);
    await assert.rejects(quiet(world, second.id), overBudget);
    const seen = (await world.call(session.id, 'runs.get', { id: second.id })) as {
      budget: { tokens: { exhausted: boolean } };
    };
    assert.equal(seen.budget.tokens.exhausted, true);
  });
});

test('an agent out of budget cannot spawn into another run that still has room', async () => {
  await withWorld(metered(), async (world) => {
    const { coord, session } = await world.origin();
    const other = await world.service.runs.create({ cwd: world.dir });
    world.service.budgets.setHostDefault({ tokens: 100 });
    await completed(world, (await quiet(world, coord.rootId)).id);
    await spent(world, coord.rootId, 100);
    assert.equal(world.service.budgets.status(other.id).tokens.used, 0);
    await assert.rejects(
      world.call(session.id, 'participants.spawn', {
        rootId: other.id,
        profileId: 'ok',
        role: 'worker',
        cwd: world.dir,
        brief: 'go',
      }),
      overBudget,
    );
  });
});

test('a root an agent opens implicitly by spawning is billed to its run too', async () => {
  await withWorld(metered(), async (world) => {
    const { coord, session } = await world.origin();
    const spawned = (await world.call(session.id, 'participants.spawn', {
      rootId: 'par_fresh_root',
      parentId: 'par_fresh_root',
      profileId: 'ok',
      role: 'worker',
      cwd: `${world.dir}/elsewhere`,
      brief: 'go',
      wakeParentOnEvent: false,
    })) as Participant;
    assert.equal(spawned.rootId, 'par_fresh_root');
    await completed(world, spawned.id);
    await spent(world, spawned.rootId, 100);
    await spent(world, coord.rootId, 100);
  });
});
