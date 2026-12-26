import assert from 'node:assert/strict';
import { lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { startServer } from '../server.ts';
import {
  LEGACY_BUILTIN_SKILL_HISTORICAL_SHA256,
  LEGACY_RECALL_MCP_SERVER_NAME,
  type LegacyBuiltinCleanupAdapters,
  legacySkillAllowlist,
  runLegacyBuiltinCleanup,
} from '../src/server/legacy-builtin-cleanup.ts';

const AGENT_CONTENT = '# dirijen-agent\n\nhistorical agent skill fixture\n';
const RECALL_CONTENT = '# dirijen-recall\n\nhistorical recall skill fixture\n';
const OUTSIDE_CONTENT = '# outside\n\nmust never be removed\n';

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

async function makeFixture(t: { after(fn: () => Promise<void>): void }) {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-legacy-cleanup-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const workspace = join(root, 'workspace');
  await mkdir(join(home, '.agents', 'skills'), { recursive: true });
  await mkdir(workspace, { recursive: true });
  return { root, home, workspace };
}

async function writeSkill(root: string, name: string, content: string): Promise<string> {
  const dir = join(root, name);
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'SKILL.md');
  await writeFile(file, content, 'utf8');
  return file;
}

test('legacy cleanup allows historical hashes and removes allowlisted global skills idempotently', async (t) => {
  const { home, workspace } = await makeFixture(t);
  const globalSkills = join(home, '.agents', 'skills');
  const agentFile = await writeSkill(globalSkills, 'dirijen-agent', AGENT_CONTENT);
  const recallFile = await writeSkill(globalSkills, 'dirijen-recall', RECALL_CONTENT);
  const unrelatedFile = await writeSkill(globalSkills, 'user-owned', OUTSIDE_CONTENT);
  const logs: string[] = [];

  const allowlist = legacySkillAllowlist();
  assert.ok(
    allowlist['dirijen-agent'].includes(LEGACY_BUILTIN_SKILL_HISTORICAL_SHA256['dirijen-agent'][0] ?? ''),
  );
  assert.ok(
    allowlist['dirijen-recall'].includes(LEGACY_BUILTIN_SKILL_HISTORICAL_SHA256['dirijen-recall'][0] ?? ''),
  );

  const first = await runLegacyBuiltinCleanup({
    homeDir: home,
    env: {},
    cwd: workspace,
    currentSkillContent: {
      'dirijen-agent': AGENT_CONTENT,
      'dirijen-recall': RECALL_CONTENT,
    },
    onLog: (entry) => logs.push(entry.message),
  });
  assert.equal(first.changed, true);
  assert.equal(first.removedSkills.length, 2);
  assert.ok(first.removedSkills.every((entry) => entry.directoryRemoved));
  assert.equal(await exists(agentFile), false);
  assert.equal(await exists(recallFile), false);
  assert.equal(await readFile(unrelatedFile, 'utf8'), OUTSIDE_CONTENT);
  assert.equal(logs.filter((message) => message.startsWith('removed legacy ')).length, 2);

  const retry = await runLegacyBuiltinCleanup({
    homeDir: home,
    env: {},
    cwd: workspace,
    currentSkillContent: {
      'dirijen-agent': AGENT_CONTENT,
      'dirijen-recall': RECALL_CONTENT,
    },
  });
  assert.equal(retry.changed, false);
  assert.equal(retry.removedSkills.length, 0);
  assert.equal(retry.skippedSkills.length, 0);
});

test('legacy cleanup derives current allowlist hashes from canonical skills directory', async (t) => {
  const { root, home, workspace } = await makeFixture(t);
  const canonicalDir = join(root, 'canonical-skills');
  await writeSkill(canonicalDir, 'dirijen-agent', AGENT_CONTENT);
  const globalFile = await writeSkill(join(home, '.agents', 'skills'), 'dirijen-agent', AGENT_CONTENT);

  const result = await runLegacyBuiltinCleanup({
    homeDir: home,
    env: {},
    cwd: workspace,
    canonicalSkillsDir: canonicalDir,
  });
  assert.equal(result.removedSkills.length, 1);
  assert.equal(result.removedSkills[0]?.skill, 'dirijen-agent');
  assert.equal(await exists(globalFile), false);
});

