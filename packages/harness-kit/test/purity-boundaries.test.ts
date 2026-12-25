/**
 * Boundary tests for the pure harness-kit split and injected host ports:
 * pure modules stay free of node:* / @dirijen/platform imports, JSONC goes
 * through one parser path, and env/home/TTY/FS/commands/config helpers accept
 * injected values instead of touching host globals.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import type { AdapterCtx, ByteStream, Child } from '@dirijen/protocol/adapter';
import { loginWith } from '../src/common/probe.ts';
import { discoverCommandsFromSources } from '../src/data/commands.ts';
import type { CommandDirEntry, CommandFsPort } from '../src/data/commands-pure.ts';
import {
  mergeRuntimeEnv,
  resolveConfigDir,
  resolveHomeDir,
  xdgConfigHome,
  xdgDataHome,
} from '../src/data/helpers.ts';
import {
  globalSkillsRoot as hostGlobalSkillsRoot,
  readMutableConfigObject,
  updateJsonConfigObject,
} from '../src/data/integrations.ts';
import { globalSkillsRoot } from '../src/data/integrations-pure.ts';
import { readJsonConfig } from '../src/data/mcp.ts';
import { parseJsonc, parseJsonOrJsonc } from '../src/data/mcp-pure.ts';
import type { LoginSpec } from '../src/spec.ts';

const SRC = resolve(import.meta.dir, '../src');

async function importClosure(entry: string): Promise<string[]> {
  const seen = new Set<string>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = await readFile(file, 'utf8');
    for (const match of source.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
      const specifier = match[1] as string;
      if (specifier.startsWith('.')) {
        queue.push(resolve(dirname(file), specifier));
      } else if (specifier === '@dirijen/protocol/adapter' || specifier === '@dirijen/protocol') {
        queue.push(resolve(SRC, '../../protocol/src/adapter.ts'));
      } else if (specifier.startsWith('node:') || specifier.startsWith('@dirijen/platform')) {
        throw new Error(`pure module ${file} imports forbidden ${specifier}`);
      }
    }
  }
  return [...seen];
}

test('pure modules and their import closure have no node:* or platform imports', async () => {
  const entries = [
    'data/integrations-pure.ts',
    'data/helpers-pure.ts',
    'data/mcp-pure.ts',
    'data/commands-pure.ts',
  ];
  for (const entry of entries) {
    const files = await importClosure(resolve(SRC, entry));
    assert.ok(files.length >= 1, `${entry} resolved`);
  }
  for (const entry of entries) {
    const source = await readFile(resolve(SRC, entry), 'utf8');
    assert.equal(/\bprocess\s*\./.test(source), false, `${entry} has no process global`);
    assert.equal(/\bBun\s*\./.test(source), false, `${entry} has no Bun global`);
    assert.equal(/\bDate\s*\.\s*now\b/.test(source), false, `${entry} has no Date.now`);
  }
});

test('JSONC parsing has one path shared by config readers and matches Bun on valid JSONC', async () => {
  const sample = `{
    // line comment with https://ignored.example
    "a": 1, /* block comment */
    "url": "https://docs.example.com/mcp",
    "list": [1, 2, ],
  }`;
  const expected = {
    a: 1,
    url: 'https://docs.example.com/mcp',
    list: [1, 2],
  };
  assert.deepEqual(parseJsonc(sample), expected);
  assert.deepEqual(parseJsonOrJsonc(sample, true), expected);
  assert.deepEqual(parseJsonOrJsonc('{"plain":true}', false), { plain: true });
  assert.throws(() => parseJsonOrJsonc('{"plain":true,}', false));
  if (typeof Bun !== 'undefined') {
    assert.deepEqual(Bun.JSONC.parse(sample), expected);
  }

  const fromRead = await readJsonConfig('/virtual/cfg.jsonc', {
    allowJsonc: true,
    readText: async () => sample,
  });
  const fromMutable = await readMutableConfigObject('/virtual/cfg.jsonc', {
    allowJsonc: true,
    readText: async () => sample,
  });
  assert.deepEqual(fromRead, expected);
  assert.deepEqual(fromMutable, expected);
  assert.deepEqual(fromRead, fromMutable);
});

test('helpers accept injected host env, home, and fallback values', () => {
  const merged = mergeRuntimeEnv(undefined, { CALLER: 'yes' }, { HOST: 'base', CALLER: 'no' });
  assert.deepEqual(merged, { HOST: 'base', CALLER: 'yes' });
  assert.equal(resolveHomeDir({}, undefined, '/fallback/home'), '/fallback/home');
  assert.equal(resolveHomeDir({ HOME: '' }, '/explicit/home', '/fallback/home'), '/explicit/home');
  assert.equal(
    resolveConfigDir({ defaultSubpath: '.demo', env: {}, fallbackHome: '/fallback/home' }),
    '/fallback/home/.demo',
  );
  assert.equal(
    resolveConfigDir({ envVar: 'X', env: { X: '/env' }, defaultSubpath: '.demo', fallbackHome: '/f' }),
    '/env',
  );
  assert.equal(xdgConfigHome({}, undefined, '/fallback/home'), '/fallback/home/.config');
  assert.equal(xdgDataHome({}, undefined, '/fallback/home'), '/fallback/home/.local/share');
  assert.equal(globalSkillsRoot({}, undefined, '/fallback/home'), '/fallback/home/.agents/skills');
  assert.equal(globalSkillsRoot({ HOME: '/env/home' }), '/env/home/.agents/skills');
  assert.equal(hostGlobalSkillsRoot({}, '/injected/home'), '/injected/home/.agents/skills');
});

test('commands discovery and mutable config use injected filesystem ports', async () => {
  const entries = new Map<string, readonly CommandDirEntry[]>();
  const files = new Map<string, string>();
  const dirEntry = (name: string, kind: 'dir' | 'file'): CommandDirEntry => ({
    name,
    isDirectory: () => kind === 'dir',
    isFile: () => kind === 'file',
    isSymbolicLink: () => false,
  });
  entries.set('/skills', [dirEntry('alpha', 'dir'), dirEntry('skip', 'file')]);
  files.set('/skills/alpha/SKILL.md', '---\nname: alpha\ndescription: Alpha skill\n---\nBody');
  entries.set('/commands', [dirEntry('ns', 'dir'), dirEntry('top.md', 'file')]);
  entries.set('/commands/ns', [dirEntry('sub.md', 'file')]);
  files.set('/commands/top.md', '# Top\nTop command');
  files.set('/commands/ns/sub.md', 'Sub command');

  const fs: CommandFsPort = {
    readDir: async (dir) => {
      const found = entries.get(dir);
      if (!found) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return found;
    },
    readFile: async (path) => {
      const found = files.get(path);
      if (found === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return found;
    },
  };
  const commands = await discoverCommandsFromSources(
    [
      { dir: '/skills', kind: 'skills', prefix: 'skill:' },
      { dir: '/commands', kind: 'markdown', prefix: 'cmd:' },
    ],
    [{ name: 'builtin', description: 'Built in' }],
    { fs },
  );
  assert.deepEqual(
    commands.map((command) => command.name),
    ['skill:alpha', 'cmd:ns:sub', 'cmd:top', 'builtin'],
  );

  const store = new Map<string, string>([
    ['/cfg/opencode.jsonc', '{\n // comment\n "mcp": {"a": {"type": "stdio"}},\n}\n'],
  ]);
  const writes: Array<{ path: string; data: string }> = [];
  const configFs = {
    read: async (path: string) => {
      const text = store.get(path);
      if (text === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return text;
    },
    write: async (path: string, data: string) => {
      writes.push({ path, data });
      store.set(path, data);
    },
  };
  const initial = await readMutableConfigObject('/cfg/opencode.jsonc', {
    allowJsonc: true,
    fs: configFs,
  });
  assert.deepEqual(initial, { mcp: { a: { type: 'stdio' } } });
  assert.deepEqual(
    await readMutableConfigObject('/cfg/missing.json', { ctx: { fs: configFs as never } }),
    {},
  );

  await updateJsonConfigObject(
    '/cfg/opencode.jsonc',
    (data) => {
      if (data['mcp'] && typeof data['mcp'] === 'object') {
        (data['mcp'] as Record<string, unknown>)['b'] = { type: 'http', url: 'https://example.com' };
      }
      data['theme'] = 'dark';
    },
    { allowJsonc: true, fs: configFs },
  );
  assert.equal(writes.length, 1);
  assert.equal(JSON.parse(writes[0]?.data ?? '{}').theme, 'dark');
  assert.equal((JSON.parse(writes[0]?.data ?? '{}').mcp as Record<string, unknown>)['a'] !== undefined, true);

  const writeJsonCalls: Array<Record<string, unknown>> = [];
  await updateJsonConfigObject(
    '/cfg/missing.json',
    (data) => {
      data['ok'] = true;
    },
    {
      readText: async () => {
        throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      },
      writeJson: async (_path, data) => {
        writeJsonCalls.push(data);
      },
    },
  );
  assert.deepEqual(writeJsonCalls, [{ ok: true }]);
});

test('loginWith accepts injected TTY streams without reading process globals', async () => {
  const open = (): ByteStream => ({ async *[Symbol.asyncIterator]() {} });
  const makeChild = (): Child => ({
    pid: 1,
    stdout: open(),
    stderr: open(),
    exited: Promise.resolve(0),
    write: () => true,
    end: () => {},
    kill: () => {},
    stop: async () => 0,
  });
  const runs: Array<Record<string, unknown>> = [];
  const ctx = {
    spawn: (_cmd: string, _args: string[], opts: Record<string, unknown>) => {
      runs.push(opts);
      return makeChild();
    },
    lines: async function* () {
      yield* [];
    },
    env: () => ({}),
    log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
  } as unknown as AdapterCtx;
  const login: LoginSpec = { argv: ['tool', 'login'] };

  const ttyLogin = loginWith(
    ctx,
    login,
    { API_KEY: '1' },
    {
      stdin: { isTTY: true },
      stdout: { isTTY: true },
    },
  );
  assert.deepEqual(await ttyLogin?.(), { ok: true, detail: 'login completed' });
  assert.equal(runs[0]?.['stdio'], 'inherit');

  runs.length = 0;
  const pipeLogin = loginWith(
    ctx,
    login,
    { API_KEY: '1' },
    {
      stdin: { isTTY: false },
      stdout: { isTTY: true },
    },
  );
  assert.deepEqual(await pipeLogin?.(), { ok: true, detail: 'login completed' });
  assert.equal(runs[0]?.['stdio'], 'pipe');
});
