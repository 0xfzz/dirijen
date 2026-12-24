/**
 * DIRECT — exercises `packages/runtime/src/sessions/session/mcp.ts`
 * (`seedSessionMcpStatus`, `resolveSessionMcp`) with fake adapter/handle/bus/
 * lifecycle ports.
 *
 * State: scenario preset and pass/fail result.
 * Bounds: 9 scenarios covering seeding, cache hit, refresh merge, prior runtime
 * preservation, adapter/handle fail-open, and unchanged-result no-op.
 * Properties: seeded specs produce configured session-scoped entries with
 * redacted command targets; cached status returns without querying; refresh
 * merges config/session/runtime by source priority, publishes one runtime event
 * and touches only when status changes; failed queries log and fail open;
 * prior runtime statuses survive when the live query is unavailable.
 * Exclusions: URL-origin sanitization (`new URL` branch, covered by unit tests),
 * logger message wording, real adapter processes.
 * @covers packages/runtime/src/sessions/session/mcp.ts
 */
import type { AgentAdapter, McpServerSpec, Session } from '@dirijen/protocol';
import { resolveSessionMcp, seedSessionMcpStatus } from '../src/sessions/session/mcp.ts';

type McpScenario =
  | 'seed_empty'
  | 'seed_command_arg'
  | 'seed_command_option'
  | 'cached'
  | 'refresh_merge'
  | 'preserve_runtime'
  | 'errors_failopen'
  | 'unchanged'
  | 'catalog_paths';

let scenario: McpScenario = 'seed_empty';
let outcome: 'idle' | 'ok' | 'fail' = 'idle';

export const chooseMcpScenario = (next: McpScenario) => {
  scenario = next;
  outcome = 'idle';
};

const spec = (overrides: Partial<McpServerSpec> = {}): McpServerSpec =>
  ({
    name: 'm1',
    transport: 'stdio',
    command: 'node',
    ...overrides,
  }) as McpServerSpec;

const sessionOf = (overrides: Partial<Record<string, unknown>> = {}): Session =>
  ({
    id: 's1',
    adapterId: 'a1',
    cwd: '/work',
    nativeId: null,
    ...overrides,
  }) as unknown as Session;

