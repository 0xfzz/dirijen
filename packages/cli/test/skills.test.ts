/** Packaged CLI skill resources: resolution, files allowlist, installed layout, and overrides. */

import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { parseArgs } from '../src/cli/args.ts';
import { type CliContext, COMMANDS } from '../src/cli/commands.ts';
import { installSkills, SKILL_FILE_NAME, SKILL_NAMES, skillsSourceDir } from '../src/cli/skills.ts';
import {
  isContainedInDirectory,
  resolveSkillSources,
  resolveSkillsSourceDir,
  skillsSourceDirFromModulePath,
} from '../src/cli/skills-resource.ts';
import { fakeCliPorts } from './fake-cli-ports.ts';

const execFileAsync = promisify(execFile);
const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const REPO_NODE_MODULES = resolve(PACKAGE_ROOT, '..', '..', 'node_modules');

async function writeSkillResources(root: string, marker: string): Promise<void> {
  for (const name of SKILL_NAMES) {
    const dir = join(root, name);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, SKILL_FILE_NAME), `# ${marker} ${name}\n`, 'utf8');
  }
}

test('skills resources — bundled package-relative dir and skill paths are complete and contained', async () => {
  const sourceDir = skillsSourceDir();
  assert.equal(sourceDir, join(PACKAGE_ROOT, 'src', 'skills'));
  assert.ok(!sourceDir.split(sep).includes('.agents'), 'bundled skills must not point at .agents');
  assert.deepEqual((await readdir(sourceDir)).sort(), [...SKILL_NAMES].sort());

  for (const name of SKILL_NAMES) {
    const content = await readFile(join(sourceDir, name, SKILL_FILE_NAME), 'utf8');
    assert.match(content, new RegExp(`^---\\nname: ${name}\\n`));
    assert.match(content, /\ndescription: \S/);
  }

  const installedModule = '/tmp/installed/node_modules/@dirijen/cli/src/cli/skills-resource.ts';
  assert.equal(
    skillsSourceDirFromModulePath(installedModule),
    '/tmp/installed/node_modules/@dirijen/cli/src/skills',
  );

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
    isContainedInDirectory(sourceDir, resolve(sourceDir, '..', '..', '..', '..', '.agents', 'skills')),
    false,
  );
  assert.equal(
    isContainedInDirectory(
      sourceDir,
      resolve(sourceDir, '..', '..', '..', '..', '.agents', 'skills', 'dirijen-recall', SKILL_FILE_NAME),
    ),
    false,
  );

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
  assert.equal(resolveSkillsSourceDir('/pkg/src/skills'), '/pkg/src/skills');
});

test('packaging — files allowlist and npm pack include every bundled skill resource', async () => {
  const manifest = JSON.parse(await readFile(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as {
    files?: string[];
  };
  assert.ok(
    manifest.files?.some((entry) => entry === 'src' || entry.startsWith('src/')),
    'package.json files must include src resources',
  );

  const { stdout } = await execFileAsync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
    cwd: PACKAGE_ROOT,
    maxBuffer: 8 * 1024 * 1024,
    timeout: 60_000,
  });
  const packed = JSON.parse(stdout) as Array<{ files: Array<{ path: string }> }>;
  const paths = new Set(packed[0]?.files.map((entry) => entry.path));
  for (const name of SKILL_NAMES) {
    assert.ok(
      paths.has(`src/skills/${name}/${SKILL_FILE_NAME}`),
      `packed artifact is missing src/skills/${name}/${SKILL_FILE_NAME}`,
    );
  }
});

