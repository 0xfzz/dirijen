/**
 * The agent gate sits below every caller. A coordinated spawn and a wake prompt never
 * pass a web route, yet a plugin's `agent.beforePrompt` policy still stops them.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { coordDbPath, createCoordService, type Participant } from '@dirijen/coordination';
import type { AgentEvent } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createDirijen } from '@dirijen/runtime';
import { type AgentBeforePromptPayload, createServerHookPipeline } from '@dirijen/web-sdk/server';
import { createAgentGate } from '../src/server/plugins/agent-gate.ts';

const sends: string[] = [];

async function settled(
  service: ReturnType<typeof createCoordService>,
  id: Participant['id'],
): Promise<{ readonly state: string }> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const found = await service.participants.get(id);
    if (found !== null && found.state !== 'running') return found;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`participant ${id} never settled`);
}

const adapter = defineAdapter({
  id: 'gate-fake',
  name: 'Gate Fake',
  tier: 'T1',
  probe: async () => ({ installed: true, binary: 'gate-fake', version: '1', auth: { state: 'unknown' } }),
  capabilities: { streaming: true, resume: true },
  attention: { structured: false },
  onNoAnswer: 'deny',
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  models: async () => [{ id: 'm', name: 'M' }],
  async *run(): AsyncIterable<AgentEvent> {
    yield { type: 'turn.completed', stopReason: 'end_turn' };
  },
  async openSession() {
    return {
      nativeId: 'native_gate',
      async *send(input): AsyncIterable<AgentEvent> {
        sends.push(typeof input === 'string' ? input : input.prompt);
        yield { type: 'text.delta', text: 'child done' };
        yield { type: 'turn.completed', stopReason: 'end_turn' };
      },
      async close() {},
    };
  },
});

test('a plugin policy denies a coordinated spawn brief, and an allowed one still runs', async () => {
  sends.length = 0;
  const dir = mkdtempSync(join(tmpdir(), 'dirijen-gate-coord-'));
  const stateDir = join(dir, 'state');
  const hooks = createServerHookPipeline();
  hooks.use<AgentBeforePromptPayload>('agent.beforePrompt', async (payload, next) =>
    payload.text.includes('blocked-word') ? { ...payload, cancel: true, reason: 'policy says no' } : next(),
  );
  const dirijen = await createDirijen({ stateDir, adapters: [adapter], agentGate: createAgentGate(hooks) });
  const service = createCoordService({ path: coordDbPath(stateDir), dirijen, stateDir, settleDelayMs: 20 });
  try {
    await service.catalog.upsert({
      id: 'gate-profile',
      title: 'Gate profile',
      adapterId: 'gate-fake',
      model: 'm',
      costTier: 'standard',
      capabilities: ['implement'],
      goodFor: 'tests',
      priority: 1,
      enabled: true,
    });
    const session = await dirijen.sessions.create({ adapterId: 'gate-fake', cwd: dir, onNoAnswer: 'deny' });
    const origin = await service.ensureOriginRun({ sessionId: session.id, cwd: dir });

    const blocked = await service.participants.spawn({
      rootId: origin.rootId,
      parentId: origin.id,
      profileId: 'gate-profile',
      cwd: dir,
      role: 'worker',
      brief: 'do the blocked-word task',
    });
    assert.equal((await settled(service, blocked.id)).state, 'failed');
    assert.equal(
      sends.some((text) => text.includes('blocked-word')),
      false,
      'the denied brief never reached the harness',
    );

    const allowed = await service.participants.spawn({
      rootId: origin.rootId,
      parentId: origin.id,
      profileId: 'gate-profile',
      cwd: dir,
      role: 'worker',
      brief: 'do the normal task',
    });
    assert.equal((await settled(service, allowed.id)).state, 'completed');
    assert.ok(sends.some((text) => text.includes('do the normal task')));
  } finally {
    await service.close();
    await dirijen.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