export const runMcpScenario = async () => {
  let ok = true;
  let listCalls = 0;
  let handleCalls = 0;
  let debugCalls = 0;
  let touchCalls = 0;
  const published: unknown[] = [];

  const adapter = {
    id: 'a1',
    ...(scenario === 'catalog_paths' ||
    scenario === 'refresh_merge' ||
    scenario === 'preserve_runtime' ||
    scenario === 'errors_failopen'
      ? {
          listMcpServers: async () => {
            listCalls += 1;
            if (scenario === 'errors_failopen') throw new Error('adapter mcp failed');
            return [{ name: 'c1', status: 'configured', source: 'config', target: 'cfg' }];
          },
        }
      : {}),
  } as unknown as AgentAdapter;

  let handle: Record<string, unknown> | undefined;
  if (scenario === 'refresh_merge' || scenario === 'errors_failopen') {
    handle = {
      mcpServers: async () => {
        handleCalls += 1;
        if (scenario === 'errors_failopen') throw new Error('live mcp failed');
        return [{ name: 'r1', status: 'connected', source: 'runtime', tools: ['t1'] }];
      },
    };
  }

  const bus = {
    publishRuntime: (event: unknown) => {
      published.push(event);
    },
  };
  const lifecycle = {
    touch: () => {
      touchCalls += 1;
    },
  };
  const log = {
    debug: () => {
      debugCalls += 1;
    },
  };

  try {
    if (scenario === 'seed_empty') {
      ok = seedSessionMcpStatus(undefined) === undefined && seedSessionMcpStatus([]) === undefined;
    } else if (scenario === 'seed_command_arg') {
      const seeded = seedSessionMcpStatus([spec({ command: '/usr/bin/npx', args: ['@pkg/server'] })]);
      ok =
        seeded !== undefined &&
        seeded[0]?.name === 'm1' &&
        seeded[0]?.status === 'configured' &&
        seeded[0]?.source === 'session' &&
        seeded[0]?.transport === 'stdio' &&
        seeded[0]?.scope === 'session' &&
        seeded[0]?.target === 'npx @pkg/server';
    } else if (scenario === 'seed_command_option') {
      const seeded = seedSessionMcpStatus([spec({ command: 'node', args: ['--experimental'] })]);
      ok = seeded !== undefined && seeded[0]?.target === 'node';
    } else if (scenario === 'cached') {
      const cached = [{ name: 'cached', status: 'connected', source: 'runtime' }];
      const session = sessionOf({ mcpStatus: cached });
      const result = await resolveSessionMcp({
        session,
        adapter,
        handle: undefined,
        bus: bus as never,
        lifecycle: lifecycle as never,
        log: log as never,
      });
      ok =
        result === cached &&
        listCalls === 0 &&
        handleCalls === 0 &&
        published.length === 0 &&
        touchCalls === 0;
    } else if (scenario === 'refresh_merge') {
      const session = sessionOf({ mcpServers: [spec({ name: 's1', command: 'srv' })] });
      const result = await resolveSessionMcp({
        session,
        adapter,
        handle: handle as never,
        bus: bus as never,
        lifecycle: lifecycle as never,
        log: log as never,
        refresh: true,
      });
      const byName = new Map(result.map((entry) => [entry.name, entry]));
      const event = published[0] as { type?: string; servers?: unknown };
      ok =
        result.map((entry) => entry.name).join(',') === 'c1,r1,s1' &&
        byName.get('r1')?.source === 'runtime' &&
        byName.get('s1')?.source === 'session' &&
        session.mcpStatus === result &&
        listCalls === 1 &&
        handleCalls === 1 &&
        published.length === 1 &&
        event.type === 'session.mcpServers' &&
        touchCalls === 1;
    } else if (scenario === 'preserve_runtime') {
      const runtimeEntry = { name: 'r1', status: 'connected', source: 'runtime' as const };
      const session = sessionOf({ mcpStatus: [runtimeEntry] });
      const result = await resolveSessionMcp({
        session,
        adapter,
        handle: undefined,
        bus: bus as never,
        lifecycle: lifecycle as never,
        log: log as never,
        refresh: true,
      });
      const byName = new Map(result.map((entry) => [entry.name, entry]));
      ok =
        byName.get('r1')?.status === 'connected' &&
        byName.get('c1')?.source === 'config' &&
        published.length === 1;
    } else if (scenario === 'errors_failopen') {
      const session = sessionOf({ mcpServers: [spec({ name: 's1', command: '/bin/srv' })] });
      const result = await resolveSessionMcp({
        session,
        adapter,
        handle: handle as never,
        bus: bus as never,
        lifecycle: lifecycle as never,
        log: log as never,
        refresh: true,
      });
      ok =
        listCalls === 1 &&
        handleCalls === 1 &&
        debugCalls === 2 &&
        result.length === 1 &&
        result[0]?.name === 's1' &&
        result[0]?.target === 'srv' &&
        published.length === 1 &&
        touchCalls === 1;
    } else if (scenario === 'unchanged') {
      const specs = [spec({ name: 's1', command: 'srv' })];
      const initial = seedSessionMcpStatus(specs);
      const session = sessionOf({ mcpServers: specs, mcpStatus: initial });
      const result = await resolveSessionMcp({
        session,
        adapter,
        handle: undefined,
        bus: bus as never,
        lifecycle: lifecycle as never,
        log: log as never,
        refresh: true,
      });
      ok = JSON.stringify(result) === JSON.stringify(initial) && published.length === 0 && touchCalls === 0;
    } else {
      const session = sessionOf();
      const result = await resolveSessionMcp({
        session,
        adapter,
        handle: undefined,
        bus: bus as never,
        lifecycle: lifecycle as never,
        log: log as never,
        refresh: true,
      });
      ok = result.length >= 1 && result.every((entry) => entry.name !== '');
    }
  } catch {
    ok = false;
  }
  outcome = ok ? 'ok' : 'fail';
};

export const mcpContractHolds = () => outcome !== 'fail';
