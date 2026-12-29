import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { PluginCapability } from '@dirijen/web-sdk';
import type {
  PluginChildProcess,
  PluginHostPorts,
  PluginLoopbackListener,
  PluginNetworkSocket,
  PluginWebSocket,
} from '@dirijen/web-sdk/server';
import { startServer } from '../server.ts';
import { TRUST_ALL_CODE } from '../src/server/code-trust.ts';
import type { PluginSource } from '../src/server/plugins/discovery.ts';
import { createCapabilityGatedHostPorts } from '../src/server/plugins/host-port-gate.ts';
import { demoSpec } from './fixtures/spec.ts';

function denialError(capability: PluginCapability): Error & { code: string; status: number } {
  return Object.assign(new Error(`denied ${capability}`), { code: 'CAPABILITY_DENIED', status: 403 });
}

function makeBasePorts(): {
  readonly ports: PluginHostPorts;
  readonly calls: string[];
} {
  const calls: string[] = [];
  const child: PluginChildProcess = {
    exitCode: null,
    signalCode: null,
    onStdout: () => () => {},
    onStderr: () => () => {},
    onExit: () => () => {},
    onError: () => () => {},
    kill: () => {},
  };
  const socket: PluginNetworkSocket = {
    destroyed: false,
    setNoDelay: () => {},
    write: () => {},
    destroy: () => {},
    onData: () => () => {},
    onClose: () => () => {},
    onError: () => () => {},
  };
  const websocket: PluginWebSocket = {
    onMessage: () => () => {},
    onError: () => () => {},
    onClose: () => () => {},
    send: () => {},
    close: () => {},
  };
  const listener: PluginLoopbackListener = {
    port: 1234,
    close: async () => {},
    onError: () => () => {},
  };
  const ports: PluginHostPorts = {
    process: {
      spawn: (command, args) => {
        calls.push(`process.spawn:${command}:${args.join(',')}`);
        return child;
      },
    },
    env: {
      platform: 'linux',
      pathDelimiter: ':',
      get: (name) => {
        calls.push(`env.get:${name}`);
        return '/bin';
      },
      homedir: () => {
        calls.push('env.homedir');
        return '/home/user';
      },
      tmpdir: () => '/tmp',
      isRoot: () => false,
    },
    fs: {
      readFile: async () => {
        calls.push('fs.readFile');
        return new Uint8Array([1]);
      },
      readTextFile: async () => {
        calls.push('fs.readTextFile');
        return 'text';
      },
      readdir: async () => {
        calls.push('fs.readdir');
        return [];
      },
      stat: async () => null,
      isReadable: async () => true,
      isExecutable: async () => true,
      mkdtemp: async (prefix) => {
        calls.push(`fs.mkdtemp:${prefix}`);
        return '/tmp/fake';
      },
      remove: async () => {
        calls.push('fs.remove');
      },
      join: (...parts) => {
        calls.push(`fs.join:${parts.join('|')}`);
        return parts.join('/');
      },
      resolve: (...parts) => parts.join('/'),
      dirname: (value) => value,
      basename: (value) => value,
      isAbsolute: () => true,
    },
    net: {
      connectWebSocket: async (url) => {
        calls.push(`net.connectWebSocket:${url}`);
        return websocket;
      },
      listenLoopback: async (onConnection) => {
        calls.push('net.listenLoopback');
        onConnection(socket);
        return listener;
      },
    },
    clock: { now: () => 42 },
    scheduler: {
      setTimeout: (callback) => {
        callback();
        return { cancel: () => {} };
      },
      setInterval: () => ({ cancel: () => {} }),
      sleep: async () => {},
    },
    ids: { next: (prefix) => `${prefix ?? 'id'}-1`, randomBytes: (length) => new Uint8Array(length) },
  };
  return { ports, calls };
}

test('capability-gated host ports deny process/env/fs/net by default while clock/scheduler/ids stay usable', async () => {
  const { ports, calls } = makeBasePorts();
  const granted = new Set<PluginCapability>();
  const gated = createCapabilityGatedHostPorts(ports, (capability) => {
    if (!granted.has(capability)) throw denialError(capability);
  });

  const deniedChecks: Array<() => unknown> = [
    () => gated.process.spawn('echo', ['hi']),
    () => gated.env.get('PATH'),
    () => gated.env.platform,
    () => gated.fs.readFile('/etc/hosts'),
    () => gated.fs.join('/a', 'b'),
    () => gated.net.connectWebSocket('ws://127.0.0.1:1/ws'),
    () => gated.net.listenLoopback(() => {}),
  ];
  for (const check of deniedChecks) {
    assert.throws(
      check,
      (error: { code?: string; status?: number }) =>
        error.code === 'CAPABILITY_DENIED' && error.status === 403,
    );
  }
  assert.deepEqual(calls, [], 'denied calls never reach the underlying host adapters');
  assert.equal(gated.clock.now(), 42);
  assert.equal(gated.ids.next('probe'), 'probe-1');
  let slept = false;
  await gated.scheduler.sleep(1).then(() => {
    slept = true;
  });
  assert.equal(slept, true);
  let timerRan = false;
  gated.scheduler.setTimeout(() => {
    timerRan = true;
  }, 1);
  assert.equal(timerRan, true);
});

