/**
 * Repo-layout independence: built-in skills, bundled plugins, builtin harness
 * adapters, and worktree filtering must resolve from injected/package-relative
 * resources rather than monorepo-relative paths or package-name conventions.
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CONTRACT_VERSION } from '@dirijen/protocol';
import { builtinIntegrationTargets } from '../src/server/builtin-tools.ts';
import { isEphemeralWorktree, resolveWorkspaceSubworkspaces } from '../src/server/git/git-worktree.ts';
import { defaultHarnessSources, discoverHarnesses } from '../src/server/harnesses/discovery.ts';
import { defaultPluginSources, discoverPlugins } from '../src/server/plugins/discovery.ts';
import { resolveHostResources } from '../src/server/plugins/host-resources.ts';

async function writeSkill(skillsDir: string, name: string, content: string): Promise<void> {
  const dir = join(skillsDir, name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'SKILL.md'), content);
}

async function writePluginManifest(
  dir: string,
  id: string,
  overrides: Record<string, unknown> = {},
): Promise<void> {
  await mkdir(dir, { recursive: true });
  await writeFile(
    join(dir, 'dirijen.plugin.json'),
    JSON.stringify({
      id,
      displayName: id,
      apiVersion: '*',
      layer: 'builtin',
      ...overrides,
    }),
  );
}

async function writeAdapterPackage(root: string, id: string): Promise<void> {
  await mkdir(root, { recursive: true });
  await writeFile(
    join(root, 'dirijen.adapter.json'),
    JSON.stringify({
      id,
      displayName: id,
      contractVersion: CONTRACT_VERSION,
      entry: './index.mjs',
    }),
  );
  await writeFile(join(root, 'index.mjs'), 'export default {};\n');
}

test('packaged layout resolves skills, plugins, and adapters without monorepo directories', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-packaged-layout-'));
  t.after(() => rm(root, { recursive: true, force: true }));

  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: '@example/packaged-host', version: '1.0.0' }),
  );
  const skillsDir = join(root, 'skills');
  await writeSkill(skillsDir, 'dirijen-recall', 'recall from a packaged host\n');
  await writeSkill(skillsDir, 'dirijen-agent', 'agent from a packaged host\n');
  const pluginsDir = join(root, 'plugins');
  await writePluginManifest(join(pluginsDir, 'packaged-bundled'), 'packaged-bundled');
  const adaptersDir = join(root, 'adapters');
  await writeAdapterPackage(join(adaptersDir, 'packaged-harness'), 'packaged-harness');

  const resources = await resolveHostResources({ packageRoot: root, env: {} });
  assert.equal(resources.root, root);
  assert.equal(resources.skillsDir, skillsDir);
  assert.equal(resources.pluginsDir, pluginsDir);
  assert.deepEqual(resources.adapterDirs, [adaptersDir]);

  const targets = await builtinIntegrationTargets({
    hostResources: { packageRoot: root },
    env: {},
  });
  assert.deepEqual(targets, []);

  const customTargets = await builtinIntegrationTargets({
    hostResources: { packageRoot: root },
    env: {},
    contributions: [
      {
        id: 'custom-skill',
        kind: 'skill',
        name: 'dirijen-recall',
        title: 'Custom skill',
        description: 'Registered by an embedding host',
        async load(ctx) {
          if (ctx.skillsDir === null) throw new Error('missing skills dir');
          const content = await ctx.fs.readFile(join(ctx.skillsDir, 'dirijen-recall', 'SKILL.md'), 'utf8');
          return { skill: { content } };
        },
      },
    ],
  });
  assert.equal(customTargets[0]?.id, 'custom-skill');
  assert.equal(customTargets[0]?.skill?.content, 'recall from a packaged host\n');

  const customBinTargets = await builtinIntegrationTargets({
    hostResources: { packageRoot: root },
    env: { DIRIJEN_BIN: '/opt/custom/dirijen' },
    contributions: [
      {
        id: 'custom-mcp',
        kind: 'mcp',
        name: 'custom-server',
        title: 'Custom MCP',
        description: 'Registered by an embedding host',
        async load({ bin }) {
          return {
            mcp: { name: 'custom-server', transport: 'stdio', command: bin, args: ['serve'] },
          };
        },
      },
    ],
  });
  assert.equal(customBinTargets[0]?.mcp?.command, '/opt/custom/dirijen');

  const projectCwd = join(root, 'project');
  const tempHome = join(root, 'home');
  await mkdir(projectCwd, { recursive: true });
  await mkdir(tempHome, { recursive: true });
  const sources = defaultPluginSources(projectCwd, tempHome, [], resources.pluginsDir ?? undefined);
  assert.deepEqual(
    sources.map((source) => `${source.type}:${source.dir}`),
    [
      `builtin:${pluginsDir}`,
      `workspace:${join(projectCwd, 'plugins')}`,
      `workspace:${join(projectCwd, '.ansambel', 'plugins')}`,
      `user:${join(tempHome, '.dirijen', 'plugins')}`,
    ],
  );

  const discoveredHarnesses = await discoverHarnesses([], {
    cwd: projectCwd,
    hostResources: { packageRoot: root },
  });
  assert.deepEqual(
    discoveredHarnesses.filter((entry) => entry.source === 'builtin').map((entry) => entry.id),
    ['packaged-harness'],
  );
});

test('host resources have no host-shipped tools and ignore .agents/skills fallback', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-packaged-no-skills-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: '@example/no-skills' }));
  await writeSkill(join(root, '.agents', 'skills'), 'dirijen-recall', 'legacy fallback must not resolve\n');

  const resources = await resolveHostResources({ root, env: {} });
  assert.equal(resources.skillsDir, null);
  assert.deepEqual(await builtinIntegrationTargets({ hostResources: { root }, env: {} }), []);
});

test('host manifest resolves relative resource roots without conventional directory names', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-host-manifest-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(
    join(root, 'dirijen.host.json'),
    JSON.stringify({
      plugins: './bundle/extensions',
      skills: './bundle/skill-files',
      adapters: ['./bundle/harnesses'],
    }),
  );
  await writePluginManifest(join(root, 'bundle', 'extensions', 'manifest-bundled'), 'manifest-bundled');
  await writeSkill(join(root, 'bundle', 'skill-files'), 'dirijen-recall', 'manifest recall\n');
  await writeSkill(join(root, 'bundle', 'skill-files'), 'dirijen-agent', 'manifest agent\n');
  await writeAdapterPackage(join(root, 'bundle', 'harnesses', 'manifest-harness'), 'manifest-harness');

  const resources = await resolveHostResources({ root, env: {} });
  assert.equal(resources.root, root);
  assert.equal(resources.pluginsDir, join(root, 'bundle', 'extensions'));
  assert.equal(resources.skillsDir, join(root, 'bundle', 'skill-files'));
  assert.deepEqual(resources.adapterDirs, [join(root, 'bundle', 'harnesses')]);

  const targets = await builtinIntegrationTargets({
    hostResources: { root },
    env: {},
    contributions: [
      {
        id: 'manifest-skill',
        kind: 'skill',
        name: 'dirijen-recall',
        title: 'Manifest skill',
        description: 'Registered by an embedding host',
        async load(ctx) {
          if (ctx.skillsDir === null) throw new Error('missing skills dir');
          return {
            skill: {
              content: await ctx.fs.readFile(join(ctx.skillsDir, 'dirijen-recall', 'SKILL.md'), 'utf8'),
            },
          };
        },
      },
    ],
  });
  assert.equal(targets[0]?.skill?.content, 'manifest recall\n');
});

test('plugin discovery keeps bundled plugins builtin and workspace/user plugins user in temp dirs', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-plugin-layout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bundledDir = join(root, 'bundled');
  const projectCwd = join(root, 'project');
  const tempHome = join(root, 'home');
  await writePluginManifest(join(bundledDir, 'bundled-only'), 'bundled-only');
  await writePluginManifest(join(bundledDir, 'shared'), 'shared');
  await writePluginManifest(join(projectCwd, 'plugins', 'workspace-only'), 'workspace-only');
  await writePluginManifest(join(projectCwd, 'plugins', 'shared'), 'shared');
  await writePluginManifest(join(tempHome, '.dirijen', 'plugins', 'user-only'), 'user-only', {
    layer: 'builtin',
  });

  const sources = defaultPluginSources(projectCwd, tempHome, [], bundledDir);
  const discovered = await discoverPlugins(sources);
  const byKey = new Map(discovered.map((plugin) => [`${plugin.source}:${plugin.manifest.id}`, plugin]));

  assert.equal(byKey.get('builtin:bundled-only')?.layer, 'builtin');
  assert.equal(byKey.get('builtin:shared')?.layer, 'builtin');
  assert.equal(byKey.get('workspace:workspace-only')?.layer, 'user');
  assert.equal(byKey.get('workspace:shared')?.layer, 'user');
  assert.equal(byKey.get('user:user-only')?.layer, 'user');
  assert.equal(byKey.get('user:user-only')?.source, 'user');
});

test('harness discovery uses injected/package-relative builtin adapters and temp home sources', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-harness-layout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const packagedRoot = join(root, 'packaged');
  const adaptersDir = join(packagedRoot, 'adapters');
  const projectCwd = join(root, 'project');
  const tempHome = join(root, 'home');
  await mkdir(adaptersDir, { recursive: true });
  await mkdir(projectCwd, { recursive: true });
  await mkdir(tempHome, { recursive: true });
  await writeFile(join(packagedRoot, 'package.json'), JSON.stringify({ name: '@example/host' }));
  await writeAdapterPackage(join(adaptersDir, 'custom-name-harness'), 'custom-name');
  await mkdir(join(adaptersDir, 'shared-library'), { recursive: true });
  await writeFile(
    join(adaptersDir, 'shared-library', 'package.json'),
    JSON.stringify({ name: '@example/shared-library' }),
  );
  await writeAdapterPackage(join(projectCwd, 'adapters', 'workspace-harness'), 'workspace-harness');

  const sources = defaultHarnessSources({ cwd: projectCwd, home: tempHome });
  assert.deepEqual(
    sources.map((source) => `${source.type}:${source.dir}`),
    [
      `workspace:${join(projectCwd, 'adapters')}`,
      `workspace:${join(projectCwd, '.ansambel', 'adapters')}`,
      `user:${join(tempHome, '.dirijen', 'adapters')}`,
    ],
  );

  const discovered = await discoverHarnesses(sources, {
    cwd: projectCwd,
    hostResources: { packageRoot: packagedRoot },
  });
  assert.deepEqual(
    discovered.map((entry) => `${entry.source}:${entry.id}`),
    ['workspace:workspace-harness', 'builtin:custom-name'],
  );
  assert.equal(
    discovered.some((entry) => entry.id === 'shared-library'),
    false,
    'packages without an adapter manifest stay out of builtin discovery',
  );
});

test('worktree filtering uses shared configurable state/branch conventions in a temp repo', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-worktree-layout-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, 'repo');
  await mkdir(repo, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: repo });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo });
  execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], { cwd: repo });
  execFileSync(
    'git',
    [
      'worktree',
      'add',
      '-b',
      'dirijen/coord/p_root/worker',
      join(repo, '.ansambel', 'worktrees', 'p_root', 'worker'),
    ],
    { cwd: repo },
  );
  execFileSync('git', ['worktree', 'add', '-b', 'feature/alt', join(repo, '.alt-state', 'trees', 'alt')], {
    cwd: repo,
  });

  assert.equal(isEphemeralWorktree({ cwd: '/repo/.ansambel/worktrees/p/w' }), true);
  assert.equal(isEphemeralWorktree({ cwd: 'C:\\repo\\.ansambel\\worktrees\\p\\w' }), true);
  assert.equal(isEphemeralWorktree({ cwd: '/repo/wt', branch: 'dirijen/coord/p/w' }), true);
  assert.equal(isEphemeralWorktree({ cwd: '/repo/wt', branch: 'feature/x' }), false);
  assert.equal(
    isEphemeralWorktree(
      { cwd: '/repo/.alt-state/trees/alt' },
      { worktreeDirSegments: ['.alt-state', 'trees'] },
    ),
    true,
  );

  const defaultSubs = await resolveWorkspaceSubworkspaces([repo], new Map());
  assert.deepEqual(
    defaultSubs.map((entry) => entry.cwd),
    [repo, join(repo, '.alt-state', 'trees', 'alt')],
  );

  const customSubs = await resolveWorkspaceSubworkspaces([repo], new Map(), {
    worktreeDirSegments: ['.alt-state', 'trees'],
  });
  assert.deepEqual(
    customSubs.map((entry) => entry.cwd),
    [repo],
  );
});
