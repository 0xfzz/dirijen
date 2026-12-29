/** Bundled skill resources moved to @dirijen/runtime; CLI no longer installs skills. */

import assert from 'node:assert/strict';
import { access, readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { COMMANDS } from '../src/cli/commands.ts';
import { HELP_TEXT } from '../src/cli/help-text.ts';
import { CLI_COMMAND_SPECS } from '../src/cli/registry.ts';
import {
  isContainedInDirectory,
  resolveSkillSources,
  resolveSkillsSourceDir,
  SKILL_FILE_NAME,
  SKILL_NAMES,
  skillsSourceDirFromModulePath,
} from '../src/cli/skills-resource.ts';

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIME_ASSETS_ROOT = resolve(PACKAGE_ROOT, '..', 'runtime', 'src', 'skills', 'assets');

test('skills resource helpers — re-exported from runtime and strictly contained', () => {
  assert.ok(SKILL_NAMES.includes('dirijen-recall'));
  assert.ok(SKILL_NAMES.includes('dirijen-agent'));
  assert.ok(SKILL_NAMES.includes('dirijen-plugin'));
  assert.ok(SKILL_NAMES.includes('dirijen-recipe-council'));
  assert.ok(SKILL_NAMES.includes('dirijen-recipe-workflow'));
  assert.ok(SKILL_NAMES.includes('dirijen-recipe-pair-review'));
  assert.ok(SKILL_NAMES.includes('dirijen-recipe-map-reduce'));
  assert.equal(
    SKILL_NAMES.some((name) => name.includes('orchestrator') || name.includes('swarm')),
    false,
  );
  assert.ok(!SKILL_NAMES.some((name) => name.includes('/') || name.includes('..')));

  const sourceDir = '/opt/dirijen/runtime/src/skills/assets';
  const sources = resolveSkillSources(sourceDir);
  assert.deepEqual(
    sources.map((entry) => entry.name),
    [...SKILL_NAMES],
  );
  for (const entry of sources) {
    assert.equal(entry.path, join(sourceDir, entry.name, SKILL_FILE_NAME));
    assert.equal(isContainedInDirectory(sourceDir, entry.path), true);
  }
  assert.equal(isContainedInDirectory(sourceDir, sourceDir), false);
  assert.equal(
    isContainedInDirectory(sourceDir, resolve(sourceDir, '..', '..', '..', '.agents', 'skills')),
    false,
  );

  assert.equal(
    skillsSourceDirFromModulePath('/tmp/installed/node_modules/@dirijen/cli/src/cli/skills-resource.ts'),
    '/tmp/installed/node_modules/@dirijen/cli/src/skills',
  );
  assert.equal(resolveSkillsSourceDir('/pkg/src/skills'), '/pkg/src/skills');
  assert.equal(
    resolveSkillsSourceDir('/pkg/src/skills', { resourceDir: '/custom/resources' }),
    '/custom/resources',
  );
  assert.equal(
    resolveSkillsSourceDir('/pkg/src/skills', {
      sourceDir: '/injected/skills',
      resourceDir: '/custom/resources',
    }),
    '/injected/skills',
  );
});

test('runtime bundled assets — all canonical skills exist with frontmatter and references', async () => {
  const dirs = (await readdir(RUNTIME_ASSETS_ROOT, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  assert.deepEqual(dirs, [...SKILL_NAMES].sort());

  for (const name of SKILL_NAMES) {
    const skillDir = join(RUNTIME_ASSETS_ROOT, name);
    const content = await readFile(join(skillDir, SKILL_FILE_NAME), 'utf8');
    assert.match(content, new RegExp(`^---\\n\\n?name: ${name}\\n`));
    assert.match(content, /\ndescription: \S/);
    if (name === 'dirijen-agent') {
      assert.doesNotMatch(content, /plugin_execute|<dirijen_plugin|@plugin:|PLUGIN_NOT_MENTIONED/);
    }
    if (name === 'dirijen-plugin') {
      assert.ok(content.trimEnd().split('\n').length <= 90);
      assert.equal((content.match(/^## /gm) ?? []).length, 3);
      assert.match(content, /Mention \(default\)/);
      assert.match(content, /Auto: read and write/);
      assert.match(content, /loading it never grants plugin authority/);
      assert.deepEqual(await readdir(skillDir), [SKILL_FILE_NAME]);
    }
    if (name.startsWith('dirijen-recipe-')) {
      const references = await readdir(join(skillDir, 'references'));
      assert.ok(references.length > 0, `${name} needs progressive references`);
    }
  }
});

test('CLI skills install removal — command, installer, and bundled copy are gone', async () => {
  assert.equal(Object.hasOwn(COMMANDS, 'skills'), false);
  assert.equal(
    CLI_COMMAND_SPECS.some((spec) => (spec.name as string) === 'skills'),
    false,
  );
  assert.equal(typeof COMMANDS['mcp'], 'function');
  assert.doesNotMatch(HELP_TEXT, /skills install/);
  await assert.rejects(() => access(join(PACKAGE_ROOT, 'src', 'skills')));
  await assert.rejects(() => access(join(PACKAGE_ROOT, 'src', 'cli', 'skills.ts')));
});
