import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, Child } from '@dirijen/protocol/adapter';
import { createAdapter } from '../src/index.ts';

function stringStream(text: string): AsyncIterable<string> {
  return (async function* () {
    if (text !== '') yield text;
  })();
}

function fakeChild(stdout: string, exitCode = 0): Child {
  return {
    pid: 123,
    stdout: stringStream(stdout),
    stderr: stringStream(''),
    exited: Promise.resolve(exitCode),
    write: () => true,
    end: () => {},
    kill: () => {},
    stop: async () => exitCode,
  };
}

function probeCtx(opts: {
  env: Record<string, string>;
  existing: readonly string[];
  checked: string[];
}): AdapterCtx {
  const base = createCtx({ quiet: true, env: opts.env });
  return {
    ...base,
    homeDir: () => '/fallback/home',
    which: async () => '/usr/bin/opencode',
    spawn: (_cmd, args) => {
      if (args[0] === '--version') return fakeChild('opencode 2.4.3\n');
      if (args[0] === 'auth' && args[1] === 'list') return fakeChild('[]\n');
      return fakeChild('');
    },
    fs: {
      ...base.fs,
      exists: async (path) => {
        opts.checked.push(path);
        return opts.existing.includes(path);
      },
      read: async (path) => {
        if (!opts.existing.includes(path)) throw new Error('ENOENT');
        return '{"token":"x"}';
      },
    },
  };
}

test('dataDir isolates the auth file probe to $XDG_DATA_HOME/opencode/auth.json', async () => {
  const checked: string[] = [];
  const adapter = createAdapter({
    dataDir: '/data/xdg',
    ctx: probeCtx({
      env: { HOME: '/home/user' },
      existing: [
        '/data/xdg/opencode/auth.json',
        '/home/user/.local/share/opencode/auth.json',
        '/data/xdg/share/opencode/auth.json',
      ],
      checked,
    }),
  });
  const result = await adapter.probe();
  assert.equal(result.installed, true);
  if (result.installed) {
    assert.deepEqual(result.auth, { state: 'authenticated', mode: 'api-key' });
  }
  assert.deepEqual(checked, ['/data/xdg/opencode/auth.json']);
});

test('dataDir does not read host credentials when the isolated auth file is absent', async () => {
  const checked: string[] = [];
  const adapter = createAdapter({
    dataDir: '/data/xdg',
    ctx: probeCtx({
      env: { HOME: '/home/user' },
      existing: ['/home/user/.local/share/opencode/auth.json'],
      checked,
    }),
  });
  const result = await adapter.probe();
  assert.equal(result.installed, true);
  if (result.installed) {
    assert.equal(result.auth.state, 'unauthenticated');
  }
  assert.deepEqual(checked, ['/data/xdg/opencode/auth.json']);
});

test('auth file probe falls back to $HOME/.local/share/opencode/auth.json without XDG_DATA_HOME', async () => {
  const checked: string[] = [];
  const adapter = createAdapter({
    ctx: probeCtx({
      env: { HOME: '/home/user' },
      existing: ['/home/user/.local/share/opencode/auth.json'],
      checked,
    }),
  });
  const result = await adapter.probe();
  assert.equal(result.installed, true);
  if (result.installed) {
    assert.deepEqual(result.auth, { state: 'authenticated', mode: 'api-key' });
  }
  assert.deepEqual(checked, ['/home/user/.local/share/opencode/auth.json']);
});
