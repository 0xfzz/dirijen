import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  createCoordClient,
  pingCoordHost,
  readCoordHostDescriptor,
  readCoordToken,
} from '@dirijen/coordination';
import type { AgentEvent } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { startServer } from '../server.ts';
import { builtinIntegrationTargets } from '../src/server/builtin-tools.ts';
import { resolveWorkspaceSubworkspaces } from '../src/server/git/git-worktree.ts';

function makeWebTestAdapter() {
  return defineAdapter({
    id: 'synth-web',
    name: 'Synthetic Web',
    tier: 'T1',
    probe: async () => ({
      installed: true,
      binary: 'synth-web',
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
    models: async () => [{ id: 'm-web', name: 'Web Model' }],
    async *run(): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession() {
      return {
        nativeId: 'nat_web',
        async *send(): AsyncIterable<AgentEvent> {
          yield { type: 'text.delta', text: 'Web child done.' };
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
  });
}

test('web + CLI coexistence: in-process broker, HTTP routes, hooks, no host-shipped tools, and worktree filter', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-coord-web-'));
  const stateDir = join(dir, 'state');

  const server = await startServer({
    port: 0,
    stateDir,
    noAuth: true,
    quiet: true,
    cwd: dir,
    wrappers: { adapters: [makeWebTestAdapter()], adapterSpecs: [] },
    pluginDirs: [],
  });

  try {
    // 1. Host descriptor & ping work while web owns dirijen.lock
    const descriptor = readCoordHostDescriptor(stateDir);
    const token = readCoordToken(stateDir);
    assert.ok(descriptor !== null);
    assert.equal(descriptor.mode, 'web');
    assert.equal(descriptor.webUrl, server.url);
    assert.ok(token !== null);
    assert.equal(await pingCoordHost(stateDir), true);

    // 2. Hook seam intercepts IPC spawn over coord.sock
    const seenHooks: string[] = [];
    server.plugins.hooks.use('coord.beforeSpawn', async (payload, next) => {
      const p = payload as { resolved: { adapterId: string; model: string | null } };
      seenHooks.push(`beforeSpawn:${p.resolved.adapterId}:${p.resolved.model}`);
      return next(payload);
    });

    const client = createCoordClient({
      endpoint: descriptor.endpoint,
      transport: descriptor.transport,
      token,
    });
    await client.call('catalog.set', {
      id: 'web-coder',
      adapterId: 'synth-web',
      model: 'm-web',
      costTier: 'standard',
      capabilities: ['implement'],
      goodFor: 'Web test coding',
    });

    const spawned = await client.call<{ id: string; model: string }>('participants.spawn', {
      profileId: 'web-coder',
      cwd: dir,
      role: 'coder',
      brief: 'Say hi.',
    });
    assert.equal(spawned.model, 'm-web');
    assert.deepEqual(seenHooks, ['beforeSpawn:synth-web:m-web']);

    // 3. HTTP routes expose catalog, participants, and journal
    const catRes = await fetch(`${server.url}/api/coordination/catalog`);
    assert.equal(catRes.status, 200);
    const catJson = (await catRes.json()) as { entries: Array<{ id: string }> };
    assert.ok(catJson.entries.some((e) => e.id === 'web-coder'));

    const partRes = await fetch(`${server.url}/api/coordination/participants`);
    assert.equal(partRes.status, 200);
    const partJson = (await partRes.json()) as { participants: Array<{ id: string }> };
    assert.ok(partJson.participants.some((p) => p.id === spawned.id));

    const journalRes = await fetch(`${server.url}/api/coordination/journal`);
    assert.equal(journalRes.status, 200);
    const journalJson = (await journalRes.json()) as { events: Array<{ type: string }> };
    assert.ok(journalJson.events.some((e) => e.type === 'participant.spawned'));

    // 4. No built-in skill/MCP target is shipped for install anymore
    const targets = await builtinIntegrationTargets();
    assert.deepEqual(targets, []);
    assert.equal(server.integrations.size, 0);

    // 5. Ephemeral .ansambel/worktrees/ subworkspaces are filtered
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: dir });
    execFileSync(
      'git',
      [
        'worktree',
        'add',
        '-b',
        'dirijen/coord/p_root/worker',
        join(dir, '.ansambel', 'worktrees', 'p_root', 'worker'),
      ],
      { cwd: dir },
    );
    const subs = await resolveWorkspaceSubworkspaces([dir], new Map());
    assert.equal(subs.length, 1);
    assert.equal(subs[0]?.cwd, dir);
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
