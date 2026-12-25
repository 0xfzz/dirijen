/**
 * DIRECT — exercises `packages/web/src/server/plugins/host-port-gate.ts`
 * (`createCapabilityGatedHostPorts`) with fake host adapters. The gate module
 * is deliberately Node-free so TLA-ts loads it directly; the concrete
 * Node/Bun adapters in `host-ports.ts` are covered by unit tests instead.
 *
 * State: `lastCase` selects one of six capability scenarios; `caseHolds`
 * records the evaluated result.
 * Bounds: fixed capability sets (`none`, `host:process`, `host:fs`, `host:net`)
 * over fake process/fs/net/env/clock/scheduler/ID ports.
 * Properties: every ungranted capability call/direct read throws
 * `CAPABILITY_DENIED` without invoking the underlying adapter (process spawn,
 * env lookup/platform, fs read/join, net websocket/loopback); granting each
 * capability allows only its own port family; clock/scheduler/ID ports remain
 * available with no host capability grants.
 * Exclusions: concrete Node/Bun adapter implementation, real OS I/O, manager
 * capability lookup (`server-plugin-lifecycle.tla.ts`).
 */
import type { PluginCapability } from '../../web-sdk/src/plugins/manifest.ts';
import type { PluginHostPorts } from '../../web-sdk/src/server/context.ts';
import { createCapabilityGatedHostPorts } from '../src/server/plugins/host-port-gate.ts';

type CaseId = 'none' | 'deny_all' | 'allow_process' | 'allow_fs' | 'allow_net' | 'clock_ids_ungated';

let lastCase: CaseId = 'none';
let caseHolds = true;

const ALL_CAPS: readonly PluginCapability[] = ['host:process', 'host:fs', 'host:net'];

function makePorts(calls: string[]): PluginHostPorts {
  return {
    process: {
      spawn: () => {
        calls.push('process.spawn');
        return {
          exitCode: null,
          signalCode: null,
          onStdout: () => () => {},
          onStderr: () => () => {},
          onExit: () => () => {},
          onError: () => () => {},
          kill: () => {},
        };
      },
    },
    env: {
      platform: 'linux',
      pathDelimiter: ':',
      get: () => {
        calls.push('env.get');
        return '/bin';
      },
      homedir: () => '/home/user',
      tmpdir: () => '/tmp',
      isRoot: () => false,
    },
    fs: {
      readFile: async () => new Uint8Array(),
      readTextFile: async () => '',
      readdir: async () => [],
      stat: async () => null,
      isReadable: async () => true,
      isExecutable: async () => true,
      mkdtemp: async () => '/tmp/x',
      remove: async () => {},
      join: (...parts) => {
        calls.push('fs.join');
        return parts.join('/');
      },
      resolve: (...parts) => parts.join('/'),
      dirname: (value) => value,
      basename: (value) => value,
      isAbsolute: () => false,
    },
    net: {
      connectWebSocket: () => {
        calls.push('net.connectWebSocket');
        return Promise.resolve({
          onMessage: () => () => {},
          onError: () => () => {},
          onClose: () => () => {},
          send: () => {},
          close: () => {},
        });
      },
      listenLoopback: () => {
        calls.push('net.listenLoopback');
        return Promise.resolve({ port: 1, close: async () => {}, onError: () => () => {} });
      },
    },
    clock: { now: () => 123 },
    scheduler: {
      setTimeout: () => ({ cancel: () => {} }),
      setInterval: () => ({ cancel: () => {} }),
      sleep: async () => {},
    },
    ids: { next: (prefix) => `${prefix ?? 'id'}-1`, randomBytes: (length) => new Uint8Array(length) },
  };
}

const denied = (run: () => unknown): boolean => {
  try {
    run();
    return false;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    const status = (error as { status?: unknown }).status;
    return code === 'CAPABILITY_DENIED' && status === 403;
  }
};

const evaluate = (id: CaseId): boolean => {
  if (id === 'none') return true;
  const granted = new Set<PluginCapability>(
    id === 'allow_process'
      ? ['host:process']
      : id === 'allow_fs'
        ? ['host:fs']
        : id === 'allow_net'
          ? ['host:net']
          : id === 'clock_ids_ungated'
            ? []
            : [],
  );
  const calls: string[] = [];
  const gated = createCapabilityGatedHostPorts(makePorts(calls), (capability) => {
    if (!granted.has(capability)) {
      throw Object.assign(new Error(`denied ${capability}`), {
        code: 'CAPABILITY_DENIED',
        status: 403,
      });
    }
  });

  if (id === 'deny_all') {
    const ok =
      denied(() => gated.process.spawn('echo', [])) &&
      denied(() => gated.env.get('PATH')) &&
      denied(() => gated.env.platform) &&
      denied(() => gated.fs.readFile('/x')) &&
      denied(() => gated.fs.join('/a', '/b')) &&
      denied(() => gated.net.connectWebSocket('ws://127.0.0.1/')) &&
      denied(() => gated.net.listenLoopback(() => {}));
    return ok && calls.length === 0;
  }
  if (id === 'allow_process') {
    const spawned = gated.process.spawn('echo', []);
    const env = gated.env.get('PATH');
    return (
      spawned !== undefined &&
      env === '/bin' &&
      denied(() => gated.fs.join('/a', '/b')) &&
      denied(() => gated.net.listenLoopback(() => {})) &&
      calls.join(',') === 'process.spawn,env.get'
    );
  }
  if (id === 'allow_fs') {
    const joined = gated.fs.join('/a', '/b');
    return (
      joined === '/a//b' &&
      denied(() => gated.process.spawn('echo', [])) &&
      denied(() => gated.env.get('PATH')) &&
      denied(() => gated.net.connectWebSocket('ws://127.0.0.1/')) &&
      calls.join(',') === 'fs.join'
    );
  }
  if (id === 'allow_net') {
    gated.net.connectWebSocket('ws://127.0.0.1/');
    gated.net.listenLoopback(() => {});
    return (
      denied(() => gated.process.spawn('echo', [])) &&
      denied(() => gated.env.get('PATH')) &&
      denied(() => gated.fs.join('/a', '/b')) &&
      calls.join(',') === 'net.connectWebSocket,net.listenLoopback'
    );
  }
  // clock_ids_ungated
  const now = gated.clock.now();
  const idValue = gated.ids.next('probe');
  const timeoutTask = gated.scheduler.setTimeout(() => {}, 0);
  const intervalTask = gated.scheduler.setInterval(() => {}, 1_000);
  const schedulerOk =
    typeof timeoutTask.cancel === 'function' &&
    typeof intervalTask.cancel === 'function' &&
    typeof gated.scheduler.sleep === 'function';
  timeoutTask.cancel();
  intervalTask.cancel();
  return now === 123 && idValue === 'probe-1' && schedulerOk && ALL_CAPS.length === 3 && calls.length === 0;
};

export const checkHostPortCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const hostPortCasesHold = () => lastCase === 'none' || caseHolds;
