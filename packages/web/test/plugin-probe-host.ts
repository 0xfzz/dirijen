/**
 * Shared host for plugin probe tests: a real web server with a harness that records every launch
 * and every turn it is handed, so a test can see exactly what a plugin changed.
 */

import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentEvent, RunOptions, SessionLaunch } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { type Running, startServer } from '../server.ts';

export interface ProbeHost {
  readonly server: Running;
  readonly adapterId: string;
  readonly launches: SessionLaunch[];
  readonly turns: RunOptions[];
}

export function recordingAdapter(id: string) {
  const launches: SessionLaunch[] = [];
  const turns: RunOptions[] = [];
  const adapter = defineAdapter({
    id,
    name: `Probe ${id}`,
    tier: 'T1',
    capabilities: { streaming: true, resume: true, mcp: true, images: false },
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    attention: { structured: false },
    onNoAnswer: 'deny',
    async probe() {
      return { installed: true, binary: id, version: '1.0.0', auth: { state: 'unknown' } };
    },
    async *run(): AsyncIterable<AgentEvent> {
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession(launch: SessionLaunch) {
      launches.push(launch);
      return {
        nativeId: null,
        async *send(turn: RunOptions): AsyncIterable<AgentEvent> {
          turns.push(turn);
          yield { type: 'text.delta', text: 'ok' };
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
  });
  return { adapter, launches, turns };
}

/** Boot a host with the given plugin source folders and run `body`; always tears everything down. */
export async function withProbeHost(
  adapterId: string,
  pluginDirs: readonly string[],
  body: (host: ProbeHost) => Promise<void>,
): Promise<void> {
  const recorded = recordingAdapter(adapterId);
  const root = await mkdtemp(join(tmpdir(), 'dirijen-probe-'));
  const server = await startServer({
    port: 0,
    stateDir: join(root, 'state'),
    cwd: root,
    homeDir: join(root, 'home'),
    noAuth: true,
    quiet: true,
    env: { PATH: '/workspace/synthetic-bin', DIRIJEN_BIN: '/workspace/synthetic-bin/dirijen' },
    wrappers: { adapters: [recorded.adapter], adapterSpecs: [] },
    pluginSources: pluginDirs.map((dir) => ({ type: 'workspace' as const, dir })),
  });
  try {
    await body({ server, adapterId, launches: recorded.launches, turns: recorded.turns });
  } finally {
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
}

const call = (server: Running, path: string, init: RequestInit = {}) =>
  fetch(`${server.url}${path}`, { ...init, headers: { 'content-type': 'application/json' } });

async function until<T>(label: string, read: () => T | undefined, timeoutMs = 4000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Create a session on the probe harness, warm it up, and return its id plus the launch it caused. */
export async function newPreparedSession(host: ProbeHost): Promise<{ id: string; launch: SessionLaunch }> {
  const { server, adapterId, launches } = host;
  const workspaces = (await (await call(server, '/api/workspaces')).json()) as Array<{ id: string }>;
  const workspaceId =
    workspaces[0]?.id ??
    (
      (await (
        await call(server, '/api/workspaces', { method: 'POST', body: JSON.stringify({ name: 'W' }) })
      ).json()) as {
        id: string;
      }
    ).id;
  const before = launches.length;
  const created = await call(server, '/api/sessions', {
    method: 'POST',
    body: JSON.stringify({ adapterId, cwd: process.cwd(), workspaceId, onNoAnswer: 'deny' }),
  });
  const body = (await created.json()) as { id: string };
  assert.equal(created.status, 201, JSON.stringify(body));
  const prepared = await call(server, `/api/sessions/${body.id}/prepare?warmup=1`, { method: 'POST' });
  assert.equal(prepared.status, 200, await prepared.text());
  const launch = await until('a harness launch', () => launches[before]);
  return { id: body.id, launch };
}

export async function sendPrompt(host: ProbeHost, sessionId: string, text: string): Promise<RunOptions> {
  const before = host.turns.length;
  const reply = await call(host.server, `/api/sessions/${sessionId}/prompt`, {
    method: 'POST',
    body: JSON.stringify({ text }),
  });
  assert.equal(reply.status, 202, await reply.text());
  return until('a harness turn', () => host.turns[before]);
}

export const setAgentMode = (host: ProbeHost, pluginId: string, mode: string) =>
  call(host.server, `/api/plugins/${pluginId}/agent-mode`, { method: 'PUT', body: JSON.stringify({ mode }) });