test('capability-gated host ports delegate when the capability is granted', async () => {
  const { ports, calls } = makeBasePorts();
  const granted = new Set<PluginCapability>(['host:process', 'host:fs', 'host:net']);
  const gated = createCapabilityGatedHostPorts(ports, (capability) => {
    if (!granted.has(capability)) throw denialError(capability);
  });

  gated.process.spawn('echo', ['hi']);
  assert.equal(gated.env.get('PATH'), '/bin');
  assert.equal(gated.env.platform, 'linux');
  assert.deepEqual(await gated.fs.readFile('/etc/hosts'), new Uint8Array([1]));
  assert.equal(gated.fs.join('/a', 'b'), '/a/b');
  const ws = await gated.net.connectWebSocket('ws://127.0.0.1:1/ws');
  ws.close();
  const listener = await gated.net.listenLoopback(() => {});
  assert.equal(listener.port, 1234);
  assert.deepEqual(calls, [
    'process.spawn:echo:hi',
    'env.get:PATH',
    'fs.readFile',
    'fs.join:/a|b',
    'net.connectWebSocket:ws://127.0.0.1:1/ws',
    'net.listenLoopback',
  ]);
});

test('untrusted plugin sources receive denied host ports and cannot run binaries, touch fs, or open sockets', async (t) => {
  const pluginsRoot = await mkdtemp(join(tmpdir(), 'dirijen-host-denied-'));
  const stateDir = await mkdtemp(join(tmpdir(), 'dirijen-host-denied-state-'));
  t.after(async () => {
    await rm(pluginsRoot, { recursive: true, force: true });
    await rm(stateDir, { recursive: true, force: true });
  });
  const pluginDir = join(pluginsRoot, 'host-denied');
  await mkdir(join(pluginDir, 'dist'), { recursive: true });
  await writeFile(
    join(pluginDir, 'dirijen.plugin.json'),
    JSON.stringify({
      id: 'host-denied',
      displayName: 'Host Denied',
      apiVersion: '*',
      layer: 'user',
      server: './dist/server.mjs',
      capabilities: ['wire:routes', 'host:process', 'host:fs', 'host:net'],
    }),
  );
  await writeFile(
    join(pluginDir, 'dist', 'server.mjs'),
    `
import { createPluginApp, mountPluginRoutes } from '@dirijen/web-sdk/server';
export function onStart(ctx) {
  const results = {};
  const probe = (name, run) => {
    try {
      const value = run();
      results[name] = value && typeof value.then === 'function' ? 'promise' : 'allowed';
    } catch (error) {
      results[name] = error && error.code ? error.code : 'error';
    }
  };
  probe('process', () => ctx.host.process.spawn('__dirijen_must_not_spawn__', []));
  probe('env', () => ctx.host.env.get('PATH'));
  probe('fsRead', () => ctx.host.fs.readFile('/definitely/missing'));
  probe('fsJoin', () => ctx.host.fs.join('/a', 'b'));
  probe('netWs', () => ctx.host.net.connectWebSocket('ws://127.0.0.1:1/ws'));
  probe('netListen', () => ctx.host.net.listenLoopback(() => {}));
  results.clock = typeof ctx.host.clock.now() === 'number' ? 'ok' : 'bad';
  results.ids = typeof ctx.host.ids.next('probe') === 'string' ? 'ok' : 'bad';
  const app = createPluginApp();
  app.get('/probe', (c) => c.json(results));
  mountPluginRoutes(ctx, 'host-denied', app);
}
`,
  );

  const server = await startServer({
    codeTrust: TRUST_ALL_CODE,
    port: 0,
    stateDir,
    quiet: true,
    noAuth: true,
    wrappers: { adapters: [], adapterSpecs: [] },
    adapterSpecs: [demoSpec({ fast: true, noPermission: true })],
    pluginSources: [{ type: 'user', dir: pluginsRoot } satisfies PluginSource],
  });
  t.after(() => server.close());

  const list = (await (await fetch(`${server.url}/api/plugins`)).json()) as {
    plugins: Array<{ id: string; status: string; lastError: string | null; grantedCaps: string[] }>;
  };
  const plugin = list.plugins.find((entry) => entry.id === 'host-denied');
  assert.ok(plugin);
  assert.equal(plugin.status, 'active', plugin.lastError ?? 'plugin should boot with denied ports');
  for (const cap of ['host:process', 'host:fs', 'host:net']) {
    assert.equal(plugin.grantedCaps.includes(cap), false, `${cap} filtered for untrusted source`);
  }

  const probe = (await (await fetch(`${server.url}/api/plugins/host-denied/probe`)).json()) as Record<
    string,
    string
  >;
  assert.deepEqual(probe, {
    process: 'CAPABILITY_DENIED',
    env: 'CAPABILITY_DENIED',
    fsRead: 'CAPABILITY_DENIED',
    fsJoin: 'CAPABILITY_DENIED',
    netWs: 'CAPABILITY_DENIED',
    netListen: 'CAPABILITY_DENIED',
    clock: 'ok',
    ids: 'ok',
  });
});
