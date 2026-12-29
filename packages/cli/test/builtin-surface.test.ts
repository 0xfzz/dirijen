/**
 * T-05 CLI host surface: one-shot `runOnce` attaches the recall-only `dirijen`
 * stdio MCP spec (session env only, no bridge URL/token), injects the builtin
 * skill index for every harness, and renders CLI fallback skills when the
 * adapter lacks MCP. Also asserts `dirijen mcp` stays fail-closed without env.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { AgentEvent, RunOptions, SessionLaunch } from '@dirijen/protocol';
import { defineAdapter } from '@dirijen/protocol/adapter';
import { parseArgs } from '../src/cli/args.ts';
import { type CliContext, COMMANDS } from '../src/cli/commands.ts';
import { runOnce } from '../src/run-once.ts';
import { fakeCliPorts } from './fake-cli-ports.ts';

interface CapturedRunOnceAdapter {
  readonly adapter: ReturnType<typeof defineAdapter>;
  readonly launches: SessionLaunch[];
  readonly turns: RunOptions[];
}

function captureAdapter(id: string, mcp: boolean): CapturedRunOnceAdapter {
  const launches: SessionLaunch[] = [];
  const turns: RunOptions[] = [];
  const adapter = defineAdapter({
    id,
    name: `Synthetic Run Once ${id}`,
    tier: 'T2',
    capabilities: { streaming: true, resume: false, mcp, images: false },
    auth: {
      allowed: ['none'],
      orchestratorConsumerOAuth: 'allowed',
      requiresUnmodifiedBinary: false,
    },
    attention: { structured: false },
    onNoAnswer: 'deny',
    async probe() {
      return { installed: true, binary: id, version: '1.0.0', auth: { state: 'unknown' } };
    },
    async *run(options: RunOptions): AsyncIterable<AgentEvent> {
      turns.push(options);
      yield { type: 'text.delta', text: 'run once reply' };
      yield { type: 'turn.completed', stopReason: 'end_turn' };
    },
    async openSession(launch: SessionLaunch) {
      launches.push(launch);
      return {
        nativeId: null,
        async *send(turn: RunOptions): AsyncIterable<AgentEvent> {
          turns.push(turn);
          yield { type: 'text.delta', text: 'run once reply' };
          yield { type: 'turn.completed', stopReason: 'end_turn' };
        },
        async close() {},
      };
    },
  });
  return { adapter, launches, turns };
}

function envMap(spec: {
  readonly env?: readonly { readonly name: string; readonly value: string }[];
}): Map<string, string> {
  const map = new Map<string, string>();
  for (const entry of spec.env ?? []) map.set(entry.name, entry.value);
  return map;
}

async function withSyntheticBin<T>(fn: () => Promise<T>): Promise<T> {
  const previous = process.env['DIRIJEN_BIN'];
  process.env['DIRIJEN_BIN'] = '/workspace/synthetic-cli/dirijen';
  try {
    return await fn();
  } finally {
    if (previous === undefined) {
      delete process.env['DIRIJEN_BIN'];
    } else {
      process.env['DIRIJEN_BIN'] = previous;
    }
  }
}

test('runOnce attaches recall-only dirijen stdio MCP spec and injects the skill index without bridge tokens', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-builtin-surface-'));
  try {
    await withSyntheticBin(async () => {
      const stateDir = join(dir, 'state');
      const captured = captureAdapter('synth-run-once-mcp', true);
      const result = await runOnce({
        adapters: [captured.adapter],
        adapterId: 'synth-run-once-mcp',
        stateDir,
        cwd: dir,
        prompt: 'hello recall-only surface',
      });

      assert.equal(result.text, 'run once reply');
      assert.equal(captured.launches.length, 1);
      const launch = captured.launches[0];
      if (!launch) assert.fail('openSession launch was not captured');
      assert.equal(launch.sessionId, result.sessionId);
      const spec = launch.mcpServers?.find((entry) => entry.name === 'dirijen');
      assert.ok(spec, 'recall-only launch carries the dirijen stdio spec');
      assert.equal(spec.transport, 'stdio');
      assert.equal(spec.command, '/workspace/synthetic-cli/dirijen');
      assert.deepEqual(spec.args, ['mcp']);
      const env = envMap(spec);
      assert.deepEqual(
        [...env.keys()].sort(),
        ['DIRIJEN_SESSION_ID', 'DIRIJEN_STATE_DIR'],
        'recall-only env contains only session id and state dir',
      );
      assert.equal(env.get('DIRIJEN_SESSION_ID'), result.sessionId);
      assert.equal(env.get('DIRIJEN_STATE_DIR'), stateDir);
      assert.equal(env.has('DIRIJEN_MCP_BRIDGE_URL'), false);
      assert.equal(env.has('DIRIJEN_MCP_TOKEN'), false);

      const turn = captured.turns[0];
      if (!turn) assert.fail('prompt turn was not captured');
      assert.deepEqual(turn.mcpServers, launch.mcpServers);
      assert.ok(turn.prompt.startsWith('<dirijen_skills'));
      assert.ok(turn.prompt.includes('name="dirijen-agent"'));
      assert.ok(turn.prompt.includes('name="dirijen-recall"'));
      assert.ok(turn.prompt.includes('name="dirijen-plugin"'));
      assert.ok(turn.prompt.includes('name="dirijen-recipe-council"'));
      assert.ok(turn.prompt.endsWith('hello recall-only surface'));

      const serialized = JSON.stringify({ launch, turn, events: result.events, messages: result.messages });
      for (const forbidden of [
        'DIRIJEN_MCP_BRIDGE_URL',
        'DIRIJEN_MCP_TOKEN',
        'drj_mcp_',
        'http://127.0.0.1',
      ]) {
        assert.equal(
          serialized.includes(forbidden),
          false,
          `recall-only surface must not include ${forbidden}`,
        );
      }
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('runOnce on a non-MCP adapter skips the dirijen spec but still injects skills with CLI fallback', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-builtin-surface-plain-'));
  try {
    await withSyntheticBin(async () => {
      const captured = captureAdapter('synth-run-once-plain', false);
      const result = await runOnce({
        adapters: [captured.adapter],
        adapterId: 'synth-run-once-plain',
        stateDir: join(dir, 'state'),
        cwd: dir,
        prompt: 'Use dirijen-recipe-council to plan',
      });

      assert.equal(result.text, 'run once reply');
      assert.equal(captured.launches.length, 1);
      const launch = captured.launches[0];
      if (!launch) assert.fail('openSession launch was not captured');
      assert.equal(launch.mcpServers, undefined);
      const turn = captured.turns[0];
      if (!turn) assert.fail('prompt turn was not captured');
      assert.equal(turn.mcpServers, undefined);
      assert.ok(turn.prompt.startsWith('<dirijen_skills'));
      assert.ok(turn.prompt.includes('<dirijen_skill name="dirijen-recipe-council"'));
      assert.ok(turn.prompt.includes('cannot consume MCP tools'));
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('dirijen mcp command fails closed without session environment and never reads stdin', async () => {
  const command = COMMANDS['mcp'];
  if (!command) assert.fail('mcp command is registered');
  let stdout = '';
  let stderr = '';
  let stdinReads = 0;
  const baseCtx: CliContext = {
    ...fakeCliPorts({
      env: {},
      out: (line) => {
        stdout += `${line}\n`;
      },
      stderr: (text) => {
        stderr += text;
      },
      readStdin: () => {
        stdinReads += 1;
        return '';
      },
    }),
    args: parseArgs(['mcp']),
    withRuntime: async () => {
      throw new Error('dirijen mcp must not open a runtime when its env gate fails');
    },
  };

  await command(baseCtx);
  assert.equal(stdout, '');
  assert.equal(stdinReads, 0);
  assert.match(stderr, /requires session environment/);
  assert.match(stderr, /DIRIJEN_SESSION_ID/);
  assert.match(stderr, /DIRIJEN_STATE_DIR/);

  let partialStderr = '';
  await command({
    ...baseCtx,
    env: { DIRIJEN_SESSION_ID: 'ses_synthetic' },
    stderr: (text) => {
      partialStderr += text;
    },
  });
  assert.match(partialStderr, /requires session environment/);
  assert.match(partialStderr, /DIRIJEN_STATE_DIR/);
  assert.equal(partialStderr.includes('DIRIJEN_SESSION_ID'), false);
});
