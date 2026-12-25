import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { defaultPluginSources } from '../src/server/plugins/discovery.ts';

const TEST_DIR = dirname(fileURLToPath(import.meta.url));
const STYLES_DIR = join(TEST_DIR, '..', 'src', 'client', 'styles');
const GLOBALS_CSS = join(STYLES_DIR, 'globals.css');
/** The roots the build runs from; the CSS only ever names repo-relative paths. */
const REPO_ROOT = '/workspace';
const FAKE_HOME = '/home/user';

async function sourceGlobs(): Promise<string[]> {
  const css = await readFile(GLOBALS_CSS, 'utf8');
  return [...css.matchAll(/@source\s+(?:not\s+)?"([^"]+)"/g)].map((match) => match[1] ?? '');
}

test('globals.css scans every workspace plugin root that discovery loads', async () => {
  const globs = await sourceGlobs();
  const workspaceRoots = defaultPluginSources(REPO_ROOT, FAKE_HOME)
    .filter((source) => source.type === 'workspace')
    .map((source) => relative(REPO_ROOT, source.dir));

  assert.ok(workspaceRoots.length > 0, 'discovery declares workspace plugin roots');
  for (const root of workspaceRoots) {
    assert.ok(
      globs.some((glob) => glob.includes(`${root}/*/src/**`)),
      `globals.css must scan '${root}' or that plugin's layout utilities never reach the build`,
    );
  }
});

test('globals.css never embeds a machine-specific path in a Tailwind source', async () => {
  const globs = await sourceGlobs();
  assert.ok(globs.length > 0, 'globals.css declares Tailwind sources');
  for (const glob of globs) {
    assert.ok(!glob.startsWith('/'), `@source must stay repo-relative, saw '${glob}'`);
    assert.ok(!glob.startsWith('~'), `@source must stay repo-relative, saw '${glob}'`);
    assert.ok(!/^[a-zA-Z]:[\\/]/.test(glob), `@source must stay repo-relative, saw '${glob}'`);
  }
  // The user-layer root is intentionally excluded: a home path cannot be tracked.
  const css = await readFile(GLOBALS_CSS, 'utf8');
  const userRoot = defaultPluginSources(REPO_ROOT, FAKE_HOME).find((source) => source.type === 'user');
  assert.ok(userRoot !== undefined, 'discovery declares a user plugin root');
  assert.ok(!css.includes(userRoot.dir), `tracked CSS must not name a home plugin path ('${userRoot.dir}')`);
});

test('every Tailwind source resolves inside this package or a tracked sibling package', async () => {
  const globs = await sourceGlobs();
  const packageRoot = dirname(dirname(TEST_DIR));
  for (const glob of globs) {
    const resolved = join(STYLES_DIR, glob);
    assert.ok(
      resolved.startsWith(packageRoot) || resolved.startsWith(join(packageRoot, '..')),
      `@source must point at a tracked path, saw '${glob}' resolved to '${resolved}'`,
    );
  }
});

test('defaultPluginSources tags bundled host plugins as builtin and keeps workspace roots lower', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-plugin-sources-'));
  const hostPlugins = join(root, 'host-plugins');
  await mkdir(hostPlugins, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  const callerCwd = join(root, 'caller-project');
  const sources = defaultPluginSources(callerCwd, FAKE_HOME, [], hostPlugins);
  assert.deepEqual(sources, [
    { type: 'builtin', dir: hostPlugins },
    { type: 'workspace', dir: join(callerCwd, 'plugins') },
    { type: 'workspace', dir: join(callerCwd, '.ansambel', 'plugins') },
    { type: 'user', dir: join(FAKE_HOME, '.dirijen', 'plugins') },
  ]);
});

test('defaultPluginSources does not duplicate a bundled dir that is already the cwd workspace tier', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-plugin-sources-same-'));
  const cwd = join(root, 'project');
  const workspacePlugins = join(cwd, 'plugins');
  await mkdir(workspacePlugins, { recursive: true });
  t.after(() => rm(root, { recursive: true, force: true }));

  const sources = defaultPluginSources(cwd, FAKE_HOME, [], workspacePlugins);
  assert.deepEqual(sources, [
    { type: 'builtin', dir: workspacePlugins },
    { type: 'workspace', dir: join(cwd, '.ansambel', 'plugins') },
    { type: 'user', dir: join(FAKE_HOME, '.dirijen', 'plugins') },
  ]);
});
