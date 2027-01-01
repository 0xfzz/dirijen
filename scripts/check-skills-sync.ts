/**
 * Skill separation and bundled-copy sync guard.
 *
 * Enforces the boundary between:
 *   - Built-in app skills (`skills/<name>/{SKILL.md,references/*.md}`,
 *     registered in `packages/runtime/src/skills/constants.ts#SKILL_NAMES`)
 *     synced verbatim into `packages/runtime/src/skills/assets/<name>/...`.
 *   - Repository maintainer dev skills (`.agents/skills/<name>/SKILL.md`) with
 *     valid YAML frontmatter (`name` matching folder name + non-empty
 *     `description`), each linked from `.claude/skills/<name>` because Claude
 *     Code reads only that folder and a copy there goes stale unnoticed.
 *
 * Usage:
 *   bun scripts/check-skills-sync.ts
 *   bun scripts/check-skills-sync.ts --self-test
 */

import { readdir, readFile, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SKILL_FILE_NAME, SKILL_NAMES } from '../packages/runtime/src/skills/constants.ts';
import { isValidSkillFilePath, parseSkillFrontmatter } from '../packages/runtime/src/skills/frontmatter.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

type SkillFileMap = Readonly<Record<string, Readonly<Record<string, string>>>>;

export interface SkillsTreeSnapshot {
  /** Built-in skill names registered in SKILL_NAMES. */
  readonly registeredNames: readonly string[];
  /** Directory entries directly inside `skills/`. */
  readonly appDirs: readonly string[];
  /** `skills/<name>/<relative-path>` contents keyed by skill name then path. */
  readonly appFiles: SkillFileMap;
  /** Contents of `packages/runtime/src/skills/assets/<name>/<relative-path>`. */
  readonly bundledFiles: SkillFileMap;
  /** Directory entries directly inside `.agents/skills/`. */
  readonly devDirs: readonly string[];
  /** Contents of `.agents/skills/<name>/SKILL.md`. */
  readonly devFiles: Readonly<Record<string, string>>;
  /** Dev skills whose `.claude/skills/<name>` resolves to `.agents/skills/<name>`. */
  readonly claudeLinked: readonly string[];
}

export interface SkillsSyncFinding {
  readonly scope: 'app' | 'bundle' | 'dev';
  readonly message: string;
}

function auditFrontmatter(name: string, content: string, scope: 'app' | 'bundle'): SkillsSyncFinding[] {
  const findings: SkillsSyncFinding[] = [];
  const fm = parseSkillFrontmatter(content);
  if (fm === null) {
    findings.push({
      scope,
      message: `${name}/${SKILL_FILE_NAME} is missing valid YAML frontmatter (--- ... ---)`,
    });
    return findings;
  }
  if (fm.name !== name) {
    findings.push({
      scope,
      message: `${name}/${SKILL_FILE_NAME} frontmatter name "${fm.name}" must match folder name "${name}"`,
    });
  }
  if (!fm.description) {
    findings.push({
      scope,
      message: `${name}/${SKILL_FILE_NAME} frontmatter must include a non-empty description`,
    });
  }
  return findings;
}

