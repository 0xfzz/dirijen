import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Pane } from '@dirijen/web-sdk';
import { createPaneRegistry, type PaneRegistry } from '../src/server/state/pane-service.ts';

type PublishedEvent =
  | { type: 'pane.created' | 'pane.updated'; paneId: string }
  | { type: 'pane.deleted'; paneId: string };

function makeRegistry(initial: readonly Pane[]): {
  registry: PaneRegistry;
  setRejectPersist: (reject: boolean) => void;
  persists: () => number;
  events: () => PublishedEvent[];
} {
  let rejectPersist = true;
  let persistCalls = 0;
  const events: PublishedEvent[] = [];
  const registry = createPaneRegistry({
    persist: async () => {
      persistCalls += 1;
      if (rejectPersist) throw new Error('persist rejected');
    },
    publishEvent: (event) => {
      events.push({
        type: event.type,
        paneId: event.type === 'pane.deleted' ? event.paneId : event.pane.id,
      });
    },
  });
  registry.seedFromLoaded(initial);
  return {
    registry,
    setRejectPersist: (reject) => {
      rejectPersist = reject;
    },
    persists: () => persistCalls,
    events: () => events,
  };
}

const basePane = (id: string, name: string): Pane => ({
  id,
  name,
  sessionIds: [],
  createdAt: 1,
});

test('pane registry rolls back create and restores auto-id counter when persist rejects', async () => {
  const ctx = makeRegistry([]);
  await assert.rejects(() => ctx.registry.createPane({ name: 'A', sessionIds: [] }), /persist rejected/);
  assert.deepEqual(ctx.registry.listPanes(), []);
  assert.equal(ctx.persists(), 1);
  assert.deepEqual(ctx.events(), []);

  ctx.setRejectPersist(false);
  const created = await ctx.registry.createPane({ name: 'A', sessionIds: [] });
  assert.equal(created.id, 'pane_1', 'failed create must not consume an auto-generated id');
  assert.equal(ctx.registry.listPanes().length, 1);
  assert.equal(ctx.persists(), 2);
  assert.deepEqual(ctx.events(), [{ type: 'pane.created', paneId: 'pane_1' }]);
});

test('pane registry rolls back update when persist rejects and publishes no event', async () => {
  const ctx = makeRegistry([basePane('p1', 'A')]);
  await assert.rejects(
    () => ctx.registry.updatePane('p1', { name: 'B', sessionIds: ['s1'] }),
    /persist rejected/,
  );
  const afterFailure = ctx.registry.listPanes();
  assert.equal(afterFailure.length, 1);
  assert.equal(afterFailure[0]?.name, 'A');
  assert.deepEqual(afterFailure[0]?.sessionIds, []);
  assert.equal(ctx.persists(), 1);
  assert.deepEqual(ctx.events(), []);

  ctx.setRejectPersist(false);
  const updated = await ctx.registry.updatePane('p1', { name: 'B' });
  assert.equal(updated.name, 'B');
  assert.equal(ctx.persists(), 2);
  assert.deepEqual(ctx.events(), [{ type: 'pane.updated', paneId: 'p1' }]);
});

test('pane registry restores a deleted pane when persist rejects and publishes no event', async () => {
  const ctx = makeRegistry([basePane('p1', 'A'), basePane('p2', 'B')]);
  await assert.rejects(() => ctx.registry.deletePane('p1'), /persist rejected/);
  assert.deepEqual(
    ctx.registry.listPanes().map((pane) => pane.id),
    ['p1', 'p2'],
    'failed delete restores the pane in place',
  );
  assert.equal(ctx.persists(), 1);
  assert.deepEqual(ctx.events(), []);

  ctx.setRejectPersist(false);
  await ctx.registry.deletePane('p1');
  assert.deepEqual(
    ctx.registry.listPanes().map((pane) => pane.id),
    ['p2'],
  );
  assert.equal(ctx.persists(), 2);
  assert.deepEqual(ctx.events(), [{ type: 'pane.deleted', paneId: 'p1' }]);
});