test('legacy cleanup discovers adapter global roots only and rejects workspace or escaped paths', async (t) => {
  const { home, workspace } = await makeFixture(t);
  const homeCustomRoot = join(home, '.custom-harness', 'skills');
  const workspaceRoot = join(workspace, '.custom-harness', 'skills');
  const homeFile = await writeSkill(homeCustomRoot, 'dirijen-agent', AGENT_CONTENT);
  const workspaceFile = await writeSkill(workspaceRoot, 'dirijen-recall', RECALL_CONTENT);
  const observed: Array<{ targets: readonly string[]; cwd?: string }> = [];
  const adapters: LegacyBuiltinCleanupAdapters = {
    async list() {
      return [{ id: 'synthetic' }];
    },
    async inspectIntegrations(_id, opts) {
      observed.push({
        targets: opts.targets.map((target) => target.id),
        ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
      });
      return opts.targets.map((target) => {
        if (target.kind === 'skill' && target.name === 'dirijen-agent') {
          return {
            id: target.id,
            kind: target.kind,
            installed: true,
            supported: true,
            location: join(homeCustomRoot, 'dirijen-agent', 'SKILL.md'),
          };
        }
        if (target.kind === 'skill' && target.name === 'dirijen-recall') {
          return {
            id: target.id,
            kind: target.kind,
            installed: true,
            supported: true,
            location: join(workspaceRoot, 'dirijen-recall', 'SKILL.md'),
          };
        }
        return { id: target.id, kind: target.kind, installed: false, supported: false };
      });
    },
  };

  const result = await runLegacyBuiltinCleanup({
    homeDir: home,
    env: {},
    cwd: workspace,
    adapters,
    currentSkillContent: {
      'dirijen-agent': AGENT_CONTENT,
      'dirijen-recall': RECALL_CONTENT,
    },
  });
  assert.equal(observed.length, 1);
  assert.equal(observed[0]?.cwd, undefined);
  assert.deepEqual(observed[0]?.targets, [
    'legacy-dirijen-agent-skill',
    'legacy-dirijen-recall-skill',
    'legacy-dirijen-recall-mcp',
  ]);
  assert.equal(result.removedSkills.length, 1);
  assert.equal(result.removedSkills[0]?.skill, 'dirijen-agent');
  assert.equal(result.removedSkills[0]?.adapterId, 'synthetic');
  assert.equal(await exists(homeFile), false);
  assert.equal(await readFile(workspaceFile, 'utf8'), RECALL_CONTENT);
  assert.ok(
    result.skippedSkills.some(
      (entry) =>
        entry.skill === 'dirijen-recall' &&
        entry.decision === 'skip-escape' &&
        entry.reason === 'adapter-global-root-rejected',
    ),
  );
});

test('legacy cleanup preserves modified files, symlinks, and path escapes', async (t) => {
  const { root, home, workspace } = await makeFixture(t);
  const globalSkills = join(home, '.agents', 'skills');
  const modifiedFile = await writeSkill(globalSkills, 'dirijen-recall', 'user edited content\n');

  const outsideDir = join(root, 'outside-skill');
  const outsideFile = await writeSkill(outsideDir, 'dirijen-agent', OUTSIDE_CONTENT);
  await symlink(outsideDir, join(globalSkills, 'dirijen-agent'));

  const symlinkRoot = join(home, '.alt-skills');
  const realSkillDir = join(home, '.real-alt', 'dirijen-recall');
  const realFile = await writeSkill(dirname(realSkillDir), 'dirijen-recall', AGENT_CONTENT);
  await mkdir(symlinkRoot, { recursive: true });
  await symlink(realFile, join(symlinkRoot, 'dirijen-recall-link'));
  await mkdir(join(symlinkRoot, 'dirijen-recall'), { recursive: true });
  await symlink(realFile, join(symlinkRoot, 'dirijen-recall', 'SKILL.md'));

  const adapterEscape: LegacyBuiltinCleanupAdapters = {
    async list() {
      return [{ id: 'escape' }];
    },
    async inspectIntegrations(_id, opts) {
      return opts.targets.map((target) =>
        target.kind === 'skill'
          ? {
              id: target.id,
              kind: target.kind,
              installed: true,
              supported: true,
              location: `${home}/.harness/../../workspace/dirijen-agent/SKILL.md`,
            }
          : { id: target.id, kind: target.kind, installed: false, supported: false },
      );
    },
  };

  const result = await runLegacyBuiltinCleanup({
    homeDir: home,
    env: {},
    cwd: workspace,
    adapters: adapterEscape,
    globalSkillDirs: [symlinkRoot],
    currentSkillContent: { 'dirijen-agent': AGENT_CONTENT, 'dirijen-recall': AGENT_CONTENT },
  });

  assert.equal(result.removedSkills.length, 0);
  assert.equal(await readFile(modifiedFile, 'utf8'), 'user edited content\n');
  assert.equal(await readFile(outsideFile, 'utf8'), OUTSIDE_CONTENT);
  assert.equal(await readFile(realFile, 'utf8'), AGENT_CONTENT);
  assert.ok(
    result.skippedSkills.some(
      (entry) => entry.skill === 'dirijen-recall' && entry.decision === 'skip-modified',
    ),
  );
  assert.ok(
    result.skippedSkills.some(
      (entry) => entry.skill === 'dirijen-agent' && entry.decision === 'skip-symlink',
    ),
  );
  assert.ok(
    result.skippedSkills.some(
      (entry) => entry.skill === 'dirijen-recall' && entry.decision === 'skip-symlink',
    ),
  );
  assert.ok(result.skippedSkills.some((entry) => entry.reason === 'adapter-skill-location-rejected'));
});

