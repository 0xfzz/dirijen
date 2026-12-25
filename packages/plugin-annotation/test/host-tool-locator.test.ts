import assert from 'node:assert/strict';
import { posix, win32 } from 'node:path';
import { test } from 'node:test';
import {
  createHostToolLocator,
  type HostToolEnv,
  type HostToolFs,
  platformCandidates,
} from '../src/host-tool-locator.ts';

interface FakeHostOptions {
  readonly platform: string;
  readonly env?: Record<string, string | undefined>;
  readonly home?: string;
  readonly executables?: readonly string[];
  readonly readable?: readonly string[];
  readonly dirs?: Readonly<Record<string, readonly string[]>>;
}

function fakeHost(options: FakeHostOptions): { env: HostToolEnv; fs: HostToolFs } {
  const executables = new Set(options.executables ?? []);
  const readable = new Set(options.readable ?? []);
  const dirs = new Map(Object.entries(options.dirs ?? {}).map(([key, value]) => [key, [...value]]));
  const pathApi = options.platform === 'win32' ? win32 : posix;
  const env: HostToolEnv = {
    platform: options.platform,
    pathDelimiter: options.platform === 'win32' ? ';' : ':',
    get: (name) => options.env?.[name],
    homedir: () => options.home ?? (options.platform === 'win32' ? 'C:\\Users\\user' : '/home/user'),
  };
  const fs: HostToolFs = {
    readdir: async (dir) => dirs.get(dir) ?? Promise.reject(new Error(`ENOENT ${dir}`)),
    join: (...parts) => pathApi.join(...parts),
    resolve: (...parts) => pathApi.resolve(...parts),
    dirname: (path) => pathApi.dirname(path),
    isAbsolute: (path) => pathApi.isAbsolute(path),
    isExecutable: async (path) => executables.has(path),
    isReadable: async (path) => readable.has(path),
  };
  return { env, fs };
}

test('HostToolLocator resolves PATH binaries with POSIX and Windows extensions', async () => {
  const posixHost = fakeHost({
    platform: 'linux',
    env: { PATH: '/usr/local/bin:/usr/bin' },
    executables: ['/usr/bin/chromium'],
  });
  const posixLocator = createHostToolLocator(posixHost);
  assert.equal(await posixLocator.findOnPath({ names: ['chromium', 'google-chrome'] }), '/usr/bin/chromium');

  const winHost = fakeHost({
    platform: 'win32',
    env: { PATH: 'C:\\Tools;C:\\Program Files\\Chrome', PATHEXT: '.EXE;.CMD' },
    executables: ['C:\\Program Files\\Chrome\\chrome.exe'],
  });
  const winLocator = createHostToolLocator(winHost);
  assert.deepEqual(winLocator.pathExtensions(), ['', '.exe', '.cmd']);
  assert.equal(await winLocator.findOnPath({ names: ['chrome'] }), 'C:\\Program Files\\Chrome\\chrome.exe');
  assert.equal(await winLocator.findExecutableOrOnPath('C:\\Tools\\adt.exe'), null);
  winHost.fs.isExecutable = async (path) => path === 'C:\\Tools\\adt.exe';
  assert.equal(await winLocator.findExecutableOrOnPath('C:\\Tools\\adt.exe'), 'C:\\Tools\\adt.exe');
});

test('HostToolLocator picks the newest numeric cache entry and honors readable checks', async () => {
  const host = fakeHost({
    platform: 'darwin',
    dirs: {
      '/home/user/.cache/ms-playwright': ['chromium-100', 'chromium-119', 'chromium_headless_shell-85'],
    },
    readable: ['/opt/homebrew/share/scrcpy/scrcpy-server'],
  });
  const locator = createHostToolLocator(host);
  assert.equal(
    await locator.newestCacheEntry('/home/user/.cache/ms-playwright', /^chromium-(\d+)$/),
    'chromium-119',
  );
  assert.equal(await locator.newestCacheEntry('/missing', /^chromium-(\d+)$/), null);
  assert.equal(
    await locator.findReadable([
      '/usr/share/scrcpy/scrcpy-server',
      '/opt/homebrew/share/scrcpy/scrcpy-server',
    ]),
    '/opt/homebrew/share/scrcpy/scrcpy-server',
  );
  assert.equal(locator.envValue('MISSING'), undefined);
  assert.deepEqual(platformCandidates({ linux: ['a'], darwin: ['b'] }, 'darwin'), ['b']);
  assert.deepEqual(platformCandidates({ linux: ['a'] }, 'freebsd'), ['a']);
});
