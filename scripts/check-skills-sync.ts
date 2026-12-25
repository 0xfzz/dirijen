/**
 * Skill separation and bundled-copy sync guard.
 *
 * Enforces the boundary between:
 *   - Built-in app skills (`skills/<name>/SKILL.md`, registered in
 *     `packages/cli/src/cli/skills-resource.ts#SKILL_NAMES`) synced verbatim
 *     into `packages/cli/src/skills/<name>/SKILL.md`.
 *   - Repository maintainer dev skills (`.agents/skills/<name>/SKILL.md`) with
 *     valid YAML frontmatter (`name` matching folder name + non-empty
 *     `description`).
 *
 * Usage:
 *   bun scripts/check-skills-sync.ts
 *   bun scripts/check-skills-sync.ts --self-test
 */

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SKILL_FILE_NAME, SKILL_NAMES } from '../packages/cli/src/cli/skills-resource.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export interface SkillsTreeSnapshot {
  /** Built-in skill names registered in SKILL_NAMES. */
  readonly registeredNames: readonly string[];
  /** Directory entries directly inside `skills/`. */
  readonly appDirs: readonly string[];
  /** Contents of `skills/<name>/SKILL.md`. */
  readonly appFiles: Readonly<Record<string, string>>;
  /** Contents of `packages/cli/src/skills/<name>/SKILL.md`. */
  readonly bundledFiles: Readonly<Record<string, string>>;
  /** Directory entries directly inside `.agents/skills/`. */
  readonly devDirs: readonly string[];
  /** Contents of `.agents/skills/<name>/SKILL.md`. */
  readonly devFiles: Readonly<Record<string, string>>;
}

export interface SkillsSyncFinding {
  readonly scope: 'app' | 'bundle' | 'dev';
  readonly message: string;
}

function parseFrontmatter(content: string): Record<string, string> | null {
  const normalized = content.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return null;
  const end = normalized.indexOf('\n---\n', 4);
  if (end === -1) return null;
  const fields: Record<string, string> = {};
  for (const line of normalized.slice(4, end).split('\n')) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    const value = line
      .slice(colon + 1)
      .trim()
      .replace(/^["']|["']$/g, '');
    if (key !== '') fields[key] = value;
  }
  return fields;
}

export function auditSkillsSync(snapshot: SkillsTreeSnapshot): SkillsSyncFinding[] {
  const findings: SkillsSyncFinding[] = [];
  const registered = new Set(snapshot.registeredNames);

  for (const name of snapshot.registeredNames) {
    const appContent = snapshot.appFiles[name];
    const bundledContent = snapshot.bundledFiles[name];
    if (appContent === undefined) {
      findings.push({
        scope: 'app',
        message: `missing canonical built-in skill: skills/${name}/${SKILL_FILE_NAME}`,
      });
    }
    if (bundledContent === undefined) {
      findings.push({
        scope: 'bundle',
        message: `missing bundled CLI skill: packages/cli/src/skills/${name}/${SKILL_FILE_NAME} (run bun run --cwd packages/cli skills:sync)`,
      });
    }
    if (appContent !== undefined && bundledContent !== undefined && appContent !== bundledContent) {
      findings.push({
        scope: 'bundle',
        message: `bundled skill drifted for "${name}" (run bun run --cwd packages/cli skills:sync)`,
      });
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

  for (const dir of snapshot.devDirs) {
    if (registered.has(dir)) {
      findings.push({
        scope: 'dev',
        message: `built-in app skill "${dir}" must live in skills/, not .agents/skills/`,
      });
      continue;
    }
    const content = snapshot.devFiles[dir];
    if (content === undefined) {
      findings.push({
        scope: 'dev',
        message: `missing dev skill file: .agents/skills/${dir}/${SKILL_FILE_NAME}`,
      });
      continue;
    }
    const fm = parseFrontmatter(content);
    if (fm === null) {
      findings.push({
        scope: 'dev',
        message: `.agents/skills/${dir}/${SKILL_FILE_NAME} is missing YAML frontmatter (--- ... ---)`,
      });
      continue;
    }
    if (fm['name'] !== dir) {
      findings.push({
        scope: 'dev',
        message: `.agents/skills/${dir}/${SKILL_FILE_NAME} frontmatter name "${fm['name'] ?? ''}" must match folder name "${dir}"`,
      });
    }
    if (!fm['description']) {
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

async function readSkillFiles(baseDir: string, names: readonly string[]): Promise<Record<string, string>> {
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

function assertSelfTest(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`skills-sync self-test failed: ${message}`);
}

function runSelfTest(): void {
  const validSkill = (name: string): string =>
    `---\nname: ${name}\ndescription: Test skill\n---\n# ${name}\n`;
  const clean: SkillsTreeSnapshot = {
    registeredNames: ['alpha'],
    appDirs: ['alpha'],
    appFiles: { alpha: validSkill('alpha') },
    bundledFiles: { alpha: validSkill('alpha') },
    devDirs: ['dev-tool'],
    devFiles: { 'dev-tool': validSkill('dev-tool') },
  };
  assertSelfTest(auditSkillsSync(clean).length === 0, 'clean snapshot should pass');

  const drifted = auditSkillsSync({ ...clean, bundledFiles: { alpha: 'stale' } });
  assertSelfTest(
    drifted.some((f) => f.scope === 'bundle' && f.message.includes('drifted')),
    'bundled drift should fail',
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

  const badFm = auditSkillsSync({
    ...clean,
    devFiles: { 'dev-tool': '---\nname: wrong\ndescription: \n---\n# Body\n' },
  });
  assertSelfTest(
    badFm.some((f) => f.message.includes('must match folder name')) &&
      badFm.some((f) => f.message.includes('non-empty description')),
    'invalid dev skill frontmatter should fail',
  );

  console.log('Skills-sync self-test OK: drift, orphan app skills, leakage, and frontmatter are detected.');
}

async function main(): Promise<void> {
  if (process.argv.includes('--self-test')) {
    runSelfTest();
    return;
  }

  const appRoot = join(ROOT, 'skills');
  const bundledRoot = join(ROOT, 'packages', 'cli', 'src', 'skills');
  const devRoot = join(ROOT, '.agents', 'skills');

  const [appDirs, devDirs] = await Promise.all([listSubdirs(appRoot), listSubdirs(devRoot)]);
  const [appFiles, bundledFiles, devFiles] = await Promise.all([
    readSkillFiles(appRoot, SKILL_NAMES),
    readSkillFiles(bundledRoot, SKILL_NAMES),
    readSkillFiles(devRoot, devDirs),
  ]);

  const findings = auditSkillsSync({
    registeredNames: SKILL_NAMES,
    appDirs,
    appFiles,
    bundledFiles,
    devDirs,
    devFiles,
  });

  if (findings.length > 0) {
    console.error('Skills sync violations:\n');
    for (const finding of findings) {
      console.error(`  - [${finding.scope}] ${finding.message}`);
    }
    process.exit(1);
  }

  console.log(
    `Skills sync OK: ${SKILL_NAMES.length} built-in app skill(s) match packages/cli/src/skills; ${devDirs.length} dev skill(s) valid in .agents/skills.`,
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