export function auditSkillsSync(snapshot: SkillsTreeSnapshot): SkillsSyncFinding[] {
  const findings: SkillsSyncFinding[] = [];
  const registered = new Set(snapshot.registeredNames);

  for (const name of snapshot.registeredNames) {
    const appFiles = snapshot.appFiles[name];
    const bundledFiles = snapshot.bundledFiles[name];
    if (appFiles === undefined || appFiles[SKILL_FILE_NAME] === undefined) {
      findings.push({
        scope: 'app',
        message: `missing canonical built-in skill: skills/${name}/${SKILL_FILE_NAME}`,
      });
      continue;
    }
    findings.push(...auditFrontmatter(name, appFiles[SKILL_FILE_NAME], 'app'));
    if (bundledFiles === undefined || bundledFiles[SKILL_FILE_NAME] === undefined) {
      findings.push({
        scope: 'bundle',
        message: `missing bundled skill: packages/runtime/src/skills/assets/${name}/${SKILL_FILE_NAME} (run bun run --cwd packages/cli skills:sync)`,
      });
      continue;
    }
    findings.push(...auditFrontmatter(name, bundledFiles[SKILL_FILE_NAME], 'bundle'));
    const appPaths = Object.keys(appFiles).sort();
    for (const path of appPaths) {
      if (!isValidSkillFilePath(path)) {
        findings.push({
          scope: 'app',
          message: `skills/${name}/${path} is not an allowed skill file (SKILL.md or references/*.md)`,
        });
        continue;
      }
      const bundled = bundledFiles[path];
      if (bundled === undefined) {
        findings.push({
          scope: 'bundle',
          message: `bundled skill "${name}" is missing ${path} (run bun run --cwd packages/cli skills:sync)`,
        });
      } else if (bundled !== appFiles[path]) {
        findings.push({
          scope: 'bundle',
          message: `bundled skill drifted for "${name}/${path}" (run bun run --cwd packages/cli skills:sync)`,
        });
      }
    }
    for (const path of Object.keys(bundledFiles)) {
      if (!(path in appFiles)) {
        findings.push({
          scope: 'bundle',
          message: `stray bundled file for "${name}": ${path} (run bun run --cwd packages/cli skills:sync)`,
        });
      }
    }
  }

  for (const dir of snapshot.appDirs) {
    if (!registered.has(dir)) {
      findings.push({
        scope: 'app',
        message: `unregistered directory in skills/: "${dir}" (register in SKILL_NAMES or move to .agents/skills/)`,
      });
    }
  }

  for (const name of snapshot.registeredNames) {
    if (!snapshot.appDirs.includes(name)) {
      findings.push({
        scope: 'app',
        message: `registered skill "${name}" has no directory in skills/`,
      });
    }
  }

  for (const dir of snapshot.devDirs) {
    if (registered.has(dir)) {
      findings.push({
        scope: 'dev',
        message: `built-in app skill "${dir}" must live in skills/, not .agents/skills/`,
      });
      continue;
    }
    if (!snapshot.claudeLinked.includes(dir)) {
      findings.push({
        scope: 'dev',
        message: `.claude/skills/${dir} must link to the dev skill (ln -s ../../.agents/skills/${dir} .claude/skills/${dir})`,
      });
    }
    const content = snapshot.devFiles[dir];
    if (content === undefined) {
      findings.push({
        scope: 'dev',
        message: `missing dev skill file: .agents/skills/${dir}/${SKILL_FILE_NAME}`,
      });
      continue;
    }
    const fm = parseSkillFrontmatter(content);
    if (fm === null) {
      findings.push({
        scope: 'dev',
        message: `.agents/skills/${dir}/${SKILL_FILE_NAME} is missing valid YAML frontmatter (--- ... ---)`,
      });
      continue;
    }
    if (fm.name !== dir) {
      findings.push({
        scope: 'dev',
        message: `.agents/skills/${dir}/${SKILL_FILE_NAME} frontmatter name "${fm.name}" must match folder name "${dir}"`,
      });
    }
    if (!fm.description) {
      findings.push({
        scope: 'dev',
        message: `.agents/skills/${dir}/${SKILL_FILE_NAME} frontmatter must include a non-empty description`,
      });
    }
  }

  return findings;
}

async function listSubdirs(dir: string): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    return entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b));
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
}

async function walkFiles(dir: string, prefix = '', symlinks: string[] = []): Promise<string[]> {
  try {
    const entries = await readdir(dir, { withFileTypes: true });
    const files: string[] = [];
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const relative = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isSymbolicLink()) {
        symlinks.push(relative);
        continue;
      }
      if (entry.isDirectory()) {
        files.push(...(await walkFiles(join(dir, entry.name), relative, symlinks)));
      } else if (entry.isFile()) {
        files.push(relative);
      }
    }
    return files;
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
}