test('installed layout — copied package resolves its own bundled skills and installs them', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dirijen-cli-installed-'));
  try {
    const tempPackage = join(root, 'node_modules', '@dirijen', 'cli');
    await mkdir(tempPackage, { recursive: true });
    await cp(join(PACKAGE_ROOT, 'src'), join(tempPackage, 'src'), { recursive: true });
    await cp(join(PACKAGE_ROOT, 'package.json'), join(tempPackage, 'package.json'));
    // Simulate installed workspace dependencies without relying on the repo checkout for skill resolution.
    await symlink(REPO_NODE_MODULES, join(tempPackage, 'node_modules'), 'dir');

    const marker = '# installed CLI skill copy';
    await writeFile(
      join(tempPackage, 'src', 'skills', 'dirijen-recall', SKILL_FILE_NAME),
      `${marker}\n`,
      'utf8',
    );
    const target = join(root, 'installed-skills');
    const entryUrl = pathToFileURL(join(tempPackage, 'src', 'cli', 'skills.ts')).href;
    const runner = join(root, 'verify-install.mjs');
    await writeFile(
      runner,
      `import { readFile } from 'node:fs/promises';
const mod = await import(${JSON.stringify(entryUrl)});
const sourceDir = mod.skillsSourceDir();
const installed = await mod.installSkills({ targetDir: ${JSON.stringify(target)} });
const recall = await readFile(${JSON.stringify(join(target, 'dirijen-recall', SKILL_FILE_NAME))}, 'utf8');
console.log(JSON.stringify({ sourceDir, installed, recall }));
`,
      'utf8',
    );
    const { stdout } = await execFileAsync(process.execPath, [runner], { cwd: root });
    const result = JSON.parse(stdout.trim()) as {
      sourceDir: string;
      installed: string[];
      recall: string;
    };
    assert.equal(result.sourceDir, join(tempPackage, 'src', 'skills'));
    assert.ok(!result.sourceDir.split(sep).includes('.agents'));
    assert.deepEqual(result.installed, [
      join(target, 'dirijen-recall', SKILL_FILE_NAME),
      join(target, 'dirijen-agent', SKILL_FILE_NAME),
    ]);
    assert.equal(result.recall, `${marker}\n`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('--resource-dir and injected sourceDir override bundled skills; missing sources do not partially install', async () => {
  const parsed = parseArgs(['skills', 'install', '--resource-dir', '/custom/skills']);
  assert.equal(parsed.flag('resource-dir'), '/custom/skills');

  const root = await mkdtemp(join(tmpdir(), 'dirijen-cli-skills-override-'));
  try {
    const customResources = join(root, 'custom-resources');
    await writeSkillResources(customResources, 'custom resource');
    const target = join(root, 'target');
    const installed = await installSkills({ resourceDir: customResources, targetDir: target });
    assert.deepEqual(installed, [
      join(target, 'dirijen-recall', SKILL_FILE_NAME),
      join(target, 'dirijen-agent', SKILL_FILE_NAME),
    ]);
    assert.match(await readFile(installed[0] as string, 'utf8'), /custom resource dirijen-recall/);

    const injected = join(root, 'injected-resources');
    await writeSkillResources(injected, 'injected resource');
    const injectedTarget = join(root, 'injected-target');
    await installSkills({
      sourceDir: injected,
      resourceDir: customResources,
      targetDir: injectedTarget,
    });
    assert.match(
      await readFile(join(injectedTarget, 'dirijen-recall', SKILL_FILE_NAME), 'utf8'),
      /injected resource dirijen-recall/,
    );

    const cwd = join(root, 'project');
    await mkdir(cwd);
    const lines: string[] = [];
    const ctx: CliContext = {
      ...fakeCliPorts({
        cwd,
        homeDir: join(root, 'home'),
        out: (line) => {
          lines.push(line);
        },
      }),
      args: parseArgs(['skills', 'install', '--resource-dir', customResources, '--json']),
      withRuntime: async () => {},
    };
    await COMMANDS['skills']?.(ctx);
    const parsedOut = JSON.parse(lines.join('\n')) as { installed: string[] };
    assert.deepEqual(parsedOut.installed, [
      join(cwd, '.agents', 'skills', 'dirijen-recall', SKILL_FILE_NAME),
      join(cwd, '.agents', 'skills', 'dirijen-agent', SKILL_FILE_NAME),
    ]);
    assert.match(await readFile(parsedOut.installed[0] as string, 'utf8'), /custom resource dirijen-recall/);

    const partial = join(root, 'partial-resources');
    await mkdir(join(partial, 'dirijen-recall'), { recursive: true });
    await writeFile(join(partial, 'dirijen-recall', SKILL_FILE_NAME), '# partial\n', 'utf8');
    const partialTarget = join(root, 'partial-target');
    await assert.rejects(
      installSkills({ resourceDir: partial, targetDir: partialTarget }),
      /built-in skill not found/,
    );
    await assert.rejects(() => readdir(partialTarget));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
