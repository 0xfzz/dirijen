import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { readCoordHostDescriptor } from '@dirijen/coordination';
import type { AgentEvent } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { startServer } from '../server.ts';

const CLI_ENTRY = new URL('../../cli/src/cli.ts', import.meta.url).pathname;

function runCli(
  args: readonly string[],
  opts: { readonly cwd: string; readonly env?: NodeJS.ProcessEnv },
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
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

function makeE2eAdapter() {
  return defineAdapter({
    id: 'synth-e2e',
    name: 'Synthetic E2E',
    tier: 'T1',
    probe: async () => ({
      installed: true,
      binary: 'synth-e2e',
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
    models: async () => [{ id: 'm-e2e', name: 'E2E Model' }],
    async *run(): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession() {
      return {
        nativeId: 'nat_e2e',
        async *send(): AsyncIterable<AgentEvent> {
          yield { type: 'text.delta', text: 'E2E turn complete.' };
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
  });
}

test('Web E2E: external CLI subprocesses attach to web-hosted broker without lock errors and stream to HTTP API', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-web-e2e-'));
  const stateDir = join(dir, 'state');

  const server = await startServer({
    port: 0,
    stateDir,
    noAuth: true,
    quiet: true,
    cwd: dir,
    wrappers: { adapters: [makeE2eAdapter()], adapterSpecs: [] },
    pluginDirs: [],
  });

  try {
    const descriptor = readCoordHostDescriptor(stateDir);
    assert.ok(descriptor !== null);
    assert.equal(descriptor.mode, 'web');

    // 1. Configure catalog over HTTP PUT
    const putRes = await fetch(`${server.url}/api/coordination/catalog/e2e-coder`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        adapterId: 'synth-e2e',
        model: 'm-e2e',
        costTier: 'standard',
        capabilities: ['implement'],
        goodFor: 'E2E coding',
      }),
    });
    assert.equal(putRes.status, 200);

    // 2. External CLI subprocess spawns a participant against dirijen-web's broker
    const env = { ...process.env };
    delete env['DIRIJEN_AGENT_ENDPOINT'];
    delete env['DIRIJEN_AGENT_TOKEN'];
    delete env['DIRIJEN_AGENT_ID'];

    const spawnRes = await runCli(
      [
        'agent',
        '--state-dir',
        stateDir,
        'spawn',
        '--profile',
        'e2e-coder',
        '--role',
        'e2e-worker',
        '--name',
        'e2e-worker',
        '--task',
        'Finish E2E task',
        '--wait',
        '--json',
      ],
      { cwd: dir, env },
    );
    assert.equal(spawnRes.code, 0, spawnRes.stderr);
    const spawned = JSON.parse(spawnRes.stdout) as { id: string; state: string; model: string };
    assert.equal(spawned.model, 'm-e2e');
    assert.equal(spawned.state, 'completed');

    // 3. HTTP GET /api/coordination/participants/:id reflects settled participant
    const detailRes = await fetch(`${server.url}/api/coordination/participants/${spawned.id}`);
    assert.equal(detailRes.status, 200);
    const detailJson = (await detailRes.json()) as {
      participant: { id: string; state: string; report?: { summary: string } };
    };
    assert.equal(detailJson.participant.state, 'completed');
    assert.equal(detailJson.participant.report?.summary, 'E2E turn complete.');

    // 4. CLI deferred spawn parity: waiting, zero turns, template summary in guide.
    const deferredRes = await runCli(
      [
        'agent',
        '--state-dir',
        stateDir,
        'spawn',
        '--profile',
        'e2e-coder',
        '--role',
        'deferred-worker',
        '--name',
        'deferred-worker',
        '--defer',
        '--json',
      ],
      { cwd: dir, env },
    );
    assert.equal(deferredRes.code, 0, deferredRes.stderr);
    const deferred = JSON.parse(deferredRes.stdout) as { id: string; state: string; turnCount: number };
    assert.equal(deferred.state, 'waiting');
    assert.equal(deferred.turnCount, 0);
    const deferredSnapshotRes = await fetch(`${server.url}/api/coordination/sessions/none/run`);
    assert.equal(deferredSnapshotRes.status, 200);

    const guideRes = await runCli(['agent', '--state-dir', stateDir, 'guide', '--role', 'coordinator'], {
      cwd: dir,
      env,
    });
    assert.equal(guideRes.code, 0, guideRes.stderr);
    assert.match(guideRes.stdout, /<dirijen_coordination_mentions>/);
    assert.match(guideRes.stdout, /kind="spawn"/);
    assert.match(guideRes.stdout, /kind="attach"/);
    assert.match(guideRes.stdout, /--defer/);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
