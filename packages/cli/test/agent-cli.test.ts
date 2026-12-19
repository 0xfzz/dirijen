import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import {
  coordDbPath,
  createCoordService,
  newParticipantId,
  participantAddress,
  readCoordHostDescriptor,
  readCoordToken,
} from '@dirijen/coordination';

const CLI_ENTRY = new URL('../src/cli.ts', import.meta.url).pathname;

interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

function runCli(args: readonly string[], opts: { cwd: string; env?: NodeJS.ProcessEnv }): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], {
      cwd: opts.cwd,
      env: opts.env ?? process.env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }));
  });
}

function withoutAgentEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy = { ...env };
  delete copy['DIRIJEN_AGENT_ENDPOINT'];
  delete copy['DIRIJEN_AGENT_TOKEN'];
  delete copy['DIRIJEN_AGENT_ID'];
  delete copy['DIRIJEN_AGENT_ROOT'];
  delete copy['DIRIJEN_AGENT_PARENT'];
  delete copy['DIRIJEN_AGENT_ROLE'];
  return copy;
}

async function waitForHost(stateDir: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (readCoordHostDescriptor(stateDir) !== null && readCoordToken(stateDir) !== null) return;
    await new Promise<void>((done) => {
      setTimeout(done, 20);
    });
  }
  throw new Error('daemon did not write coord-host.json/coord.token in time');
}

test('CLI: coordinator daemon + participant ask --wait + coordinator wait/reply across processes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-agent-cli-'));
  const stateDir = join(dir, 'state');
  const baseEnv = withoutAgentEnv(process.env);
  let daemon: ChildProcess | null = null;
  try {
    daemon = spawn(process.execPath, [CLI_ENTRY, 'agent', '--state-dir', stateDir, 'daemon'], {
      cwd: dir,
      env: baseEnv,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let daemonErr = '';
    daemon.stderr?.setEncoding('utf8');
    daemon.stderr?.on('data', (chunk: string) => {
      daemonErr += chunk;
    });
    await waitForHost(stateDir);
    const descriptor = readCoordHostDescriptor(stateDir);
    const token = readCoordToken(stateDir);
    assert.ok(descriptor !== null && token !== null);

    const service = createCoordService({ path: coordDbPath(stateDir) });
    let childToken = '';
    let childAddress = '';
    try {
      const coordinator = service.store.findCoordinator();
      assert.ok(coordinator !== null);
      const childId = newParticipantId();
      const ts = Date.now();
      const child = {
        id: childId,
        address: participantAddress(childId),
        rootId: coordinator.rootId,
        parentId: coordinator.id,
        depth: 1,
        role: 'implementer',
        sessionId: null,
        adapterId: null,
        model: null,
        cwd: dir,
        state: 'running' as const,
        turnCount: 0,
        createdAt: ts,
        updatedAt: ts,
      };
      service.store.putParticipant(child);
      const issued = await service.authority.issue({
        subjectId: child.id,
        kind: 'participant',
        rootId: coordinator.rootId,
        parentId: coordinator.id,
        depth: 1,
      });
      childToken = issued.token;
      childAddress = child.address;
    } finally {
      await service.close();
    }

    const childEnv = {
      ...baseEnv,
      DIRIJEN_AGENT_ENDPOINT: descriptor.endpoint,
      DIRIJEN_AGENT_TOKEN: childToken,
      DIRIJEN_AGENT_ID: childAddress,
    };
    const askPromise = runCli(
      ['agent', 'ask', 'Which cursor format?', '--options', 'opaque,signed', '--timeout', '10'],
      {
        cwd: dir,
        env: childEnv,
      },
    );

    const waited = await runCli(
      [
        'agent',
        '--state-dir',
        stateDir,
        'wait',
        '--after-seq',
        '0',
        '--types',
        'message.question',
        '--timeout',
        '10',
        '--json',
      ],
      { cwd: dir, env: baseEnv },
    );
    assert.equal(waited.code, 0, waited.stderr);
    const parsedWait = JSON.parse(waited.stdout) as {
      settled: boolean;
      events: Array<{ data: { messageId?: string; question?: string } }>;
    };
    assert.equal(parsedWait.settled, true);
    const messageId = parsedWait.events[0]?.data.messageId;
    assert.ok(messageId !== undefined);
    assert.equal(parsedWait.events[0]?.data.question, 'Which cursor format?');

    const replied = await runCli(
      [
        'agent',
        '--state-dir',
        stateDir,
        'reply',
        messageId,
        '--answer',
        'opaque',
        '--detail',
        'Cursors contain only public ids.',
      ],
      { cwd: dir, env: baseEnv },
    );
    assert.equal(replied.code, 0, replied.stderr);

    const askResult = await askPromise;
    assert.equal(askResult.code, 0, askResult.stderr);
    assert.match(askResult.stdout, /ANSWER: opaque/);
    assert.match(askResult.stdout, /DETAIL: Cursors contain only public ids\./);

    const status = await runCli(['agent', '--state-dir', stateDir, 'status', '--json'], {
      cwd: dir,
      env: baseEnv,
    });
    assert.equal(status.code, 0, status.stderr);
    const parsedStatus = JSON.parse(status.stdout) as {
      participants: Array<{ address: string }>;
    };
    assert.ok(parsedStatus.participants.some((p) => p.address === childAddress));

    const stopped = await runCli(['agent', '--state-dir', stateDir, 'daemon', '--stop', '--json'], {
      cwd: dir,
      env: baseEnv,
    });
    assert.equal(stopped.code, 0, stopped.stderr);
    await new Promise<void>((done) => {
      if (daemon === null || daemon.exitCode !== null) return done();
      daemon.once('exit', () => done());
      setTimeout(done, 1000);
    });
    assert.ok(daemonErr.length === 0 || !daemonErr.includes('error'), daemonErr);
  } finally {
    if (daemon !== null && daemon.exitCode === null) daemon.kill('SIGTERM');
    await rm(dir, { recursive: true, force: true });
  }
});

