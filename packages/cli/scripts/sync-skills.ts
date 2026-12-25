#!/usr/bin/env bun
/**
 * Refresh the CLI package's bundled skill resources from the repository's
 * canonical `.agents/skills/<name>/SKILL.md` files. Published/installed CLI
 * runs never touch the repository; this is a maintainer-only sync step.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SKILL_FILE_NAME, SKILL_NAMES } from '../src/cli/skills-resource.ts';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(packageRoot, '..', '..');
const sourceRoot = join(repoRoot, '.agents', 'skills');
const targetRoot = join(packageRoot, 'src', 'skills');

for (const name of SKILL_NAMES) {
  const source = join(sourceRoot, name, SKILL_FILE_NAME);
  const destination = join(targetRoot, name, SKILL_FILE_NAME);
  const content = await readFile(source, 'utf8');
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, content, 'utf8');
  console.log(`${name}: synced ${destination}`);
}