async function readSkillTree(
  baseDir: string,
  names: readonly string[],
): Promise<{ readonly files: SkillFileMap; readonly symlinks: readonly string[] }> {
  const result: Record<string, Record<string, string>> = {};
  const symlinks: string[] = [];
  for (const name of names) {
    const dir = join(baseDir, name);
    const localSymlinks: string[] = [];
    const paths = await walkFiles(dir, '', localSymlinks);
    for (const rel of localSymlinks) symlinks.push(`${name}/${rel}`);
    if (paths.length === 0) continue;
    const map: Record<string, string> = {};
    for (const path of paths.slice().sort()) {
      map[path] = await readFile(join(dir, path), 'utf8');
    }
    result[name] = map;
  }
  return { files: result, symlinks };
}

async function readSkillFileMap(baseDir: string, names: readonly string[]): Promise<Record<string, string>> {
  const result: Record<string, string> = {};
  for (const name of names) {
    try {
      result[name] = await readFile(join(baseDir, name, SKILL_FILE_NAME), 'utf8');
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue;
      throw error;
    }
  }
  return result;
}

async function listClaudeLinked(
  devRoot: string,
  claudeRoot: string,
  names: readonly string[],
): Promise<string[]> {
  const linked: string[] = [];
  for (const name of names) {
    try {
      if ((await realpath(join(claudeRoot, name))) === (await realpath(join(devRoot, name))))
        linked.push(name);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue;
      throw error;
    }
  }
  return linked;
}

function assertSelfTest(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`skills-sync self-test failed: ${message}`);
}

function runSelfTest(): void {
  const validSkill = (name: string): string =>
    `---\nname: ${name}\ndescription: Test skill\n---\n# ${name}\n`;
  const clean: SkillsTreeSnapshot = {
    registeredNames: ['alpha'],
    appDirs: ['alpha'],
    appFiles: { alpha: { 'SKILL.md': validSkill('alpha'), 'references/guide.md': '# guide\n' } },
    bundledFiles: { alpha: { 'SKILL.md': validSkill('alpha'), 'references/guide.md': '# guide\n' } },
    devDirs: ['dev-tool'],
    devFiles: { 'dev-tool': validSkill('dev-tool') },
    claudeLinked: ['dev-tool'],
  };
  assertSelfTest(auditSkillsSync(clean).length === 0, 'clean snapshot should pass');

  const drifted = auditSkillsSync({
    ...clean,
    bundledFiles: { alpha: { 'SKILL.md': 'stale', 'references/guide.md': '# guide\n' } },
  });
  assertSelfTest(
    drifted.some((f) => f.scope === 'bundle' && f.message.includes('drifted')),
    'bundled drift should fail',
  );

  const missingRef = auditSkillsSync({
    ...clean,
    bundledFiles: { alpha: { 'SKILL.md': validSkill('alpha') } },
  });
  assertSelfTest(
    missingRef.some((f) => f.scope === 'bundle' && f.message.includes('missing references/guide.md')),
    'missing bundled reference should fail',
  );

  const stray = auditSkillsSync({
    ...clean,
    bundledFiles: {
      alpha: {
        'SKILL.md': validSkill('alpha'),
        'references/guide.md': '# guide\n',
        'references/extra.md': 'stray',
      },
    },
  });
  assertSelfTest(
    stray.some((f) => f.scope === 'bundle' && f.message.includes('stray bundled file')),
    'stray bundled file should fail',
  );

  const badFilePath = auditSkillsSync({
    ...clean,
    appFiles: { alpha: { 'SKILL.md': validSkill('alpha'), 'notes.txt': 'nope' } },
  });
  assertSelfTest(
    badFilePath.some((f) => f.scope === 'app' && f.message.includes('not an allowed skill file')),
    'unsupported skill file should fail',
  );

  const orphan = auditSkillsSync({ ...clean, appDirs: ['alpha', 'unknown'] });
  assertSelfTest(
    orphan.some((f) => f.scope === 'app' && f.message.includes('unregistered')),
    'unregistered app skill directory should fail',
  );

  const leaked = auditSkillsSync({
    ...clean,
    devDirs: ['dev-tool', 'alpha'],
    devFiles: { ...clean.devFiles, alpha: validSkill('alpha') },
  });
  assertSelfTest(
    leaked.some((f) => f.scope === 'dev' && f.message.includes('must live in skills/')),
    'built-in skill left in .agents/skills should fail',
  );

  const unlinked = auditSkillsSync({ ...clean, claudeLinked: [] });
  assertSelfTest(
    unlinked.some((f) => f.scope === 'dev' && f.message.includes('must link to the dev skill')),
    'dev skill without a .claude/skills link should fail',
  );

  const badFm = auditSkillsSync({
    ...clean,
    devFiles: { 'dev-tool': '---\nname: wrong\ndescription: \n---\n# Body\n' },
  });
  assertSelfTest(
    badFm.some((f) => f.message.includes('must match folder name')) ||
      badFm.some((f) => f.message.includes('valid YAML frontmatter')),
    'invalid dev skill frontmatter should fail',
  );

  const badAppFm = auditSkillsSync({
    ...clean,
    appFiles: { alpha: { 'SKILL.md': '---\nname: alpha\ndescription: \n---\n' } },
    bundledFiles: { alpha: { 'SKILL.md': '---\nname: alpha\ndescription: \n---\n' } },
  });
  assertSelfTest(
    badAppFm.some((f) => f.message.includes('valid YAML frontmatter')),
    'invalid built-in frontmatter should fail',
  );

  console.log(
    'Skills-sync self-test OK: recursive drift, missing/stray files, frontmatter, leakage, and unsupported files are detected.',
  );
}

