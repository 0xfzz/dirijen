import assert from 'node:assert/strict';
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  coordDbPath,
  createCoordService,
  type Participant,
  readCoordHostDescriptor,
  readCoordToken,
} from '@dirijen/coordination';

const CLI_ENTRY = new URL('../src/cli.ts', import.meta.url).pathname;

interface CliResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

function runCli(
  args: readonly string[],
  opts: { readonly cwd: string; readonly env?: NodeJS.ProcessEnv },
): Promise<CliResult> {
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
  return copy;
}

async function waitForHost(stateDir: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (readCoordHostDescriptor(stateDir) !== null && readCoordToken(stateDir) !== null) return;
    await new Promise<void>((done) => {
      setTimeout(done, 25);
    });
  }
  throw new Error('daemon did not write coord-host.json/coord.token in time');
}

test('CLI E2E: catalog, spawn guardrails (exit 2/4), attach, peer messaging, progress/report, and daemon stop', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-agent-e2e-'));
  const stateDir = join(dir, 'state');
  const baseEnv = withoutAgentEnv(process.env);

  const daemonProc: ChildProcess = spawn(
    process.execPath,
    [CLI_ENTRY, 'agent', '--state-dir', stateDir, 'daemon'],
    { cwd: dir, env: baseEnv, stdio: ['ignore', 'pipe', 'pipe'] },
  );

  try {
    await waitForHost(stateDir);
    const descriptor = readCoordHostDescriptor(stateDir);
    assert.ok(descriptor !== null);

    // 1. Configure catalog profiles via CLI
    const setEcon = await runCli(
      [
        'agent',
        '--state-dir',
        stateDir,
        'catalog',
        'set',
        'fast-scout',
        '--adapter',
        'synth-a',
        '--model',
        'm-fast',
        '--cost',
        'economy',
        '--capabilities',
        'explore,search',
        '--good-for',
        'Fast repo exploration',
        '--json',
      ],
      { cwd: dir, env: baseEnv },
    );
    assert.equal(setEcon.code, 0, setEcon.stderr);

    const setFrontier = await runCli(
      [
        'agent',
        '--state-dir',
        stateDir,
        'catalog',
        'set',
        'deep-arch',
        '--adapter',
        'synth-a',
        '--model',
        'm-frontier',
        '--cost',
        'frontier',
        '--capabilities',
        'architecture',
        '--good-for',
        'Deep architecture review',
        '--json',
      ],
      { cwd: dir, env: baseEnv },
    );
    assert.equal(setFrontier.code, 0, setFrontier.stderr);

    // 2. Query catalog --all -> lists fast-scout (economy) before deep-arch (frontier)
    const listRes = await runCli(['agent', '--state-dir', stateDir, 'catalog', '--all', '--json'], {
      cwd: dir,
      env: baseEnv,
    });
    assert.equal(listRes.code, 0, listRes.stderr);
    const listJson = JSON.parse(listRes.stdout) as Array<{ id: string; costTier: string }>;
    assert.equal(listJson[0]?.id, 'fast-scout');
    assert.equal(listJson[0]?.costTier, 'economy');
    assert.equal(listJson[1]?.id, 'deep-arch');

    // 3. Blind --adapter without --model fails with exit code 2 (MODEL_REQUIRED)
    const blindSpawn = await runCli(
      [
        'agent',
        '--state-dir',
        stateDir,
        'spawn',
        '--adapter',
        'synth-a',
        '--role',
        'scout',
        '--task',
        'Blind test',
      ],
      { cwd: dir, env: baseEnv },
    );
    assert.equal(blindSpawn.code, 2);

    // 4. Unready/missing profile fails with exit code 2
    const overBudgetSpawn = await runCli(
      [
        'agent',
        '--state-dir',
        stateDir,
        'spawn',
        '--profile',
        'deep-arch',
        '--role',
        'architect',
        '--task',
        'Expensive test',
      ],
      { cwd: dir, env: baseEnv },
    );
    assert.equal(overBudgetSpawn.code, 2);

    // 5. Attach virtual coordinator root + issue a participant lease for multi-process messaging
    const attachCoord = await runCli(
      ['agent', '--state-dir', stateDir, 'attach', '--role', 'coordinator', '--json'],
      { cwd: dir, env: baseEnv },
    );
    assert.equal(attachCoord.code, 0, attachCoord.stderr);
    const root = JSON.parse(attachCoord.stdout) as Participant;

    // Seed a participant via store and issue its lease to simulate a live child subprocess
    const service = createCoordService({ path: coordDbPath(stateDir), stateDir });
    let childToken = '';
    let childId = '';
    try {
      const child = await service.participants.attach({
        sessionId: 'ses_e2e_1',
        cwd: dir,
        role: 'worker',
        name: 'worker-1',
        rootId: root.rootId,
        parentId: root.id,
      });
      childId = child.id;
      const issued = await service.authority.issue({
        subjectId: child.id,
        kind: 'participant',
        rootId: root.rootId,
        parentId: root.id,
        depth: 1,
      });
      childToken = issued.token;
    } finally {
      await service.close();
    }

    const childEnv: NodeJS.ProcessEnv = {
      ...baseEnv,
      DIRIJEN_AGENT_ENDPOINT: descriptor.endpoint,
      DIRIJEN_AGENT_TOKEN: childToken,
      DIRIJEN_AGENT_ID: childId,
      DIRIJEN_AGENT_ROOT: root.rootId,
    };

    // 6. Child posts progress, asks parent --wait while parent replies concurrently, then reports
    const progressRes = await runCli(['agent', 'progress', 'Indexing files'], { cwd: dir, env: childEnv });
    assert.equal(progressRes.code, 0, progressRes.stderr);

    const askPromise = runCli(
      ['agent', 'ask', 'Proceed with migration?', '--options', 'yes,no', '--timeout', '10'],
      { cwd: dir, env: childEnv },
    );

    const waitRes = await runCli(
      [
        'agent',
        '--state-dir',
        stateDir,
        'wait',
        '--after-seq',
        '0',
        '--root',
        root.rootId,
        '--types',
        'participant.settled',
        '--subject',
        childId,
        '--timeout',
        '10',
        '--json',
      ],
      { cwd: dir, env: baseEnv },
    );
    assert.equal(waitRes.code, 0, waitRes.stderr);
    const waitJson = JSON.parse(waitRes.stdout) as {
      events: Array<{ type: string; data: { messageId: string } }>;
    };
    assert.equal(waitJson.events[0]?.type, 'message.question');
    const qId = waitJson.events[0]?.data.messageId;
    assert.ok(qId);

    const replyRes = await runCli(
      ['agent', '--state-dir', stateDir, 'reply', qId, '--answer', 'yes', '--detail', 'Go ahead'],
      { cwd: dir, env: baseEnv },
    );
    assert.equal(replyRes.code, 0, replyRes.stderr);

    const askResult = await askPromise;
    assert.equal(askResult.code, 0, askResult.stderr);
    assert.match(askResult.stdout, /ANSWER: yes/);

    const reportRes = await runCli(
      ['agent', 'report', '--outcome', 'succeeded', '--summary', 'Migration complete'],
      { cwd: dir, env: childEnv },
    );
    assert.equal(reportRes.code, 0, reportRes.stderr);

    const statusRes = await runCli(
      ['agent', '--state-dir', stateDir, 'status', '--root', root.rootId, '--json'],
      { cwd: dir, env: baseEnv },
    );
    assert.equal(statusRes.code, 0, statusRes.stderr);
    const statusJson = JSON.parse(statusRes.stdout) as { participants: Participant[] };
    const settledWorker = statusJson.participants.find((p) => p.id === childId);
    assert.equal(settledWorker?.state, 'completed');
    assert.equal(settledWorker?.report?.summary, 'Migration complete');

    // 7. Clean daemon --stop
    const stopRes = await runCli(['agent', '--state-dir', stateDir, 'daemon', '--stop', '--json'], {
      cwd: dir,
      env: baseEnv,
    });
    assert.equal(stopRes.code, 0, stopRes.stderr);
  } finally {
    daemonProc.kill('SIGTERM');
    await rm(dir, { recursive: true, force: true });
  }
});
