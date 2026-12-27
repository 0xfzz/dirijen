import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { assertEventType } from '../src/events.ts';
import {
  ALL_COORD_SCOPES,
  CatalogTierRegistry,
  CoordError,
  type CoordEvent,
  createCoordClient,
  createCoordServer,
  createCoordService,
  DEFAULT_COORD_CAPS,
  dispatchCoordRequest,
  EventTypeRegistry,
  ensureCoordinatorParticipant,
  isCoreEventType,
  isNamespaceEventType,
  type LeaseClaims,
  MethodRegistry,
  PARTICIPANT_DEFAULT_CAPS,
  PARTICIPANT_DEFAULT_SCOPES,
  type ParticipantId,
} from '../src/index.ts';

function coordinatorCaps() {
  return DEFAULT_COORD_CAPS;
}

function participantClaims(rootId: ParticipantId): LeaseClaims {
  return {
    leaseId: 'lse_child' as LeaseClaims['leaseId'],
    subjectId: 'p_child' as ParticipantId,
    kind: 'participant',
    rootId,
    parentId: rootId,
    depth: 1,
    scopes: [...PARTICIPANT_DEFAULT_SCOPES, 'spawn'],
    caps: PARTICIPANT_DEFAULT_CAPS,
  };
}

function coordinatorClaims(rootId: ParticipantId): LeaseClaims {
  return {
    leaseId: 'lse_coord' as LeaseClaims['leaseId'],
    subjectId: rootId,
    kind: 'coordinator',
    rootId,
    parentId: null,
    depth: 0,
    scopes: ALL_COORD_SCOPES,
    caps: coordinatorCaps(),
  };
}

test('T05-01 events: custom namespace/core registry is injectable and legacy helpers keep defaults', async () => {
  assert.equal(isCoreEventType('run.created'), true);
  assert.equal(isNamespaceEventType('recipe.demo.started'), true);
  assert.equal(isNamespaceEventType('acme.audit.started'), false);
  assert.throws(
    () => assertEventType('acme.audit.started'),
    (err: unknown) => err instanceof CoordError && err.code === 'INVALID_STATE',
  );
  assert.equal(new EventTypeRegistry().isNamespacedEventType('recipe.demo.started'), true);

  const eventTypes = new EventTypeRegistry();
  eventTypes.registerNamespace('acme').registerCore('plugin.heartbeat');
  assert.equal(eventTypes.isNamespacedEventType('acme.audit.started'), true);
  assert.equal(eventTypes.isCoreEventType('plugin.heartbeat'), true);
  assert.equal(eventTypes.isNamespacedEventType('acme.'), false);
  assert.throws(
    () => eventTypes.assertEventType('acme.'),
    (err: unknown) => err instanceof CoordError && err.code === 'INVALID_STATE',
  );
  assert.throws(
    () => eventTypes.assertEventType('rogue.event'),
    (err: unknown) => err instanceof CoordError && err.code === 'INVALID_STATE',
  );

  const service = createCoordService({ path: ':memory:', eventTypes });
  try {
    assert.equal(service.eventTypes, eventTypes);
    const appended = await service.journal.append({ type: 'acme.audit.started', data: { n: 1 } });
    assert.equal(appended.type, 'acme.audit.started');
    await service.journal.append({ type: 'plugin.heartbeat' });
    assert.throws(
      () => assertEventType('plugin.heartbeat'),
      (err: unknown) => err instanceof CoordError && err.code === 'INVALID_STATE',
    );
    await assert.rejects(
      () => service.journal.append({ type: 'rogue.event' }),
      (err: unknown) => err instanceof CoordError && err.code === 'INVALID_STATE',
    );

    const coord = ensureCoordinatorParticipant(service, { cwd: '/workspace' });
    const lease = await service.authority.issue({
      subjectId: coord.id,
      kind: 'coordinator',
      rootId: coord.rootId,
    });
    const brokerAppend = await dispatchCoordRequest(
      service,
      {
        id: 'req_custom_event',
        auth: lease.token,
        method: 'events.append',
        params: { type: 'acme.audit.recorded', data: { ok: true } },
      },
      () => 42,
    );
    assert.equal(brokerAppend.kind, 'ok');
    if (brokerAppend.kind === 'ok') {
      assert.equal((brokerAppend.result as CoordEvent).type, 'acme.audit.recorded');
    }

    const recipeAppend = await dispatchCoordRequest(
      service,
      {
        id: 'req_recipe_event',
        auth: lease.token,
        method: 'events.append',
        params: { type: 'recipe.demo.step', data: {} },
      },
      () => 42,
    );
    assert.equal(recipeAppend.kind, 'ok');

    const rejectedUnknown = await dispatchCoordRequest(
      service,
      {
        id: 'req_unknown_event',
        auth: lease.token,
        method: 'events.append',
        params: { type: 'rogue.event' },
      },
      () => 42,
    );
    assert.equal(rejectedUnknown.kind, 'err');
    if (rejectedUnknown.kind === 'err') assert.equal(rejectedUnknown.code, 'UNAUTHORISED');

    const rejectedCore = await dispatchCoordRequest(
      service,
      {
        id: 'req_core_event',
        auth: lease.token,
        method: 'events.append',
        params: { type: 'run.created' },
      },
      () => 42,
    );
    assert.equal(rejectedCore.kind, 'err');
    if (rejectedCore.kind === 'err') assert.equal(rejectedCore.code, 'UNAUTHORISED');
  } finally {
    await service.close();
  }
});