test('legacy cleanup preserves user-files inside an allowlisted legacy skill directory', async (t) => {
  const { home, workspace } = await makeFixture(t);
  const skillDir = join(home, '.agents', 'skills', 'dirijen-agent');
  const skillFile = await writeSkill(join(home, '.agents', 'skills'), 'dirijen-agent', AGENT_CONTENT);
  const extraFile = join(skillDir, 'notes.md');
  await writeFile(extraFile, 'user notes\n', 'utf8');

  const result = await runLegacyBuiltinCleanup({
    homeDir: home,
    env: {},
    cwd: workspace,
    currentSkillContent: { 'dirijen-agent': AGENT_CONTENT },
  });
  assert.equal(result.removedSkills.length, 1);
  assert.equal(result.removedSkills[0]?.directoryRemoved, false);
  assert.equal(await exists(skillFile), false);
  assert.equal(await readFile(extraFile, 'utf8'), 'user notes\n');
});

test('legacy cleanup safely removes recall MCP entries from explicit global JSON configs only', async (t) => {
  const { home, workspace } = await makeFixture(t);
  const opencodeDir = join(home, '.config', 'opencode');
  await mkdir(opencodeDir, { recursive: true });
  const configPath = join(opencodeDir, 'opencode.json');
  await writeFile(
    configPath,
    `${JSON.stringify(
      {
        theme: 'dark',
        mcp: {
          'dirijen-recall': { type: 'local', command: ['dirijen', 'recall', 'mcp'] },
          other: { type: 'local', command: ['node', 'server.js'] },
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  const preservedPath = join(home, '.preserved.json');
  await writeFile(
    preservedPath,
    `${JSON.stringify(
      {
        mcpServers: {
          'dirijen-recall': { command: 'node', args: ['custom-server.js'] },
        },
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  const symlinkConfig = join(home, '.symlink.json');
  await symlink(preservedPath, symlinkConfig);

  const workspaceConfig = join(workspace, 'mcp.json');
  await writeFile(
    workspaceConfig,
    `${JSON.stringify({
      mcpServers: { 'dirijen-recall': { command: 'dirijen', args: ['recall', 'mcp'] } },
    })}\n`,
    'utf8',
  );

  const result = await runLegacyBuiltinCleanup({
    homeDir: home,
    env: {},
    cwd: workspace,
    mcpConfigFiles: [
      { path: configPath, adapterId: 'synthetic' },
      { path: preservedPath, adapterId: 'synthetic' },
      { path: symlinkConfig, adapterId: 'synthetic' },
      { path: workspaceConfig, adapterId: 'synthetic' },
    ],
  });

  const updated = JSON.parse(await readFile(configPath, 'utf8')) as {
    theme: string;
    mcp: Record<string, unknown>;
  };
  assert.equal(updated.theme, 'dark');
  assert.deepEqual(Object.keys(updated.mcp), ['other']);
  assert.equal(result.removedMcp.length, 1);
  assert.equal(result.removedMcp[0]?.path, configPath);

  const preserved = JSON.parse(await readFile(preservedPath, 'utf8')) as {
    mcpServers: Record<string, unknown>;
  };
  assert.ok(LEGACY_RECALL_MCP_SERVER_NAME in preserved.mcpServers);
  assert.ok(
    result.reportedMcp.some(
      (entry) => entry.path === preservedPath && entry.reason === 'entry-not-legacy-dirijen-config',
    ),
  );
  assert.ok(
    result.reportedMcp.some(
      (entry) => entry.path === symlinkConfig && entry.reason === 'config-symlink-rejected',
    ),
  );
  assert.ok(
    result.reportedMcp.some(
      (entry) => entry.path === workspaceConfig && entry.reason === 'config-outside-global-home',
    ),
  );
  const workspaceAfter = JSON.parse(await readFile(workspaceConfig, 'utf8')) as {
    mcpServers: Record<string, unknown>;
  };
  assert.ok(LEGACY_RECALL_MCP_SERVER_NAME in workspaceAfter.mcpServers);
});

test('legacy cleanup reports detected MCP entries without a safe remover and uses adapter helpers when present', async (t) => {
  const { home, workspace } = await makeFixture(t);
  const makeAdapters = (withRemover: boolean): LegacyBuiltinCleanupAdapters => ({
    async list() {
      return [{ id: 'synthetic' }];
    },
    async inspectIntegrations(_id, opts) {
      return opts.targets.map((target) => {
        if (target.kind === 'mcp') {
          return {
            id: target.id,
            kind: target.kind,
            installed: true,
            supported: true,
            upToDate: true,
            location: 'config:user',
          };
        }
        return { id: target.id, kind: target.kind, installed: false, supported: false };
      });
    },
    async mcpServers() {
      return [
        {
          name: LEGACY_RECALL_MCP_SERVER_NAME,
          status: 'configured',
          source: 'config',
          scope: 'user',
          transport: 'stdio',
          target: 'dirijen recall',
        },
      ];
    },
    ...(withRemover
      ? {
          async removeMcpServer(
            _id: string,
            opts: { serverName: string; env?: Readonly<Record<string, string>> },
          ) {
            assert.equal(opts.serverName, LEGACY_RECALL_MCP_SERVER_NAME);
            return { removed: true, location: 'config:user' };
          },
        }
      : {}),
  });

  const reported = await runLegacyBuiltinCleanup({
    homeDir: home,
    env: {},
    cwd: workspace,
    adapters: makeAdapters(false),
  });
  assert.equal(reported.removedMcp.length, 0);
  assert.equal(reported.reportedMcp.length, 1);
  assert.equal(reported.reportedMcp[0]?.reason, 'no-safe-adapter-removal-helper');
  assert.equal(reported.reportedMcp[0]?.adapterId, 'synthetic');

  const removed = await runLegacyBuiltinCleanup({
    homeDir: home,
    env: {},
    cwd: workspace,
    adapters: makeAdapters(true),
  });
  assert.equal(removed.removedMcp.length, 1);
  assert.equal(removed.reportedMcp.length, 0);
  assert.equal(removed.removedMcp[0]?.adapterId, 'synthetic');
});

test('host startup invokes legacy cleanup without crashing boot and surfaces logs', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-legacy-startup-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const home = join(root, 'home');
  const stateDir = join(root, 'state');
  const canonical = await readFile(
    join(import.meta.dir, '..', '..', '..', 'skills', 'dirijen-agent', 'SKILL.md'),
    'utf8',
  );
  const globalFile = await writeSkill(join(home, '.agents', 'skills'), 'dirijen-agent', canonical);
  await mkdir(stateDir, { recursive: true });

  const server = await startServer({
    port: 0,
    stateDir,
    homeDir: home,
    cwd: root,
    noAuth: true,
    quiet: true,
    wrappers: { adapters: [], adapterSpecs: [] },
    pluginSources: [],
  });
  try {
    assert.equal(await exists(globalFile), false);
    const logsRes = await fetch(`${server.url}/api/logs?source=web`);
    assert.equal(logsRes.status, 200);
    const body = (await logsRes.json()) as { entries: Array<{ message: string }> };
    assert.ok(
      body.entries.some((entry) => entry.message.includes('removed legacy dirijen-agent skill copy')),
    );
  } finally {
    await server.close();
  }
});

test('legacy cleanup rejects an invalid home path without throwing', async () => {
  const result = await runLegacyBuiltinCleanup({ homeDir: 'relative-home', env: {} });
  assert.equal(result.changed, false);
  assert.ok(result.errors.some((message) => message.includes('home directory path is invalid')));
});
