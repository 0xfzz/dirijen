import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentEvent, AttentionRequest } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import {
  coordDbPath,
  createCoordService,
  dispatchCoordRequest,
  ensureCoordinatorParticipant,
} from '../src/index.ts';

function makeWakeAdapter(prompts: string[]) {
  return defineAdapter({
    id: 'synth-wake',
    name: 'Synthetic Wake',
    tier: 'T1',
    probe: async () => ({
      installed: true,
      binary: 'synth-wake',
      version: '1.0.0',
      auth: { state: 'unknown' },
    }),
    capabilities: { streaming: true, resume: true },
    attention: { structured: false },
    onNoAnswer: 'deny',
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    models: async () => [{ id: 'm-wake', name: 'Wake Model' }],
    async *run(): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession() {
      return {
        nativeId: 'nat_wake',
        async *send(turn): AsyncIterable<AgentEvent> {
          prompts.push(turn.prompt);
          yield { type: 'text.delta', text: 'ok' };
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
  });
}

function makeBlockingWakeAdapter(prompts: string[], holdOn: string, release: Promise<void>) {
  return defineAdapter({
    id: 'synth-blocking',
    name: 'Synthetic Blocking',
    tier: 'T1',
    probe: async () => ({
      installed: true,
      binary: 'synth-blocking',
      version: '1.0.0',
      auth: { state: 'unknown' },
    }),
    capabilities: { streaming: true, resume: true },
    attention: { structured: false },
    onNoAnswer: 'deny',
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    models: async () => [{ id: 'm-block', name: 'Block Model' }],
    async *run(): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession() {
      return {
        nativeId: 'nat_block',
        async *send(turn): AsyncIterable<AgentEvent> {
          prompts.push(turn.prompt);
          if (turn.prompt.includes(holdOn)) await release;
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
  });
}

async function waitFor(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const startedAt = Date.now();
  for (;;) {
    if (check()) return;
    if (Date.now() - startedAt > timeoutMs) throw new Error('timed out waiting for condition');
    await new Promise<void>((done) => {
      setTimeout(done, 10);
    });
  }
}

function permissionRequest(id: string, sessionId: string): AttentionRequest {
  return {
    id,
    sessionId,
    generation: 1,
    kind: 'permission',
    title: 'Run the test suite?',
    detail: 'bun test',
    options: [
      { id: 'allow', kind: 'allow_once', label: 'Allow' },
      { id: 'deny', kind: 'reject_once', label: 'Deny' },
    ],
    createdAt: Date.now(),
    canDefer: false,
    behaviour: 'blocking',
  };
}

test('parent wake: escalations wake the coordinator session and skip already-answered asks', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-parent-wake-'));
  const stateDir = join(dir, 'state');
  const prompts: string[] = [];
  let serviceRef: ReturnType<typeof createCoordService> | null = null;
  const dirijen = await createDirijen({
    stateDir,
    interactive: true,
    adapters: [makeWakeAdapter(prompts)],
    launchOverrides: (sessionId) => serviceRef?.launchOverrideForSession(sessionId),
  });
  const service = createCoordService({
    path: coordDbPath(stateDir),
    dirijen,
    stateDir,
    wakeDebounceMs: 20,
  });
  serviceRef = service;

  try {
    await service.catalog.upsert({
      id: 'wake-worker',
      title: 'Wake Worker',
      adapterId: 'synth-wake',
      model: 'm-wake',
      costTier: 'standard',
      capabilities: ['implement'],
      goodFor: 'Wake tests',
      priority: 1,
      enabled: true,
    });
    const coordSession = await dirijen.sessions.create({
      adapterId: 'synth-wake',
      cwd: dir,
      onNoAnswer: 'deny',
    });
    const origin = await service.ensureOriginRun({ sessionId: coordSession.id, cwd: dir });
    const child = await service.participants.spawn({
      profileId: 'wake-worker',
      cwd: dir,
      role: 'worker',
      name: 'worker',
      rootId: origin.id,
      parentId: origin.id,
      deferPrompt: true,
    });

    const escalation = await service.attention.escalate(
      child.id,
      permissionRequest('att_wake_1', child.sessionId ?? 'ses_child'),
    );
    await waitFor(() => prompts.some((prompt) => prompt.includes(escalation.id)));
    const wake = prompts.find((prompt) => prompt.includes(escalation.id));
    assert.ok(wake !== undefined);
    assert.match(wake, /^<dirijen_coordination_wakeup\b[^>]*kind="ask"/);
    assert.match(wake, /<\/dirijen_coordination_wakeup>$/);
    assert.match(wake, /Pending coordination request\(s\) require your reply/);
    assert.match(wake, /dirijen agent status --json/);
    assert.match(wake, /inbox --unread --json/);
    assert.match(wake, /dirijen agent reply <messageId>/);
    assert.match(wake, /finish your turn/);
    assert.match(wake, /Do not use sleep/);
    assert.equal(origin.sessionId, coordSession.id);

    // An ask answered before the debounce flushes must not queue another turn.
    const countBefore = prompts.length;
    const answered = await service.attention.escalate(
      child.id,
      permissionRequest('att_wake_2', child.sessionId ?? 'ses_child'),
    );
    await service.mailbox.reply(answered.id, { answer: 'allow', from: origin.address });
    await new Promise<void>((done) => {
      setTimeout(done, 80);
    });
    assert.equal(prompts.length, countBefore);
  } finally {
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parent wake: child question and default settlement wake an idle coordinator session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-parent-wake-async-'));
  const stateDir = join(dir, 'state');
  const prompts: string[] = [];
  let serviceRef: ReturnType<typeof createCoordService> | null = null;
  const dirijen = await createDirijen({
    stateDir,
    interactive: true,
    adapters: [makeWakeAdapter(prompts)],
    launchOverrides: (sessionId) => serviceRef?.launchOverrideForSession(sessionId),
  });
  const service = createCoordService({
    path: coordDbPath(stateDir),
    dirijen,
    stateDir,
    wakeDebounceMs: 20,
  });
  serviceRef = service;

  try {
    await service.catalog.upsert({
      id: 'wake-worker',
      title: 'Wake Worker',
      adapterId: 'synth-wake',
      model: 'm-wake',
      costTier: 'standard',
      capabilities: ['implement'],
      goodFor: 'Wake tests',
      priority: 1,
      enabled: true,
    });
    const coordSession = await dirijen.sessions.create({
      adapterId: 'synth-wake',
      cwd: dir,
      onNoAnswer: 'deny',
    });
    const origin = await service.ensureOriginRun({ sessionId: coordSession.id, cwd: dir });
    // Coordinator finishes its initial turn before the child asks anything.
    await dirijen.sessions.prompt(coordSession.id, 'Dispatch child work');
    assert.ok(prompts.some((prompt) => prompt.includes('Dispatch child work')));
    prompts.length = 0;

    const child = await service.participants.spawn({
      profileId: 'wake-worker',
      cwd: dir,
      role: 'worker',
      name: 'worker',
      rootId: origin.id,
      parentId: origin.id,
      deferPrompt: true,
    });
    const childLease = await service.authority.issue({
      subjectId: child.id,
      kind: 'participant',
      rootId: origin.rootId,
      parentId: origin.id,
      depth: 1,
    });

    const questionRes = await dispatchCoordRequest(
      service,
      {
        id: 'req_child_question',
        auth: childLease.token,
        method: 'messages.send',
        params: { to: 'parent', kind: 'question', body: 'May I proceed with deletion?' },
      },
      () => Date.now(),
    );
    assert.equal(questionRes.kind, 'ok');
    await waitFor(() => prompts.some((prompt) => prompt.includes('May I proceed with deletion?')));

    // Let the wake turn settle before testing settlement wakeup.
    await waitFor(() => {
      const session = service.store.getParticipant(origin.id);
      return session !== null && session.turnCount >= 1;
    });
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      const session = await dirijen.sessions.get(coordSession.id);
      if (session.state !== 'working' && session.state !== 'starting') break;
      await new Promise<void>((done) => {
        setTimeout(done, 10);
      });
    }
    prompts.length = 0;

    const settled = await service.watch.recordReport({
      participantId: child.id,
      outcome: 'succeeded',
      summary: 'Finished delegated task',
    });
    assert.equal(settled.state, 'completed');
    await waitFor(() => prompts.some((prompt) => prompt.includes('Finished delegated task')));
    const settlementWake = prompts.find((prompt) => prompt.includes('Finished delegated task'));
    assert.ok(settlementWake !== undefined);
    assert.match(settlementWake, /^<dirijen_coordination_wakeup\b[^>]*kind="lifecycle"/);
    assert.match(settlementWake, /<\/dirijen_coordination_wakeup>$/);
    assert.match(settlementWake, /integrate or report/);
  } finally {
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parent wake: settlement observed through wait does not queue a duplicate wake', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-parent-wake-observed-'));
  const stateDir = join(dir, 'state');
  const prompts: string[] = [];
  let serviceRef: ReturnType<typeof createCoordService> | null = null;
  const dirijen = await createDirijen({
    stateDir,
    interactive: true,
    adapters: [makeWakeAdapter(prompts)],
    launchOverrides: (sessionId) => serviceRef?.launchOverrideForSession(sessionId),
  });
  const service = createCoordService({
    path: coordDbPath(stateDir),
    dirijen,
    stateDir,
    wakeDebounceMs: 20,
  });
  serviceRef = service;

  try {
    await service.catalog.upsert({
      id: 'wake-worker',
      title: 'Wake Worker',
      adapterId: 'synth-wake',
      model: 'm-wake',
      costTier: 'standard',
      capabilities: ['implement'],
      goodFor: 'Wake tests',
      priority: 1,
      enabled: true,
    });
    const coordSession = await dirijen.sessions.create({
      adapterId: 'synth-wake',
      cwd: dir,
      onNoAnswer: 'deny',
    });
    const origin = await service.ensureOriginRun({ sessionId: coordSession.id, cwd: dir });
    const coordLease = await service.authority.issue({
      subjectId: origin.id,
      kind: 'coordinator',
      rootId: origin.rootId,
      parentId: null,
      depth: 0,
    });
    const child = await service.participants.spawn({
      profileId: 'wake-worker',
      cwd: dir,
      role: 'worker',
      name: 'worker',
      rootId: origin.id,
      parentId: origin.id,
      deferPrompt: true,
    });

    const waitPromise = dispatchCoordRequest(
      service,
      {
        id: 'req_wait_settled',
        auth: coordLease.token,
        method: 'wait',
        params: {
          afterSeq: 0,
          rootId: origin.rootId,
          types: ['participant.settled'],
          timeoutMs: 500,
        },
      },
      () => Date.now(),
    );
    const settled = await service.watch.recordReport({
      participantId: child.id,
      outcome: 'succeeded',
      summary: 'Already handled settlement',
    });
    assert.equal(settled.state, 'completed');
    const awaited = await waitPromise;
    assert.equal(awaited.kind, 'ok');
    if (awaited.kind === 'ok') {
      const result = awaited.result as { events: Array<{ type: string }> };
      assert.ok(result.events.some((event) => event.type === 'participant.settled'));
    }

    await new Promise<void>((done) => {
      setTimeout(done, 80);
    });
    assert.equal(
      prompts.some((prompt) => prompt.includes('Already handled settlement')),
      false,
      'observed settlement must not wake the coordinator again',
    );
  } finally {
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parent wake: origin coordinator with active child stays alive and escalation includes options and reply command', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-parent-wake-origin-'));
  const stateDir = join(dir, 'state');
  const prompts: string[] = [];
  let serviceRef: ReturnType<typeof createCoordService> | null = null;
  const dirijen = await createDirijen({
    stateDir,
    interactive: true,
    adapters: [makeWakeAdapter(prompts)],
    launchOverrides: (sessionId) => serviceRef?.launchOverrideForSession(sessionId),
  });
  const service = createCoordService({
    path: coordDbPath(stateDir),
    dirijen,
    stateDir,
    settleDelayMs: 20,
    wakeDebounceMs: 20,
  });
  serviceRef = service;

  try {
    await service.catalog.upsert({
      id: 'wake-worker',
      title: 'Wake Worker',
      adapterId: 'synth-wake',
      model: 'm-wake',
      costTier: 'standard',
      capabilities: ['implement'],
      goodFor: 'Wake tests',
      priority: 1,
      enabled: true,
    });
    const coordSession = await dirijen.sessions.create({
      adapterId: 'synth-wake',
      cwd: dir,
      onNoAnswer: 'deny',
    });
    const origin = await service.ensureOriginRun({ sessionId: coordSession.id, cwd: dir });
    await service.reconcileOnBoot();
    await dirijen.sessions.prompt(coordSession.id, 'Dispatch child work');
    await waitFor(() => prompts.some((prompt) => prompt.includes('Dispatch child work')));
    await waitFor(() => service.store.getParticipant(origin.id)?.state === 'waiting');
    prompts.length = 0;

    const child = await service.participants.spawn({
      profileId: 'wake-worker',
      cwd: dir,
      role: 'worker',
      name: 'worker',
      rootId: origin.id,
      parentId: origin.id,
      deferPrompt: true,
    });
    const permission = permissionRequest('att_origin_1', child.sessionId ?? 'ses_child');
    const escalation = await service.attention.escalate(child.id, permission);
    await waitFor(() => prompts.some((prompt) => prompt.includes(escalation.id)));
    const wake = prompts.find((prompt) => prompt.includes(escalation.id));
    assert.ok(wake !== undefined);
    assert.match(wake, /<dirijen_coordination_wakeup\b[^>]*kind="ask"/);
    assert.match(wake, new RegExp(`message-id="${escalation.id}"`));
    assert.match(wake, /attention-kind="permission"/);
    assert.match(wake, /delegated-allowed="true"/);
    assert.match(wake, /Options: allow \(Allow\), deny \(Deny\)/);
    assert.match(wake, new RegExp(`dirijen agent reply ${escalation.id} --option <optionId>`));
    assert.match(wake, /valid options: allow \| deny/);
    assert.equal(
      ['completed', 'failed', 'cancelled'].includes(service.store.getParticipant(origin.id)?.state ?? ''),
      false,
      'origin coordinator must stay non-terminal while its child asks for permission',
    );

    const escalatedEvent = service.store
      .readEvents({ rootId: origin.id, types: ['attention.escalated'] })
      .events.at(-1);
    assert.ok(escalatedEvent !== undefined);
    assert.equal(escalatedEvent.data['title'], 'Run the test suite?');
    assert.deepEqual(escalatedEvent.data['optionIds'], ['allow', 'deny']);
    assert.equal(escalatedEvent.data['delegatedAllowed'], true);
    assert.ok(Array.isArray(escalatedEvent.data['options']));
  } finally {
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parent wake: non-coordinator parent gets escalation-to-coordinator guidance for dangerous escalations', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-parent-wake-danger-'));
  const stateDir = join(dir, 'state');
  const prompts: string[] = [];
  let serviceRef: ReturnType<typeof createCoordService> | null = null;
  const dirijen = await createDirijen({
    stateDir,
    interactive: true,
    adapters: [makeWakeAdapter(prompts)],
    launchOverrides: (sessionId) => serviceRef?.launchOverrideForSession(sessionId),
  });
  const service = createCoordService({
    path: coordDbPath(stateDir),
    dirijen,
    stateDir,
    wakeDebounceMs: 20,
  });
  serviceRef = service;

  try {
    await service.catalog.upsert({
      id: 'wake-worker',
      title: 'Wake Worker',
      adapterId: 'synth-wake',
      model: 'm-wake',
      costTier: 'standard',
      capabilities: ['implement'],
      goodFor: 'Wake tests',
      priority: 1,
      enabled: true,
    });
    const coordSession = await dirijen.sessions.create({
      adapterId: 'synth-wake',
      cwd: dir,
      onNoAnswer: 'deny',
    });
    const origin = await service.ensureOriginRun({ sessionId: coordSession.id, cwd: dir });
    const parentSession = await dirijen.sessions.create({
      adapterId: 'synth-wake',
      cwd: dir,
      onNoAnswer: 'deny',
    });
    const parent = await service.participants.attach({
      sessionId: parentSession.id,
      cwd: dir,
      role: 'lead',
      rootId: origin.id,
    });
    const child = await service.participants.spawn({
      profileId: 'wake-worker',
      cwd: dir,
      role: 'worker',
      rootId: origin.id,
      parentId: parent.id,
      deferPrompt: true,
    });
    const dangerous: AttentionRequest = {
      ...permissionRequest('att_danger_1', child.sessionId ?? 'ses_child'),
      options: [
        { id: 'allow', kind: 'allow_once', label: 'Allow', severity: 'dangerous' },
        { id: 'deny', kind: 'reject_once', label: 'Deny' },
      ],
    };
    const escalation = await service.attention.escalate(child.id, dangerous);
    await waitFor(() => prompts.some((prompt) => prompt.includes(escalation.id)));
    const wake = prompts.find((prompt) => prompt.includes(escalation.id));
    assert.ok(wake !== undefined);
    assert.match(wake, /delegated-allowed="false"/);
    assert.match(wake, /requires coordinator or human approval; you cannot approve it directly/);
    assert.match(wake, /Wait for human approval or escalate to the coordinator/);
    assert.doesNotMatch(wake, new RegExp(`dirijen agent reply ${escalation.id} --option`));
  } finally {
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parent wake: question messages wake with structured message id, options, and reply command', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-parent-wake-question-'));
  const stateDir = join(dir, 'state');
  const prompts: string[] = [];
  let serviceRef: ReturnType<typeof createCoordService> | null = null;
  const dirijen = await createDirijen({
    stateDir,
    interactive: true,
    adapters: [makeWakeAdapter(prompts)],
    launchOverrides: (sessionId) => serviceRef?.launchOverrideForSession(sessionId),
  });
  const service = createCoordService({
    path: coordDbPath(stateDir),
    dirijen,
    stateDir,
    wakeDebounceMs: 20,
  });
  serviceRef = service;

  try {
    await service.catalog.upsert({
      id: 'wake-worker',
      title: 'Wake Worker',
      adapterId: 'synth-wake',
      model: 'm-wake',
      costTier: 'standard',
      capabilities: ['implement'],
      goodFor: 'Wake tests',
      priority: 1,
      enabled: true,
    });
    const coordSession = await dirijen.sessions.create({
      adapterId: 'synth-wake',
      cwd: dir,
      onNoAnswer: 'deny',
    });
    const origin = await service.ensureOriginRun({ sessionId: coordSession.id, cwd: dir });
    const child = await service.participants.spawn({
      profileId: 'wake-worker',
      cwd: dir,
      role: 'worker',
      rootId: origin.id,
      parentId: origin.id,
      deferPrompt: true,
    });
    const childLease = await service.authority.issue({
      subjectId: child.id,
      kind: 'participant',
      rootId: origin.rootId,
      parentId: origin.id,
      depth: 1,
    });
    const sent = await dispatchCoordRequest(
      service,
      {
        id: 'req_structured_question',
        auth: childLease.token,
        method: 'messages.send',
        params: {
          to: 'parent',
          kind: 'question',
          body: 'Which database should I use?',
          options: ['Postgres', 'SQLite'],
        },
      },
      () => Date.now(),
    );
    assert.equal(sent.kind, 'ok');
    const message = sent.kind === 'ok' ? (sent.result as { id: string }) : null;
    assert.ok(message !== null);
    await waitFor(() => prompts.some((prompt) => prompt.includes(message.id)));
    const wake = prompts.find((prompt) => prompt.includes(message.id));
    assert.ok(wake !== undefined);
    assert.match(wake, /<dirijen_coordination_wakeup\b[^>]*kind="ask"/);
    assert.match(wake, new RegExp(`message-id="${message.id}"`));
    assert.match(wake, /Options: Postgres, SQLite/);
    assert.match(wake, new RegExp(`dirijen agent reply ${message.id} --answer "<your answer>"`));
    assert.match(wake, /--option <one of: Postgres \| SQLite>/);
  } finally {
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parent wake: broker spawn attaches a currently working parent session and wakes it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-parent-wake-working-'));
  const stateDir = join(dir, 'state');
  const prompts: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let serviceRef: ReturnType<typeof createCoordService> | null = null;
  const dirijen = await createDirijen({
    stateDir,
    interactive: true,
    adapters: [makeBlockingWakeAdapter(prompts, 'Hold working', gate)],
    launchOverrides: (sessionId) => serviceRef?.launchOverrideForSession(sessionId),
  });
  const service = createCoordService({
    path: coordDbPath(stateDir),
    dirijen,
    stateDir,
    wakeDebounceMs: 20,
  });
  serviceRef = service;

  try {
    await service.catalog.upsert({
      id: 'wake-worker',
      title: 'Wake Worker',
      adapterId: 'synth-blocking',
      model: 'm-block',
      costTier: 'standard',
      capabilities: ['implement'],
      goodFor: 'Working parent tests',
      priority: 1,
      enabled: true,
    });
    const workingSession = await dirijen.sessions.create({
      adapterId: 'synth-blocking',
      cwd: dir,
      onNoAnswer: 'deny',
    });
    await dirijen.sessions.prompt(workingSession.id, 'Hold working until released', { await: false });
    await waitFor(() => prompts.some((prompt) => prompt.includes('Hold working')));
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const session = await dirijen.sessions.get(workingSession.id);
      if (session.state === 'working') break;
      await new Promise<void>((done) => {
        setTimeout(done, 10);
      });
    }

    const coord = ensureCoordinatorParticipant(service, { cwd: dir });
    const lease = await service.authority.issue({
      subjectId: coord.id,
      kind: 'coordinator',
      rootId: coord.rootId,
    });
    const spawnRes = await dispatchCoordRequest(
      service,
      {
        id: 'req_spawn_working_parent',
        auth: lease.token,
        method: 'participants.spawn',
        params: {
          profileId: 'wake-worker',
          cwd: dir,
          role: 'worker',
          name: 'worker',
          brief: 'Do work',
          parentSessionId: workingSession.id,
        },
      },
      () => Date.now(),
    );
    assert.equal(spawnRes.kind, 'ok');
    const child =
      spawnRes.kind === 'ok' ? (spawnRes.result as { id: string; parentId: string | null }) : null;
    assert.ok(child !== null && child.parentId !== null);
    const parent = service.store.getParticipant(child.parentId as never);
    assert.ok(parent !== null);
    assert.equal(parent?.sessionId, workingSession.id);
    assert.equal(parent?.role, 'coordinator');

    const escalation = await service.attention.escalate(
      child.id as never,
      permissionRequest('att_working_parent', 'ses_child'),
    );
    await new Promise<void>((done) => {
      setTimeout(done, 80);
    });
    release();
    await waitFor(() => prompts.some((prompt) => prompt.includes(escalation.id)));
    const wake = prompts.find((prompt) => prompt.includes(escalation.id));
    assert.ok(wake !== undefined);
    assert.match(wake, /<dirijen_coordination_wakeup\b[^>]*kind="ask"/);
    assert.match(wake, new RegExp(`dirijen agent reply ${escalation.id} --option`));
  } finally {
    release();
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