async function main(): Promise<void> {
  if (process.argv.includes('--self-test')) {
    runSelfTest();
    return;
  }

  const appRoot = join(ROOT, 'skills');
  const bundledRoot = join(ROOT, 'packages', 'runtime', 'src', 'skills', 'assets');
  const devRoot = join(ROOT, '.agents', 'skills');

  const [appDirs, bundledDirs, devDirs] = await Promise.all([
    listSubdirs(appRoot),
    listSubdirs(bundledRoot),
    listSubdirs(devRoot),
  ]);
  const [appTree, bundledTree, devFiles] = await Promise.all([
    readSkillTree(appRoot, SKILL_NAMES),
    readSkillTree(bundledRoot, SKILL_NAMES),
    readSkillFileMap(devRoot, devDirs),
  ]);

  const findings = auditSkillsSync({
    registeredNames: SKILL_NAMES,
    appDirs,
    appFiles: appTree.files,
    bundledFiles: bundledTree.files,
    devDirs,
    devFiles,
    claudeLinked: await listClaudeLinked(devRoot, join(ROOT, '.claude', 'skills'), devDirs),
  });
  const registered = new Set<string>(SKILL_NAMES);
  for (const dir of bundledDirs) {
    if (!registered.has(dir)) {
      findings.push({
        scope: 'sync',
        message: `packages/runtime/src/skills/assets/${dir} is an unregistered skill directory`,
      });
    }
  }
  for (const link of appTree.symlinks) {
    findings.push({
      scope: 'app',
      message: `skills/${link} must not be a symlink`,
    });
  }
  for (const link of bundledTree.symlinks) {
    findings.push({
      scope: 'sync',
      message: `packages/runtime/src/skills/assets/${link} must not be a symlink`,
    });
  }

  if (findings.length > 0) {
    console.error('Skills sync violations:\n');
    for (const finding of findings) {
      console.error(`  - [${finding.scope}] ${finding.message}`);
    }
    process.exit(1);
  }

  console.log(
    `Skills sync OK: ${SKILL_NAMES.length} built-in/recipe skill(s) match packages/runtime/src/skills/assets; ${devDirs.length} dev skill(s) valid in .agents/skills.`,
  );
}

if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
