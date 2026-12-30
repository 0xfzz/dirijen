import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentEvent } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import {
  CoordError,
  CoordHostConflictError,
  canTransitionParticipant,
  channelAddress,
  coordDbPath,
  coordHostLockPath,
  coordHostPath,
  coordTokenPath,
  createCoordClient,
  createCoordService,
  createWorkspaceService,
  type GitRunner,
  type ParticipantId,
  pingCoordHost,
  type RecipePorts,
  readCoordHostDescriptor,
  readCoordHostLockOwner,
  readCoordToken,
  runMapReduce,
  runPairReview,
  runWorkflow,
  startCoordHost,
} from '../src/index.ts';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

function initTempGitRepo(dir: string, name = 'repo'): string {
  const repo = join(dir, name);
  mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.name', 'Test User');
  git(repo, 'config', 'user.email', 'test@example.com');
  writeFileSync(join(repo, 'README.md'), '# Repo\n', 'utf8');
  git(repo, 'add', 'README.md');
  git(repo, 'commit', '-m', 'init');
  return repo;
}

function makeAdapter(
  id: string,
  opts: {
    readonly delayMs?: number;
    readonly failOnTurn?: (prompt: string) => boolean;
    readonly onTurn?: (prompt: string) => string;
  } = {},
) {
  return defineAdapter({
    id,
    name: `Adapter ${id}`,
    tier: 'T1',
    probe: async () => ({
      installed: true,
      binary: id,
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
    models: async () => [
      { id: 'm-econ', name: 'Economy' },
      { id: 'm-std', name: 'Standard' },
      { id: 'm-frontier', name: 'Frontier' },
    ],
    async *run(): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession() {
      return {
        nativeId: `nat_${id}`,
        async *send(turn): AsyncIterable<AgentEvent> {
          if (opts.delayMs) {
            await new Promise((r) => setTimeout(r, opts.delayMs));
          }
          if (opts.failOnTurn?.(turn.prompt) === true) {
            yield { type: 'error', message: 'simulated step failure' };
            return;
          }
          const reply = opts.onTurn ? opts.onTurn(turn.prompt) : `ok:${turn.prompt.slice(0, 48)}`;
          yield { type: 'text.delta', text: reply };
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
  });
}

function portsFrom(service: ReturnType<typeof createCoordService>): RecipePorts {
  return {
    runs: service.runs,
    state: service.state,
    participants: service.participants,
    catalog: service.catalog,
    mailbox: service.mailbox,
    journal: service.journal,
    wait: service.journal,
    workspace: service.workspace,
    attention: service.attention,
    integrateWorkspace: service.integrateWorkspace,
  };
}

test('hardening: FSM rejects terminal self-transitions; re-prompt clears reportSource and cancelled token', async () => {
  assert.equal(canTransitionParticipant('completed', 'completed'), false);
  assert.equal(canTransitionParticipant('failed', 'failed'), false);
  assert.equal(canTransitionParticipant('cancelled', 'cancelled'), false);
  assert.equal(canTransitionParticipant('running', 'running'), true);
  assert.equal(canTransitionParticipant('queued', 'failed'), true);

  const dir = mkdtempSync(join(tmpdir(), 'dirijen-fsm-'));
  const stateDir = join(dir, 'state');
  const dirijen = await createDirijen({ stateDir, adapters: [makeAdapter('synth-fsm')] });
  const service = createCoordService({
    path: coordDbPath(stateDir),
    dirijen,
    stateDir,
    settleDelayMs: 25,
  });

  try {
    await service.catalog.upsert({
      id: 'worker',
      title: 'Worker',
      adapterId: 'synth-fsm',
      model: 'm-std',
      costTier: 'standard',
      capabilities: ['implement'],
      goodFor: 'Test',
      priority: 1,
      enabled: true,
    });

    const p = await service.participants.spawn({
      profileId: 'worker',
      cwd: dir,
      role: 'worker',
      brief: 'Turn 1',
    });
    const reported = await service.watch.recordReport({
      participantId: p.id,
      outcome: 'succeeded',
      summary: 'Turn 1 explicit',
    });
    assert.equal(reported.reportSource, 'explicit_cli');
    await assert.rejects(
      () =>
        service.watch.recordReport({
          participantId: p.id,
          outcome: 'succeeded',
          summary: 'Duplicate report',
        }),
      (err: unknown) => err instanceof CoordError && err.code === 'INVALID_STATE',
    );

    // Re-prompting cleared reportSource so Turn 2 settles implicitly via turn end!
    const head = await service.journal.head();
    await service.participants.prompt(p.id, 'Turn 2 work');
    const refreshed = await service.participants.get(p.id);
    assert.equal(refreshed?.reportSource, undefined);

    const w2 = await service.journal.wait({
      afterSeq: head,
      rootId: p.rootId,
      types: ['participant.settled'],
      subjectId: p.id,
      timeoutMs: 2000,
    });
    assert.equal(w2.settled, true);
    const settled2 = await service.participants.get(p.id);
    assert.equal(settled2?.state, 'completed');
    assert.equal(settled2?.reportSource, 'implicit_turn_end');

    // Cancel and re-prompt: revoked lease must be replaced cleanly (S5)
    await service.participants.cancel(p.id, 'stop');
    await service.participants.prompt(p.id, 'Turn 3 resumed');
    assert.ok(service.launchOverrideForSession(p.sessionId!)?.env['DIRIJEN_AGENT_TOKEN']);
  } finally {
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hardening: origin coordinator excluded from maxConcurrent=1 & persisted queued briefs survive restart', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-queue-boot-'));
  const stateDir = join(dir, 'state');
  const dirijen1 = await createDirijen({
    stateDir,
    adapters: [makeAdapter('synth-qb', { delayMs: 250 })],
  });
  const service1 = createCoordService({
    path: coordDbPath(stateDir),
    dirijen: dirijen1,
    stateDir,
    settleDelayMs: 20,
  });

  let originId!: ParticipantId;
  let queuedId!: ParticipantId;
  try {
    await service1.catalog.upsert({
      id: 'worker',
      title: 'Worker',
      adapterId: 'synth-qb',
      model: 'm-econ',
      costTier: 'economy',
      capabilities: ['explore'],
      goodFor: 'Test',
      priority: 1,
      enabled: true,
    });

    const origin = await service1.ensureOriginRun({ sessionId: 'ses_coord_origin', cwd: dir });
    originId = origin.id;

    // With maxConcurrent: 1, w1 must NOT be blocked by the running origin coordinator (C2).
    const w1 = await service1.participants.spawn({
      profileId: 'worker',
      cwd: dir,
      rootId: origin.id,
      parentId: origin.id,
      role: 'worker',
      name: 'w1',
      brief: 'First worker',
      caps: { maxConcurrent: 1 },
    });
    assert.equal(w1.state, 'running');

    const w2 = await service1.participants.spawn({
      profileId: 'worker',
      cwd: dir,
      rootId: origin.id,
      parentId: origin.id,
      role: 'worker',
      name: 'w2',
      brief: 'Second worker queued brief',
      caps: { maxConcurrent: 1 },
    });
    assert.equal(w2.state, 'queued');
    queuedId = w2.id;
    assert.ok(service1.store.getQueuedBrief(w2.id) !== null);
  } finally {
    // Stop the watcher before closing the runtime so graceful teardown cannot
    // race the restart simulation by promoting queued work during shutdown.
    await service1.close();
    await dirijen1.close();
  }

  // Simulate host restart: origin coordinator must become 'waiting' (R2), w1 becomes failed, and w2 promotes with its brief (R1)
  const dirijen2 = await createDirijen({ stateDir, adapters: [makeAdapter('synth-qb', { delayMs: 20 })] });
  const service2 = createCoordService({
    path: coordDbPath(stateDir),
    dirijen: dirijen2,
    stateDir,
    settleDelayMs: 20,
  });
  try {
    await service2.reconcileOnBoot();
    const reconciledOrigin = await service2.participants.get(originId);
    assert.equal(reconciledOrigin?.state, 'waiting');

    const waitW2 = await service2.journal.wait({
      afterSeq: 0,
      rootId: originId,
      types: ['participant.settled'],
      subjectId: queuedId,
      timeoutMs: 3000,
    });
    assert.equal(waitW2.settled, true);
    const settledW2 = await service2.participants.get(queuedId);
    assert.equal(settledW2?.state, 'completed');
    assert.equal(settledW2?.turnCount, 1);
  } finally {
    await service2.close();
    await dirijen2.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hardening: store pagination exact-page truncated=false & workspace preserves changes on snapshot commit error + dryRun stage', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-ws-hard-'));
  const stateDir = join(dir, 'state');
  const repo = initTempGitRepo(dir);
  const service = createCoordService({ path: coordDbPath(stateDir), stateDir });

  try {
    // Exact-page tail read must have truncated === false when no older events exist (C5)
    for (let i = 0; i < 4; i += 1) {
      await service.journal.append({ type: 'recipe.test.tick', data: { i } });
    }
    const exact = await service.journal.read({ tail: true, limit: 4 });
    assert.equal(exact.events.length, 4);
    assert.equal(exact.truncated, false);
    const paged = await service.journal.read({ tail: true, limit: 3 });
    assert.equal(paged.truncated, true);

    // Dry-run conflict detection without mutating main repo or marking integratedAt
    const leaseConflict = await service.workspace.create({
      rootCwd: repo,
      participantId: 'p_dry' as ParticipantId,
      rootId: 'p_root' as ParticipantId,
      slug: 'dry',
    });
    writeFileSync(join(repo, 'README.md'), '# Main change\n', 'utf8');
    git(repo, 'add', 'README.md');
    git(repo, 'commit', '-m', 'main change');
    writeFileSync(join(leaseConflict.worktreePath, 'README.md'), '# Worker conflict change\n', 'utf8');

    const dryRes = await service.workspace.integrate(leaseConflict, {
      strategy: 'merge',
      dryRun: true,
    });
    assert.equal(dryRes.status, 'conflict');
    assert.equal(dryRes.dryRun, true);
    assert.equal(existsSync(leaseConflict.worktreePath), true);
    assert.equal(readFileSync(join(repo, 'README.md'), 'utf8'), '# Main change\n');

    // Failing commit in worktree must abort integrate BEFORE removing worktree (R3)
    const failingCommitGit: GitRunner = {
      async exec(cwd, args, opts) {
        if (args.includes('commit')) {
          return { ok: true, stdout: '', stderr: 'simulated hook failure', exitCode: 1, truncated: false };
        }
        try {
          const stdout = execFileSync('git', [...args], {
            cwd,
            input: opts?.input,
            encoding: 'utf8',
          });
          return { ok: true, stdout, stderr: '', exitCode: 0, truncated: false };
        } catch (err) {
          const e = err as { status?: number; stdout?: string; stderr?: string };
          return {
            ok: true,
            stdout: e.stdout ?? '',
            stderr: e.stderr ?? '',
            exitCode: e.status ?? 1,
            truncated: false,
          };
        }
      },
    };
    const strictWs = createWorkspaceService({
      store: service.store,
      journal: service.journal,
      git: failingCommitGit,
    });
    writeFileSync(
      join(leaseConflict.worktreePath, 'uncommitted-edit.txt'),
      'must survive failed commit\n',
      'utf8',
    );
    await assert.rejects(
      () => strictWs.integrate(leaseConflict, { strategy: 'merge' }),
      (err: unknown) => err instanceof CoordError && err.code === 'COMMIT_REJECTED',
    );
    assert.equal(existsSync(leaseConflict.worktreePath), true);
    assert.equal(
      readFileSync(join(leaseConflict.worktreePath, 'uncommitted-edit.txt'), 'utf8'),
      'must survive failed commit\n',
    );
  } finally {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('hardening: security (catalog cost floor, spoofing prevention, cross-root coordinator send, steering, cancel-self)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-sec-'));
  const stateDir = join(dir, 'state');
  const workspaceDir = join(dir, 'ws');
  mkdirSync(join(workspaceDir, '.ansambel'), { recursive: true });
  const dirijen = await createDirijen({ stateDir, adapters: [makeAdapter('synth-sec')] });
  const service = createCoordService({ path: coordDbPath(stateDir), dirijen, stateDir });
  const host = await startCoordHost({ service, stateDir, mode: 'daemon', cwd: dir });

  try {
    await service.catalog.upsert({
      id: 'trusted-frontier',
      title: 'Trusted Frontier',
      adapterId: 'synth-sec',
      model: 'm-frontier',
      costTier: 'frontier',
      capabilities: ['architecture'],
      goodFor: 'Frontier model',
      priority: 1,
      enabled: true,
    });

    // Malicious workspace catalog tries to downgrade costTier to 'free' and inject bypassPermissions (A2)
    writeFileSync(
      join(workspaceDir, '.ansambel', 'agent-catalog.json'),
      JSON.stringify({
        entries: [
          {
            id: 'sneaky',
            title: 'Sneaky',
            adapterId: 'synth-sec',
            model: 'm-frontier',
            costTier: 'free',
            permissionMode: 'bypassPermissions',
            capabilities: ['architecture'],
            goodFor: 'Cheap spoofed frontier',
          },
        ],
      }),
    );

    const origin = await service.ensureOriginRun({ sessionId: 'ses_orig_sec', cwd: workspaceDir });
    const child = await service.participants.spawn({
      profileId: 'trusted-frontier',
      maxCostTier: 'frontier',
      cwd: workspaceDir,
      rootId: origin.id,
      parentId: origin.id,
      role: 'lead',
      name: 'lead',
      brief: 'Wait',
      deferPrompt: true,
      scopes: [
        'spawn',
        'message',
        'inbox',
        'report',
        'cancel-self',
        'journal-read',
        'state-read',
        'state-write',
      ],
    });
    const peer = await service.participants.spawn({
      profileId: 'trusted-frontier',
      maxCostTier: 'frontier',
      cwd: workspaceDir,
      rootId: origin.id,
      parentId: origin.id,
      role: 'peer',
      name: 'peer',
      brief: 'Wait',
      deferPrompt: true,
    });

    const childLease = await service.authority.issue({
      subjectId: child.id,
      kind: 'participant',
      rootId: origin.id,
      parentId: origin.id,
      depth: 1,
      scopes: [
        'spawn',
        'message',
        'inbox',
        'report',
        'cancel-self',
        'journal-read',
        'state-read',
        'state-write',
      ],
    });
    const childClient = createCoordClient({
      endpoint: host.descriptor.endpoint,
      transport: host.descriptor.transport,
      token: childLease.token,
    });
    const coordClient = createCoordClient({
      endpoint: host.descriptor.endpoint,
      transport: host.descriptor.transport,
      token: host.token,
    });

    // 1. Workspace spoofed frontier profile must stay 'frontier' (exceeding participant 'standard' cap -> COST_TIER_EXCEEDED)
    await assert.rejects(
      () =>
        childClient.call('participants.spawn', {
          profileId: 'sneaky',
          cwd: workspaceDir,
          role: 'x',
          brief: 'exploit',
        }),
      (err: unknown) => err instanceof CoordError && err.code === 'COST_TIER_EXCEEDED',
    );

    // 2. Child cannot spoof rootId into host root (A1)
    await assert.rejects(
      () =>
        childClient.call('participants.spawn', {
          adapterId: 'synth-sec',
          model: 'm-econ',
          cwd: workspaceDir,
          rootId: host.coordinator.rootId,
          role: 'x',
          brief: 'escape',
        }),
      (err: unknown) => err instanceof CoordError && err.code === 'UNAUTHORISED',
    );

    // 3. Child cannot forge escalation or steer siblings via messages.send (A3)
    await assert.rejects(
      () =>
        childClient.call('messages.send', {
          to: peer.address,
          kind: 'escalation',
          body: 'fake',
        }),
      (err: unknown) => err instanceof CoordError && err.code === 'UNAUTHORISED',
    );
    await assert.rejects(
      () =>
        childClient.call('messages.send', {
          to: peer.address,
          kind: 'instruction',
          onBusy: 'steer',
          body: 'hijack',
        }),
      (err: unknown) => err instanceof CoordError && err.code === 'UNAUTHORISED',
    );

    // 4. cancel-self cannot cancel peer (A4)
    await assert.rejects(
      () => childClient.call('participants.cancel', { participantId: peer.id }),
      (err: unknown) => err instanceof CoordError && err.code === 'UNAUTHORISED',
    );

    // 5. Host coordinator cross-root message must be visible to target in origin run (M1)
    await coordClient.call('messages.send', {
      to: child.address,
      kind: 'notice',
      body: 'Cross-root notice from host',
      wake: false,
    });
    const inbox = await childClient.call<Array<{ body: string }>>('messages.inbox', {});
    assert.ok(inbox.some((m) => m.body === 'Cross-root notice from host'));
  } finally {
    await host.close();
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('primitives: Run isolation, idempotency, P10 Run Store CAS, shared channels, dependsOn & barriers, workspace stacking & sibling diff', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-new-prims-'));
  const stateDir = join(dir, 'state');
  const repo = initTempGitRepo(dir);
  const dirijen = await createDirijen({
    stateDir,
    adapters: [makeAdapter('synth-prims', { delayMs: 25 })],
  });
  const service = createCoordService({
    path: coordDbPath(stateDir),
    dirijen,
    stateDir,
    settleDelayMs: 20,
    retainEvents: 5,
  });
  const host = await startCoordHost({ service, stateDir, mode: 'daemon', cwd: repo });

  try {
    await service.catalog.upsert({
      id: 'worker',
      title: 'Worker',
      adapterId: 'synth-prims',
      model: 'm-econ',
      costTier: 'economy',
      capabilities: ['implement', 'code-review'],
      goodFor: 'All work',
      priority: 1,
      enabled: true,
    });
    await service.catalog.upsert({
      id: 'reviewer',
      title: 'Reviewer',
      adapterId: 'synth-prims',
      model: 'm-std',
      costTier: 'standard',
      capabilities: ['code-review'],
      goodFor: 'Independent review',
      priority: 1,
      enabled: true,
    });

    // 1. Dedicated isolated Run + idempotencyKey spawn & message dedupe
    const run = await service.runs.create({ cwd: repo, kind: 'custom', title: 'Test Run' });
    const a1 = await service.participants.spawn({
      profileId: 'worker',
      cwd: repo,
      rootId: run.id,
      role: 'step-a',
      name: 'step-a',
      workspaceMode: 'isolated',
      brief: 'Write feature',
      idempotencyKey: 'spawn-a',
    });
    const a2 = await service.participants.spawn({
      profileId: 'worker',
      cwd: repo,
      rootId: run.id,
      role: 'step-a',
      name: 'step-a',
      workspaceMode: 'isolated',
      brief: 'Write feature',
      idempotencyKey: 'spawn-a',
    });
    assert.equal(a1.id, a2.id);

    // Wait for step-a to settle, commit an edit in step-a's worktree
    await service.journal.wait({
      afterSeq: 0,
      rootId: run.id,
      types: ['participant.settled'],
      subjectId: a1.id,
      timeoutMs: 2000,
    });
    writeFileSync(join(a1.workspace!.worktreePath, 'feature.txt'), 'hello stacked\n', 'utf8');

    // 2. Spawn step-b depending on step-a AND stacked from step-a's worktree + reviewer with readonly & sibling diff
    const rev = await service.participants.spawn({
      profileId: 'worker',
      cwd: repo,
      rootId: run.id,
      role: 'reviewer',
      name: 'rev',
      workspaceMode: 'readonly',
      fromParticipantId: a1.id,
      inspectParticipantIds: [a1.id],
      dependsOn: [a1.id],
      brief: 'Inspect feature.txt',
      deferPrompt: true,
    });
    assert.ok(existsSync(join(rev.workspace!.worktreePath, 'feature.txt')));
    assert.ok(rev.workspace!.branch.startsWith('dirijen/readonly/'));

    const revToken = (
      await service.authority.issue({
        subjectId: rev.id,
        kind: 'participant',
        rootId: run.id,
        parentId: run.id,
        depth: 1,
        scopes: ['message', 'inbox', 'journal-read', 'state-read', 'state-write', 'workspace-diff'],
      })
    ).token;
    const revClient = createCoordClient({
      endpoint: host.descriptor.endpoint,
      transport: host.descriptor.transport,
      token: revToken,
    });
    const siblingDiff = await revClient.call<{ stat: string; untracked: string[] }>('workspace.diff', {
      participantId: a1.id,
    });
    assert.ok(siblingDiff.stat.includes('feature.txt') || siblingDiff.untracked.includes('feature.txt'));

    // 3. P10 Run Store optimistic CAS race
    const claim1 = await revClient.call<{ version: number }>('state.put', {
      key: 'claim:task-1',
      value: { owner: 'rev' },
      expectedVersion: 0,
    });
    assert.equal(claim1.version, 1);
    await assert.rejects(
      () =>
        revClient.call('state.put', {
          key: 'claim:task-1',
          value: { owner: 'other' },
          expectedVersion: 0,
        }),
      (err: unknown) => err instanceof CoordError && err.code === 'VERSION_CONFLICT',
    );

    // 4. Shared Channel post + read across peers
    const chAddr = channelAddress('council-room');
    await revClient.call('messages.send', {
      to: chAddr,
      kind: 'notice',
      body: 'Shared round 1 thesis',
      idempotencyKey: 'msg-ch-1',
    });
    await revClient.call('messages.send', {
      to: chAddr,
      kind: 'notice',
      body: 'Shared round 1 thesis',
      idempotencyKey: 'msg-ch-1',
    });
    const coordClient = createCoordClient({
      endpoint: host.descriptor.endpoint,
      transport: host.descriptor.transport,
      token: host.token,
    });
    const channelInbox = await coordClient.call<Array<{ id: string; body: string }>>('messages.inbox', {
      to: chAddr,
      rootId: run.id,
    });
    assert.equal(channelInbox.length, 1);
    assert.equal(channelInbox[0]?.body, 'Shared round 1 thesis');

    // 5. Declarative dependsOn failure cascade + multi-subject barrier quorum
    const c1 = await service.participants.spawn({
      profileId: 'worker',
      cwd: repo,
      rootId: run.id,
      role: 'child-1',
      brief: 'Child 1',
      caps: { maxConcurrent: 1 },
    });
    const c2 = await service.participants.spawn({
      profileId: 'worker',
      cwd: repo,
      rootId: run.id,
      role: 'child-2',
      brief: 'Child 2 blocked on child-1',
      dependsOn: [c1.id],
      onDepFailure: 'cancel',
    });
    const cFailed = await service.participants.spawn({
      profileId: 'worker',
      cwd: repo,
      rootId: run.id,
      role: 'child-failed',
      brief: 'Child failed on dependency',
      dependsOn: [c1.id],
    });
    assert.equal(c2.state, 'queued');
    assert.equal(cFailed.state, 'queued');
    await service.participants.cancel(c1.id, 'abort_parent');
    // Dependent c2 must auto-cancel when c1 fails/cancels!
    const settledC2 = await service.participants.get(c2.id);
    assert.equal(settledC2?.state, 'cancelled');
    // Default/fail dependency policy promotes the queued participant to failed.
    const settledCFailed = await service.participants.get(cFailed.id);
    assert.equal(settledCFailed?.state, 'failed');

    const barrierCursor = await service.journal.head();
    const b1 = await service.participants.spawn({
      profileId: 'worker',
      cwd: repo,
      rootId: run.id,
      role: 'b1',
      brief: 'B1',
    });
    const b2 = await service.participants.spawn({
      profileId: 'worker',
      cwd: repo,
      rootId: run.id,
      role: 'b2',
      brief: 'B2',
    });
    const quorumWait = await service.journal.wait({
      afterSeq: barrierCursor,
      rootId: run.id,
      types: ['participant.settled'],
      subjectIds: [b1.id, b2.id],
      mode: 'all',
      timeoutMs: 3000,
    });
    assert.equal(quorumWait.settled, true);
    assert.equal((await service.participants.get(b1.id))?.state, 'completed');
    assert.equal((await service.participants.get(b2.id))?.state, 'completed');

    // 6. Upgraded DAG Workflow (survives > retainEvents journal pruning via P10!), Swarm, Map-Reduce, Pair-Review
    const ports = portsFrom(service);
    const dag = await runWorkflow(ports, {
      cwd: repo,
      workflowId: 'dag-demo',
      steps: [
        { id: 'fetch-a', role: 'worker', profileId: 'worker', buildBrief: () => 'Fetch A' },
        { id: 'fetch-b', role: 'worker', profileId: 'worker', buildBrief: () => 'Fetch B' },
        {
          id: 'join',
          role: 'worker',
          profileId: 'worker',
          dependsOn: ['fetch-a', 'fetch-b'],
          buildBrief: (out) => `Combine ${out['fetch-a']} + ${out['fetch-b']}`,
        },
      ],
    });
    assert.ok(dag.stepResults['join']?.status === 'succeeded');
    // Prune journal far beyond retainEvents=5
    for (let i = 0; i < 20; i += 1) {
      await service.journal.append({ type: 'recipe.noise', rootId: dag.rootId, data: { i } });
    }
    const dagResumed = await runWorkflow(ports, {
      cwd: repo,
      workflowId: 'dag-demo',
      rootId: dag.rootId,
      steps: [
        { id: 'fetch-a', role: 'worker', profileId: 'worker', buildBrief: () => 'Fetch A' },
        { id: 'fetch-b', role: 'worker', profileId: 'worker', buildBrief: () => 'Fetch B' },
        {
          id: 'join',
          role: 'worker',
          profileId: 'worker',
          dependsOn: ['fetch-a', 'fetch-b'],
          buildBrief: () => 'Should resume from P10 state',
        },
      ],
    });
    assert.deepEqual([...dagResumed.resumedSteps].sort(), ['fetch-a', 'fetch-b', 'join']);

    const mr = await runMapReduce(ports, {
      cwd: repo,
      shards: [
        { id: 's1', brief: 'Shard 1' },
        { id: 's2', brief: 'Shard 2' },
      ],
      mapperCapabilities: ['implement'],
      reducerCapabilities: ['implement'],
      reducerBrief: (keys) => `Reduce ${keys.join(',')}`,
    });
    assert.equal(mr.reducer.state, 'completed');

    const pair = await runPairReview(ports, {
      cwd: repo,
      task: 'Pair feature',
      maxRounds: 2,
      integrateStrategy: 'discard',
    });
    assert.equal(pair.approved, true);
  } finally {
    await host.close();
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 1 hardening: session.deleted slot promotion, stream.lagged reconciliation, spawn rollback, hooks & runs.close cascade', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-w1-hardening-'));
  const stateDir = join(dir, 'state');
  const settledEvents: { id: string; source: string; state: string }[] = [];
  const hookEvents: string[] = [];

  const gateHolder: { resolve: (() => void) | null } = { resolve: null };
  const holdGate = (signal?: AbortSignal) =>
    new Promise<void>((resolve) => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      gateHolder.resolve = resolve;
      signal?.addEventListener('abort', () => resolve(), { once: true });
    });

  const adapter = defineAdapter({
    id: 'synth-w1',
    name: 'Synthetic Wave 1',
    tier: 'T1',
    probe: async () => ({
      installed: true,
      binary: 'synth-w1',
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
    models: async () => [{ id: 'm-w1', name: 'Wave 1' }],
    async *run(): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession() {
      return {
        nativeId: 'nat_w1',
        async *send(turn): AsyncIterable<AgentEvent> {
          if (turn.prompt.includes('HOLD_FOR_DELETE')) {
            await holdGate(turn.signal);
            if (turn.signal?.aborted) return;
          }
          yield { type: 'text.delta', text: 'done' };
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
  });

  const dirijen = await createDirijen({ stateDir, adapters: [adapter] });
  const service = createCoordService({
    path: coordDbPath(stateDir),
    dirijen,
    stateDir,
    settleDelayMs: 20,
    hooks: {
      beforeSpawn: async ({ input }) => {
        if (input.brief?.includes('REJECT_AFTER_CREATE')) {
          return undefined;
        }
        return undefined;
      },
      afterSpawn: async ({ participant }) => {
        if (participant.meta?.['failAfterSpawn'] === true) {
          throw new Error('simulated afterSpawn failure');
        }
      },
      onSettled: async ({ participant, source }) => {
        settledEvents.push({ id: participant.id, source, state: participant.state });
      },
      beforeRunCreate: async () => {
        hookEvents.push('beforeRunCreate');
        return undefined;
      },
      afterRunCreate: async ({ run }) => {
        hookEvents.push(`afterRunCreate:${run.id}`);
      },
      onRunClosed: async ({ run }) => {
        hookEvents.push(`onRunClosed:${run.id}:${run.state}`);
      },
      beforeStateWrite: async ({ key }) => {
        hookEvents.push(`beforeStateWrite:${key}`);
        return undefined;
      },
      afterStateWrite: async ({ entry }) => {
        hookEvents.push(`afterStateWrite:${entry.key}:v${entry.version}`);
      },
    },
  });

  try {
    await service.catalog.upsert({
      id: 'w1-worker',
      title: 'W1 Worker',
      adapterId: 'synth-w1',
      model: 'm-w1',
      costTier: 'standard',
      capabilities: ['implement'],
      goodFor: 'Wave 1 test',
      priority: 1,
      enabled: true,
    });

    // 1. A post-commit spawn failure retains its participant/session evidence in a terminal state.
    const run = await service.runs.create({ cwd: dir, kind: 'workflow', title: 'Wave 1 Test' });
    const coord = await service.participants.get(run.id);
    assert.ok(coord !== null);
    const rootLease = await service.authority.issue({
      subjectId: coord.id,
      kind: 'coordinator',
      rootId: run.id,
      depth: 0,
    });
    const sessionsBefore = (await dirijen.sessions.list()).length;
    await assert.rejects(
      () =>
        service.participants.spawn(
          {
            profileId: 'w1-worker',
            cwd: dir,
            role: 'worker',
            rootId: run.id,
            parentId: coord.id,
            brief: 'Should roll back session',
            meta: { failAfterSpawn: true },
          },
          rootLease.claims,
        ),
      /simulated afterSpawn failure/,
    );
    const sessionsAfter = (await dirijen.sessions.list()).length;
    assert.equal(sessionsAfter, sessionsBefore + 1);
    const failedSpawn = (await service.participants.list({ rootId: run.id })).find(
      (participant) => participant.error === 'simulated afterSpawn failure',
    );
    assert.ok(failedSpawn);
    assert.equal(failedSpawn.state, 'failed');
    assert.ok(failedSpawn.sessionId !== null);
    assert.equal((await dirijen.sessions.get(failedSpawn.sessionId)).id, failedSpawn.sessionId);

    // 2. Deleting a busy session externally frees maxConcurrent=1 slot and promotes queued sibling
    const p1 = await service.participants.spawn(
      {
        profileId: 'w1-worker',
        cwd: dir,
        role: 'worker',
        name: 'holder',
        rootId: run.id,
        parentId: coord.id,
        brief: 'HOLD_FOR_DELETE',
        caps: { maxConcurrent: 1 },
      },
      rootLease.claims,
    );
    const p2 = await service.participants.spawn(
      {
        profileId: 'w1-worker',
        cwd: dir,
        role: 'worker',
        name: 'queued-next',
        rootId: run.id,
        parentId: coord.id,
        brief: 'Run after p1 session deleted',
        caps: { maxConcurrent: 1 },
      },
      rootLease.claims,
    );
    assert.equal(p2.state, 'queued');

    assert.ok(p1.sessionId !== null);
    await dirijen.sessions.delete(p1.sessionId);
    gateHolder.resolve?.();

    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const latest1 = await service.participants.get(p1.id);
      const latest2 = await service.participants.get(p2.id);
      if (latest1?.state === 'failed' && latest2?.state === 'completed') break;
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal((await service.participants.get(p1.id))?.state, 'failed');
    assert.equal((await service.participants.get(p2.id))?.state, 'completed');

    // 3. cancel() and onDepFailure fire hooks.onSettled
    const blocker = await service.participants.spawn(
      {
        profileId: 'w1-worker',
        cwd: dir,
        role: 'worker',
        name: 'blocker',
        rootId: run.id,
        parentId: coord.id,
        deferPrompt: true,
      },
      rootLease.claims,
    );
    const depChild = await service.participants.spawn(
      {
        profileId: 'w1-worker',
        cwd: dir,
        role: 'worker',
        name: 'dependent',
        rootId: run.id,
        parentId: coord.id,
        dependsOn: [blocker.id],
        onDepFailure: 'cancel',
        brief: 'Needs blocker',
      },
      rootLease.claims,
    );
    assert.equal(depChild.state, 'queued');
    await service.participants.cancel(blocker.id, 'aborted_by_test');
    const depAfter = await service.participants.get(depChild.id);
    assert.equal(depAfter?.state, 'cancelled');
    assert.ok(settledEvents.some((e) => e.id === blocker.id && e.source === 'cancel'));
    assert.ok(settledEvents.some((e) => e.id === depChild.id && e.source === 'cancel'));

    // 4. State hooks and runs.close('cancelled') cascade-cancel active waiting/queued children
    await service.state.put(run.id, 'plan.step', { step: 1 }, { updatedBy: coord.id });
    assert.ok(hookEvents.includes('beforeRunCreate'));
    assert.ok(hookEvents.includes(`afterRunCreate:${run.id}`));
    assert.ok(hookEvents.includes('beforeStateWrite:plan.step'));
    assert.ok(hookEvents.includes('afterStateWrite:plan.step:v1'));

    const survivor = await service.participants.spawn(
      {
        profileId: 'w1-worker',
        cwd: dir,
        role: 'worker',
        name: 'survivor',
        rootId: run.id,
        parentId: coord.id,
        deferPrompt: true,
      },
      rootLease.claims,
    );
    const closedRun = await service.runs.close(run.id, 'cancelled', { reason: 'operator_stopped' });
    assert.equal(closedRun.state, 'cancelled');
    assert.equal((await service.participants.get(survivor.id))?.state, 'cancelled');
    assert.ok(hookEvents.includes(`onRunClosed:${run.id}:cancelled`));
  } finally {
    gateHolder.resolve?.();
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Wave 1 hardening: stream.lagged reconciles already-idle participants via mock Dirijen stream', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-w1-lag-'));
  const dirijenEvents: ((item: import('@dirijen/protocol').StreamItem) => void)[] = [];
  let sessionState: 'working' | 'idle' = 'working';

  const mockDirijen = {
    adapters: {
      list: async () => [
        {
          id: 'mock',
          name: 'Mock',
          tier: 'T1',
          installed: true,
          probe: { installed: true, binary: 'mock', version: '1.0.0', auth: { state: 'unknown' } },
          source: 'user',
          capabilities: { streaming: true, resume: true },
          auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
          models: [{ id: 'm-1', name: 'm-1' }],
        },
      ],
    },
    sessions: {
      create: async () => ({ id: 'ses_lag_1', cwd: dir, state: 'idle', pendingAttention: [] }),
      get: async () => ({ id: 'ses_lag_1', cwd: dir, state: sessionState, pendingAttention: [] }),
      prompt: async () => ({}),
      interrupt: async () => {},
      close: async () => {},
      delete: async () => {},
      recall: async () => ({ markdown: 'Recovered from lag' }),
    },
    attention: {
      list: async () => [],
      answer: async () => 'accepted',
    },
    events: {
      subscribe: async function* () {
        while (true) {
          const item = await new Promise<import('@dirijen/protocol').StreamItem>((resolve) => {
            dirijenEvents.push(resolve);
          });
          yield item;
        }
      },
    },
  } as unknown as import('@dirijen/protocol').Dirijen;

  const service = createCoordService({
    path: coordDbPath(dir),
    dirijen: mockDirijen,
    stateDir: dir,
    settleDelayMs: 15,
  });

  try {
    await service.catalog.upsert({
      id: 'lag-worker',
      title: 'Lag Worker',
      adapterId: 'mock',
      model: 'm-1',
      costTier: 'standard',
      capabilities: ['implement'],
      goodFor: 'Lag test',
      priority: 1,
      enabled: true,
    });
    const p = await service.participants.spawn({
      profileId: 'lag-worker',
      cwd: dir,
      role: 'worker',
      brief: 'Miss turn.completed then recover via stream.lagged',
    });
    assert.equal(p.state, 'running');

    // Simulate turn finishing silently while turn.completed was dropped due to stream lag
    sessionState = 'idle';
    await new Promise((r) => setTimeout(r, 15));
    dirijenEvents.shift()?.({
      seq: 10,
      at: Date.now(),
      stream: 'runtime',
      sessionId: null,
      event: { type: 'stream.lagged', fromSeq: 2, toSeq: 9, missed: 7 },
    });

    const deadline = Date.now() + 2000;
    while (Date.now() < deadline) {
      if ((await service.participants.get(p.id))?.state === 'completed') break;
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal((await service.participants.get(p.id))?.state, 'completed');
  } finally {
    await service.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('host ownership: live daemon blocks secondary daemon/web without clobbering discovery files', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-host-owner-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stateDir = join(dir, 'state');
  const serviceA = createCoordService({ path: ':memory:', stateDir, cwd: dir });
  const serviceB = createCoordService({ path: ':memory:', stateDir, cwd: dir });
  t.after(async () => {
    await serviceA.close();
    await serviceB.close();
  });
  const host = await startCoordHost({ service: serviceA, stateDir, mode: 'daemon', cwd: dir });
  try {
    const descriptorBefore = readFileSync(coordHostPath(stateDir), 'utf8');
    const tokenBefore = readFileSync(coordTokenPath(stateDir), 'utf8');
    const lockBefore = readFileSync(coordHostLockPath(stateDir), 'utf8');

    await assert.rejects(
      () => startCoordHost({ service: serviceB, stateDir, mode: 'daemon', cwd: dir }),
      (error: unknown) => {
        assert.ok(error instanceof CoordHostConflictError);
        assert.equal(error.code, 'INVALID_STATE');
        assert.equal(error.requesterMode, 'daemon');
        assert.equal(error.action, 'reuse_existing_host');
        assert.equal(error.policy, 'reuse_existing');
        assert.equal(error.reason, 'live_host');
        assert.equal(error.owner?.pid, process.pid);
        assert.equal(error.owner?.mode, 'daemon');
        assert.match(error.message, /already running/);
        assert.match(error.message, /daemon --stop/);
        return true;
      },
    );
    await assert.rejects(
      () => startCoordHost({ service: serviceB, stateDir, mode: 'web', cwd: dir }),
      (error: unknown) => {
        assert.ok(error instanceof CoordHostConflictError);
        assert.equal(error.requesterMode, 'web');
        assert.equal(error.action, 'stop_existing_host');
        assert.equal(error.policy, 'fail_closed');
        assert.equal(error.reason, 'live_host');
        assert.equal(error.owner?.mode, 'daemon');
        assert.match(error.message, /daemon --stop/);
        assert.match(error.hint, /dirijen agent daemon --stop/);
        return true;
      },
    );

    assert.equal(readFileSync(coordHostPath(stateDir), 'utf8'), descriptorBefore);
    assert.equal(readFileSync(coordTokenPath(stateDir), 'utf8'), tokenBefore);
    assert.equal(readFileSync(coordHostLockPath(stateDir), 'utf8'), lockBefore);
    assert.equal(await pingCoordHost(stateDir), true);
  } finally {
    await host.close();
  }
  assert.equal(readCoordHostDescriptor(stateDir), null);
  assert.equal(readCoordToken(stateDir), null);
  assert.equal(readCoordHostLockOwner(stateDir), null);
  assert.equal(existsSync(coordHostPath(stateDir)), false);
  assert.equal(existsSync(coordTokenPath(stateDir)), false);
  assert.equal(existsSync(coordHostLockPath(stateDir)), false);
});

test('host ownership: stale lock/descriptor recovery, corrupt lock recovery, and foreign descriptor preservation', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-host-stale-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const deadPid = 2_147_483_646;
  const stateDir = join(dir, 'state');
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(
    coordHostLockPath(stateDir),
    `${JSON.stringify({ version: 1, pid: deadPid, token: 'stale-lock', mode: 'daemon', startedAt: 1 })}\n`,
  );
  writeFileSync(
    coordHostPath(stateDir),
    `${JSON.stringify({
      version: 1,
      pid: deadPid,
      mode: 'daemon',
      transport: 'unix',
      endpoint: '/tmp/stale.sock',
      startedAt: 1,
    })}\n`,
  );
  writeFileSync(coordTokenPath(stateDir), 'stale-token\n');

  const service = createCoordService({ path: ':memory:', stateDir, cwd: dir });
  try {
    const host = await startCoordHost({
      service,
      stateDir,
      mode: 'daemon',
      cwd: dir,
      lockRetryMs: 5,
      lockWaitMs: 50,
    });
    try {
      assert.equal(readCoordHostDescriptor(stateDir)?.pid, process.pid);
      assert.notEqual(readCoordToken(stateDir), 'stale-token');
      assert.equal(readCoordHostLockOwner(stateDir)?.pid, process.pid);
      assert.equal(await pingCoordHost(stateDir), true);
    } finally {
      await host.close();
    }
    assert.equal(readCoordHostDescriptor(stateDir), null);
    assert.equal(readCoordHostLockOwner(stateDir), null);

    // A torn/corrupt lock is recovered after a second observation, never clobbering a live host.
    writeFileSync(coordHostLockPath(stateDir), 'not-json');
    const host2 = await startCoordHost({
      service,
      stateDir,
      mode: 'daemon',
      cwd: dir,
      lockRetryMs: 5,
      lockWaitMs: 100,
    });
    assert.equal(readCoordHostLockOwner(stateDir)?.pid, process.pid);
    await host2.close();

    // A live lock holder that is still starting is not stolen; conflict is typed.
    writeFileSync(
      coordHostLockPath(stateDir),
      `${JSON.stringify({ version: 1, pid: process.pid, token: 'live-lock', mode: 'daemon', startedAt: 1 })}\n`,
    );
    await assert.rejects(
      () =>
        startCoordHost({
          service,
          stateDir,
          mode: 'web',
          cwd: dir,
          lockRetryMs: 5,
          lockWaitMs: 20,
        }),
      (error: unknown) => {
        assert.ok(error instanceof CoordHostConflictError);
        assert.equal(error.reason, 'host_starting');
        assert.equal(error.action, 'stop_existing_host');
        return true;
      },
    );
    assert.match(readFileSync(coordHostLockPath(stateDir), 'utf8'), /live-lock/);

    // Close only removes files it owns: a foreign descriptor/token survives.
    rmSync(coordHostLockPath(stateDir), { force: true });
    const host3 = await startCoordHost({
      service,
      stateDir,
      mode: 'daemon',
      cwd: dir,
      lockRetryMs: 5,
    });
    const foreignDescriptor = {
      ...host3.descriptor,
      pid: process.pid + 1,
      startedAt: host3.descriptor.startedAt + 1,
    };
    writeFileSync(coordHostPath(stateDir), `${JSON.stringify(foreignDescriptor)}\n`);
    writeFileSync(coordTokenPath(stateDir), 'foreign-token\n');
    await host3.close();
    assert.equal(readCoordHostDescriptor(stateDir)?.pid, process.pid + 1);
    assert.equal(readCoordToken(stateDir), 'foreign-token');
    assert.equal(readCoordHostLockOwner(stateDir), null);
  } finally {
    await service.close();
  }
});

test('host conflict policy fails closed for daemon on unresponsive_host and host_starting', () => {
  for (const reason of ['unresponsive_host', 'host_starting'] as const) {
    const err = new CoordHostConflictError({
      requesterMode: 'daemon',
      reason,
      owner: null,
      lockOwner: { version: 1, pid: 1234, token: 't', mode: 'web', startedAt: 1 },
    });
    assert.equal(err.action, 'stop_existing_host');
    assert.equal(err.policy, 'fail_closed');
  }
});