test('CLI: agent guide detects coordinator vs participant from DIRIJEN_AGENT_PARENT/ROLE', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-agent-guide-'));
  try {
    const baseEnv = withoutAgentEnv(process.env);
    const originCoord = await runCli(['agent', 'guide'], {
      cwd: dir,
      env: {
        ...baseEnv,
        DIRIJEN_AGENT_ID: 'coord_1',
        DIRIJEN_AGENT_ROOT: 'coord_1',
        DIRIJEN_AGENT_ROLE: 'coordinator',
      },
    });
    assert.equal(originCoord.code, 0, originCoord.stderr);
    assert.match(originCoord.stdout, /^role: coordinator/m);
    assert.match(originCoord.stdout, /<dirijen_coordination_mentions>/);

    const participant = await runCli(['agent', 'guide'], {
      cwd: dir,
      env: {
        ...baseEnv,
        DIRIJEN_AGENT_ID: 'part_1',
        DIRIJEN_AGENT_ROOT: 'coord_1',
        DIRIJEN_AGENT_PARENT: 'coord_1',
        DIRIJEN_AGENT_ROLE: 'researcher',
      },
    });
    assert.equal(participant.code, 0, participant.stderr);
    assert.match(participant.stdout, /^role: participant/m);
    assert.doesNotMatch(participant.stdout, /<dirijen_coordination_mentions>/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('CLI: plain status and inbox print pending escalation options and exact reply hints', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-agent-cli-hints-'));
  const stateDir = join(dir, 'state');
  const baseEnv = withoutAgentEnv(process.env);
  let daemon: ChildProcess | null = null;
  try {
    daemon = spawn(process.execPath, [CLI_ENTRY, 'agent', '--state-dir', stateDir, 'daemon'], {
      cwd: dir,
      env: baseEnv,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    await waitForHost(stateDir);
    const service = createCoordService({ path: coordDbPath(stateDir) });
    let messageId = '';
    try {
      const coordinator = service.store.findCoordinator();
      assert.ok(coordinator !== null);
      const childId = newParticipantId();
      const ts = Date.now();
      const child = {
        id: childId,
        address: participantAddress(childId),
        rootId: coordinator.rootId,
        parentId: coordinator.id,
        depth: 1,
        role: 'implementer',
        sessionId: null,
        adapterId: null,
        model: null,
        cwd: dir,
        state: 'blocked' as const,
        turnCount: 1,
        createdAt: ts,
        updatedAt: ts,
      };
      service.store.putParticipant(child);
      const message = await service.mailbox.send({
        from: child.address,
        to: coordinator.address,
        rootId: coordinator.rootId,
        kind: 'escalation',
        body: 'Run the deployment script?',
        options: ['allow:Allow once', 'deny:Deny'],
        meta: { attentionKind: 'permission', delegatedAllowed: true },
      });
      messageId = message.id;
    } finally {
      await service.close();
    }

    const status = await runCli(['agent', '--state-dir', stateDir, 'status'], {
      cwd: dir,
      env: baseEnv,
    });
    assert.equal(status.code, 0, status.stderr);
    assert.match(status.stdout, new RegExp(messageId));
    assert.match(status.stdout, /options: allow: Allow once, deny: Deny/);
    assert.match(
      status.stdout,
      new RegExp(`reply: dirijen agent reply ${messageId} --option <allow\\|deny>`),
    );

    const inbox = await runCli(['agent', '--state-dir', stateDir, 'inbox', '--unread'], {
      cwd: dir,
      env: baseEnv,
    });
    assert.equal(inbox.code, 0, inbox.stderr);
    assert.match(inbox.stdout, new RegExp(messageId));
    assert.match(inbox.stdout, /options: allow: Allow once, deny: Deny/);
    assert.match(inbox.stdout, new RegExp(`reply: dirijen agent reply ${messageId} --option <allow\\|deny>`));

    await runCli(['agent', '--state-dir', stateDir, 'daemon', '--stop', '--json'], {
      cwd: dir,
      env: baseEnv,
    });
  } finally {
    if (daemon !== null && daemon.exitCode === null) daemon.kill('SIGTERM');
    await rm(dir, { recursive: true, force: true });
  }
});

test('CLI: spawn --wait returns pending ask details and exact reply command when interrupted by escalation', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-agent-cli-spawn-wait-'));
  const stateDir = join(dir, 'state');
  const baseEnv = withoutAgentEnv(process.env);
  const protocolAdapter = pathToFileURL(
    new URL('../../protocol/src/adapter.ts', import.meta.url).pathname,
  ).href;
  const adapterPath = join(dir, 'synth-spawn-adapter.ts');
  await writeFile(
    adapterPath,
    `import { defineAdapter } from '${protocolAdapter}';
export default () => defineAdapter({
  id: 'synth-spawn',
  name: 'Synthetic Spawn',
  tier: 'T1',
  probe: async () => ({ installed: true, binary: 'synth-spawn', version: '1.0.0', auth: { state: 'unknown' } }),
  capabilities: { streaming: true, resume: true },
  attention: { structured: true, kinds: ['permission'], outcomes: ['selected'], persistence: 'none', policyBinding: false, policyIntercept: false },
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  models: async () => [{ id: 'm-spawn', name: 'Spawn Model' }],
  async *run() { yield { type: 'turn.completed', stopReason: 'end_turn' }; },
  async openSession() {
    return {
      nativeId: 'nat_spawn',
      async *send(turn) {
        if (turn.attention.onRequest) {
          await turn.attention.onRequest({
            kind: 'permission',
            behaviour: 'blocking',
            title: 'Run the deployment?',
            options: [
              { id: 'allow', kind: 'allow_once', label: 'Allow once' },
              { id: 'deny', kind: 'reject_once', label: 'Deny' },
            ],
            canDefer: false,
          });
        }
        yield { type: 'turn.completed', stopReason: 'end_turn' };
      },
      async close() {},
    };
  },
});
`,
  );
  let daemon: ChildProcess | null = null;
  try {
    daemon = spawn(
      process.execPath,
      [CLI_ENTRY, 'agent', '--state-dir', stateDir, '--adapter', adapterPath, 'daemon'],
      { cwd: dir, env: baseEnv, stdio: ['ignore', 'ignore', 'pipe'] },
    );
    await waitForHost(stateDir);
    const service = createCoordService({ path: coordDbPath(stateDir) });
    try {
      await service.catalog.upsert({
        id: 'spawn-worker',
        title: 'Spawn Worker',
        adapterId: 'synth-spawn',
        model: 'm-spawn',
        costTier: 'standard',
        capabilities: ['implement'],
        goodFor: 'Spawn wait tests',
        priority: 1,
        enabled: true,
      });
    } finally {
      await service.close();
    }

    const spawned = await runCli(
      [
        'agent',
        '--state-dir',
        stateDir,
        'spawn',
        '--profile',
        'spawn-worker',
        '--role',
        'worker',
        '--task',
        'Please request permission',
        '--wait',
        '--json',
      ],
      { cwd: dir, env: baseEnv },
    );
    assert.equal(spawned.code, 0, spawned.stderr);
    const parsed = JSON.parse(spawned.stdout) as {
      pendingAsk?: {
        messageId: string;
        kind: string;
        options?: string[];
        replyCommand: string;
      };
    };
    assert.ok(parsed.pendingAsk !== undefined, spawned.stdout);
    assert.equal(parsed.pendingAsk.kind, 'escalation');
    assert.deepEqual(parsed.pendingAsk.options, ['allow: Allow once', 'deny: Deny']);
    assert.match(parsed.pendingAsk.replyCommand, /--option <allow\|deny>/);
    assert.match(parsed.pendingAsk.replyCommand, new RegExp(parsed.pendingAsk.messageId));

    await runCli(['agent', '--state-dir', stateDir, 'daemon', '--stop', '--json'], {
      cwd: dir,
      env: baseEnv,
    });
  } finally {
    if (daemon !== null && daemon.exitCode === null) daemon.kill('SIGTERM');
    await rm(dir, { recursive: true, force: true });
  }
});

test('CLI: run, state CAS, channel post/read, and event emit round-trip', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-agent-cli-prims-'));
  const stateDir = join(dir, 'state');
  const baseEnv = withoutAgentEnv(process.env);
  let daemon: ChildProcess | null = null;
  try {
    daemon = spawn(process.execPath, [CLI_ENTRY, 'agent', '--state-dir', stateDir, 'daemon'], {
      cwd: dir,
      env: baseEnv,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    await waitForHost(stateDir);

    const createdRun = await runCli(
      [
        'agent',
        '--state-dir',
        stateDir,
        'run',
        'create',
        '--cwd',
        dir,
        '--run-kind',
        'council',
        '--title',
        'CLI Council',
        '--json',
      ],
      { cwd: dir, env: baseEnv },
    );
    assert.equal(createdRun.code, 0, createdRun.stderr);
    const runObj = JSON.parse(createdRun.stdout) as { id: string; kind?: string; state: string };
    assert.equal(runObj.kind, 'council');
    assert.equal(runObj.state, 'active');

    const cas1 = await runCli(
      [
        'agent',
        '--state-dir',
        stateDir,
        'state',
        'cas',
        'task-1',
        '--root',
        runObj.id,
        '--create',
        '--value',
        '{"owner":"cli"}',
        '--json',
      ],
      { cwd: dir, env: baseEnv },
    );
    assert.equal(cas1.code, 0, cas1.stderr);
    const cas2 = await runCli(
      [
        'agent',
        '--state-dir',
        stateDir,
        'state',
        'cas',
        'task-1',
        '--root',
        runObj.id,
        '--create',
        '--value',
        '{"owner":"other"}',
        '--json',
      ],
      { cwd: dir, env: baseEnv },
    );
    assert.equal(cas2.code, 5);

    const post = await runCli(
      ['agent', '--state-dir', stateDir, 'channel', 'post', 'council-room', 'Hello council', '--json'],
      { cwd: dir, env: { ...baseEnv, DIRIJEN_AGENT_ROOT: runObj.id } },
    );
    assert.equal(post.code, 0, post.stderr);
    const readCh = await runCli(
      ['agent', '--state-dir', stateDir, 'channel', 'read', 'council-room', '--json'],
      { cwd: dir, env: { ...baseEnv, DIRIJEN_AGENT_ROOT: runObj.id } },
    );
    assert.equal(readCh.code, 0, readCh.stderr);
    const msgs = JSON.parse(readCh.stdout) as Array<{ body: string }>;
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0]?.body, 'Hello council');

    const emitted = await runCli(
      [
        'agent',
        '--state-dir',
        stateDir,
        'event',
        'emit',
        'recipe.step.done',
        '--root',
        runObj.id,
        '--data',
        '{"step":1}',
        '--json',
      ],
      { cwd: dir, env: baseEnv },
    );
    assert.equal(emitted.code, 0, emitted.stderr);

    const closed = await runCli(
      ['agent', '--state-dir', stateDir, 'run', 'close', runObj.id, '--state', 'completed', '--json'],
      { cwd: dir, env: baseEnv },
    );
    assert.equal(closed.code, 0, closed.stderr);
    assert.equal(JSON.parse(closed.stdout).state, 'completed');

    await runCli(['agent', '--state-dir', stateDir, 'daemon', '--stop', '--json'], {
      cwd: dir,
      env: baseEnv,
    });
  } finally {
    if (daemon !== null && daemon.exitCode === null) daemon.kill('SIGTERM');
    await rm(dir, { recursive: true, force: true });
  }
});