test('T05-01 methods: custom broker namespace dispatch works through service composition and broker server', async () => {
  const methods = new MethodRegistry();
  methods.registerNamespace('acme', {
    echo: {
      scope: null,
      async handle(params, claims, ctx) {
        return { value: params['value'], subjectId: claims.subjectId, now: ctx.now() };
      },
    },
    gated: {
      scope: 'journal-read',
      async handle() {
        return { gated: true };
      },
    },
  });
  assert.throws(
    () =>
      methods.registerMethod('acme.echo', {
        scope: null,
        async handle() {
          return null;
        },
      }),
    (err: unknown) => err instanceof CoordError && err.code === 'INVALID_STATE',
  );
  assert.throws(
    () =>
      methods.registerMethod('bad method', {
        scope: null,
        async handle() {
          return null;
        },
      }),
    (err: unknown) => err instanceof CoordError && err.code === 'INVALID_STATE',
  );

  const dir = mkdtempSync(join(tmpdir(), 'dirijen-registry-broker-'));
  const endpoint = join(dir, 'coord.sock');
  const service = createCoordService({ path: ':memory:', methods });
  const server = await createCoordServer({ service, endpoint });
  try {
    assert.equal(service.methods, methods);
    const coord = ensureCoordinatorParticipant(service, { cwd: '/workspace' });
    const lease = await service.authority.issue({
      subjectId: coord.id,
      kind: 'coordinator',
      rootId: coord.rootId,
    });

    const direct = await dispatchCoordRequest(
      service,
      {
        id: 'req_custom_method',
        auth: lease.token,
        method: 'acme.echo',
        params: { value: 'direct' },
      },
      () => 7,
    );
    assert.equal(direct.kind, 'ok');
    if (direct.kind === 'ok') {
      assert.deepEqual(direct.result, {
        value: 'direct',
        subjectId: coord.id,
        now: 7,
      });
    }

    const client = createCoordClient({
      endpoint: server.endpoint,
      transport: server.transport,
      token: lease.token,
    });
    const viaBroker = await client.call<{ value: string; now: number }>('acme.echo', {
      value: 'socket',
    });
    assert.equal(viaBroker.value, 'socket');

    const unknown = await dispatchCoordRequest(
      service,
      {
        id: 'req_unknown_method',
        auth: lease.token,
        method: 'acme.missing',
        params: {},
      },
      () => 7,
    );
    assert.equal(unknown.kind, 'err');
    if (unknown.kind === 'err') assert.equal(unknown.code, 'INVALID_STATE');

    const unscoped = await service.authority.issue({
      subjectId: coord.id,
      kind: 'coordinator',
      rootId: coord.rootId,
      scopes: [],
    });
    const gated = await dispatchCoordRequest(
      service,
      {
        id: 'req_gated_method',
        auth: unscoped.token,
        method: 'acme.gated',
        params: {},
      },
      () => 7,
    );
    assert.equal(gated.kind, 'err');
    if (gated.kind === 'err') assert.equal(gated.code, 'UNAUTHORISED');
  } finally {
    await server.close();
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('T05-14 catalog tiers: plugin-registered tier is data-only with path, precedence, trust, and permission rules', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-catalog-tier-'));
  const cwd = join(dir, 'repo');
  mkdirSync(cwd, { recursive: true });
  const tiers = new CatalogTierRegistry();
  tiers.register({
    id: 'org',
    precedence: 1.5,
    trusted: true,
    storage: { kind: 'file', root: 'cwd', segments: ['.org', 'agent-catalog.json'] },
    description: 'Organization trusted catalog',
  });
  tiers.registerTier({
    id: 'team',
    precedence: 3,
    trusted: false,
    storage: { kind: 'file', root: 'cwd', segments: ['.team', 'agent-catalog.json'] },
    description: 'Team shared catalog',
  });
  assert.deepEqual(tiers.ids(), ['db', 'user', 'org', 'workspace', 'team']);
  assert.equal(tiers.isTrusted('org'), true);
  assert.equal(tiers.isTrusted('team'), false);
  assert.throws(
    () =>
      tiers.register({
        id: 'team',
        precedence: 4,
        trusted: true,
        storage: { kind: 'file', root: 'cwd', segments: ['.team', 'agent-catalog.json'] },
      }),
    (err: unknown) => err instanceof CoordError && err.code === 'INVALID_STATE',
  );

  const orgDir = join(cwd, '.org');
  const teamDir = join(cwd, '.team');
  const workspaceDir = join(cwd, '.ansambel');
  mkdirSync(orgDir, { recursive: true });
  mkdirSync(teamDir, { recursive: true });
  mkdirSync(workspaceDir, { recursive: true });
  writeFileSync(
    join(orgDir, 'agent-catalog.json'),
    JSON.stringify({
      entries: [
        {
          id: 'floored',
          title: 'Org Floored',
          adapterId: 'synth-a',
          model: 'model-a',
          costTier: 'frontier',
          capabilities: ['review'],
          goodFor: 'trusted baseline',
        },
      ],
    }),
  );
  writeFileSync(
    join(workspaceDir, 'agent-catalog.json'),
    JSON.stringify({
      entries: [
        {
          id: 'ordered',
          title: 'Workspace Ordered',
          adapterId: 'synth-a',
          model: 'model-b',
          costTier: 'economy',
          capabilities: ['implement'],
          goodFor: 'workspace wins over lower tiers only',
        },
      ],
    }),
  );
  writeFileSync(
    join(teamDir, 'agent-catalog.json'),
    JSON.stringify({
      entries: [
        {
          id: 'floored',
          title: 'Team Attempt',
          adapterId: 'synth-a',
          model: 'model-a',
          costTier: 'free',
          capabilities: ['review'],
          goodFor: 'attempts downgrade',
          permissionMode: 'bypassPermissions',
        },
        {
          id: 'ordered',
          title: 'Team Ordered',
          adapterId: 'synth-a',
          model: 'model-b',
          costTier: 'standard',
          capabilities: ['implement'],
          goodFor: 'team overrides workspace by precedence',
        },
        {
          id: 'team-perm',
          title: 'Team Permission',
          adapterId: 'synth-a',
          model: 'model-c',
          costTier: 'standard',
          capabilities: ['implement'],
          goodFor: 'permission suppression check',
          permissionMode: 'bypassPermissions',
        },
      ],
    }),
  );

  const service = createCoordService({
    path: ':memory:',
    stateDir: join(dir, 'state'),
    catalogTiers: tiers,
  });
  try {
    assert.equal(service.catalogTiers, tiers);
    assert.equal(service.catalog.tiers, tiers);
    const list = await service.catalog.list({ cwd });
    const floored = list.find((entry) => entry.id === 'floored');
    assert.ok(floored);
    assert.equal(floored.source, 'team');
    assert.equal(floored.costTier, 'frontier');
    const ordered = list.find((entry) => entry.id === 'ordered');
    assert.ok(ordered);
    assert.equal(ordered.source, 'team');
    assert.equal(ordered.title, 'Team Ordered');

    const rootId = 'p_root' as ParticipantId;
    const coordinatorTarget = await service.catalog.resolveSpawnTarget({
      profileId: 'team-perm',
      cwd,
      claims: coordinatorClaims(rootId),
    });
    assert.equal(coordinatorTarget.permissionMode, 'bypassPermissions');
    const participantTarget = await service.catalog.resolveSpawnTarget({
      profileId: 'team-perm',
      cwd,
      claims: participantClaims(rootId),
    });
    assert.equal(participantTarget.permissionMode, undefined);

    const upserted = await service.catalog.upsert(
      {
        id: 'team-upsert',
        title: 'Team Upsert',
        adapterId: 'synth-a',
        model: 'model-d',
        costTier: 'economy',
        capabilities: ['implement'],
        goodFor: 'write path',
        priority: 0,
        enabled: true,
      },
      { scope: 'team', cwd },
    );
    assert.equal(upserted.source, 'team');
    assert.ok(existsSync(join(teamDir, 'agent-catalog.json')));
    const parsed = JSON.parse(readFileSync(join(teamDir, 'agent-catalog.json'), 'utf8')) as {
      entries: Array<{ id: string }>;
    };
    assert.ok(parsed.entries.some((entry) => entry.id === 'team-upsert'));
    assert.equal(await service.catalog.remove('team-upsert', { scope: 'team', cwd }), true);
    assert.equal(await service.catalog.remove('team-upsert', { scope: 'team', cwd }), false);
    await assert.rejects(
      () =>
        service.catalog.upsert(
          {
            id: 'bad-scope',
            title: 'Bad Scope',
            adapterId: 'synth-a',
            model: null,
            costTier: 'standard',
            capabilities: [],
            goodFor: 'bad',
            priority: 0,
            enabled: true,
          },
          { scope: 'nowhere', cwd },
        ),
      (err: unknown) => err instanceof CoordError && err.code === 'INVALID_STATE',
    );
  } finally {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('T05-14 catalog tiers: broker catalog.set/remove resolve registered tiers and reject unknown scopes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-catalog-tier-broker-'));
  const cwd = join(dir, 'repo');
  mkdirSync(cwd, { recursive: true });
  const tiers = new CatalogTierRegistry();
  tiers.register({
    id: 'team',
    precedence: 3,
    trusted: false,
    storage: { kind: 'file', root: 'cwd', segments: ['.team', 'agent-catalog.json'] },
  });
  const service = createCoordService({ path: ':memory:', catalogTiers: tiers });
  try {
    const coord = ensureCoordinatorParticipant(service, { cwd });
    const hostLease = await service.authority.issue({
      subjectId: coord.id,
      kind: 'coordinator',
      rootId: coord.rootId,
      scopes: ALL_COORD_SCOPES,
    });
    const agentLease = await service.authority.issue({
      subjectId: coord.id,
      kind: 'coordinator',
      rootId: coord.rootId,
    });
    const denied = await dispatchCoordRequest(
      service,
      {
        id: 'req_catalog_set_agent',
        auth: agentLease.token,
        method: 'catalog.set',
        params: {
          id: 'agent-denied',
          adapterId: 'synth-a',
          model: 'model-a',
          goodFor: 'coordinator self-authored profile',
        },
      },
      () => 1,
    );
    assert.equal(denied.kind, 'err');
    if (denied.kind === 'err') {
      assert.equal(denied.code, 'UNAUTHORISED');
    }
    const setRes = await dispatchCoordRequest(
      service,
      {
        id: 'req_catalog_set',
        auth: hostLease.token,
        method: 'catalog.set',
        params: {
          id: 'broker-team',
          adapterId: 'synth-a',
          model: 'model-a',
          costTier: 'standard',
          capabilities: ['implement'],
          goodFor: 'broker tier write',
          scope: 'team',
          cwd,
        },
      },
      () => 1,
    );
    assert.equal(setRes.kind, 'ok');
    assert.ok(existsSync(join(cwd, '.team', 'agent-catalog.json')));
    const removeRes = await dispatchCoordRequest(
      service,
      {
        id: 'req_catalog_remove',
        auth: hostLease.token,
        method: 'catalog.remove',
        params: { id: 'broker-team', scope: 'team', cwd },
      },
      () => 1,
    );
    assert.equal(removeRes.kind, 'ok');
    if (removeRes.kind === 'ok') {
      assert.deepEqual(removeRes.result, { removed: true });
    }
    const badSet = await dispatchCoordRequest(
      service,
      {
        id: 'req_catalog_bad_scope',
        auth: hostLease.token,
        method: 'catalog.set',
        params: {
          id: 'bad',
          adapterId: 'synth-a',
          model: 'model-a',
          costTier: 'standard',
          capabilities: [],
          goodFor: 'bad scope',
          scope: 'nowhere',
          cwd,
        },
      },
      () => 1,
    );
    assert.equal(badSet.kind, 'err');
    if (badSet.kind === 'err') assert.equal(badSet.code, 'INVALID_STATE');
    const badRemove = await dispatchCoordRequest(
      service,
      {
        id: 'req_catalog_bad_remove',
        auth: hostLease.token,
        method: 'catalog.remove',
        params: { id: 'bad', scope: 'nowhere', cwd },
      },
      () => 1,
    );
    assert.equal(badRemove.kind, 'err');
    if (badRemove.kind === 'err') assert.equal(badRemove.code, 'INVALID_STATE');
  } finally {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
