#!/usr/bin/env bun
/**
 * Refresh the runtime package's canonical bundled skill assets from the
 * repository-root `skills/` tree (`SKILL.md` + `references/*.md`, recursively).
 * Published/installed hosts run from the bundled bundle and never read the repo.
 */
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SKILL_FILE_NAME,
  SKILL_NAMES,
} from '../../runtime/src/skills/constants.ts';
import { isValidSkillFilePath } from '../../runtime/src/skills/frontmatter.ts';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(packageRoot, '..', '..');
const sourceRoot = join(repoRoot, 'skills');
const targetRoot = join(repoRoot, 'packages', 'runtime', 'src', 'skills', 'assets');

const registered = new Set<string>(SKILL_NAMES);

async function listFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`skill source must not contain symlinks: ${path}`);
    }
    if (entry.isDirectory()) {
      files.push(...(await listFiles(path)));
      continue;
    }
    if (entry.isFile()) files.push(path);
  }
  return files;
}

const sourceSkillDirs = (await readdir(sourceRoot, { withFileTypes: true }))
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort((a, b) => a.localeCompare(b));

for (const dir of sourceSkillDirs) {
  if (!registered.has(dir)) {
    throw new Error(`unregistered skill directory in skills/: ${dir}`);
  }
}
for (const name of SKILL_NAMES) {
  if (!sourceSkillDirs.includes(name)) {
    throw new Error(`missing canonical skill directory: skills/${name}`);
  }
}

await rm(targetRoot, { recursive: true, force: true });
for (const name of SKILL_NAMES) {
  const sourceDir = join(sourceRoot, name);
  const targetDir = join(targetRoot, name);
  const files = await listFiles(sourceDir);
  const relativePaths = files.map((file) => relative(sourceDir, file).split('\\').join('/'));
  if (!relativePaths.includes(SKILL_FILE_NAME)) {
    throw new Error(`skill ${name} is missing ${SKILL_FILE_NAME}`);
  }
  for (const rel of relativePaths) {
    if (!isValidSkillFilePath(rel)) {
      throw new Error(`skill ${name} contains unsupported file: ${rel}`);
    }
  }
  for (const [index, file] of files.entries()) {
    const rel = relativePaths[index] ?? '';
    const destination = join(targetDir, rel);
    const content = await readFile(file, 'utf8');
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, content, 'utf8');
  }
  console.log(`${name}: synced ${relativePaths.length} file(s) -> ${relative(targetRoot, targetDir)}`);
}
