/**
 * Built-in skills installation. Skills are bundled inside this package under
 * `src/skills/<name>/SKILL.md` (published by `package.json#files`'s `src`), so
 * discovery is package-relative and works from a published install.
 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveHomeDir } from '@dirijen/platform/env';
import { copyFile, mkdir, stat } from '@dirijen/platform/fs';
import {
  resolveSkillSources,
  resolveSkillsSourceDir,
  SKILL_FILE_NAME,
  type SkillsSourceOverrides,
  skillsSourceDirFromModulePath,
} from './skills-resource.ts';

export { SKILL_FILE_NAME, SKILL_NAMES, type SkillName } from './skills-resource.ts';

/**
 * Where the bundled skills live: `src/skills` beside this module's `src/cli`
 * directory, resolved from the installed module URL. Never climbs above the
 * package.
 */
export function skillsSourceDir(): string {
  return skillsSourceDirFromModulePath(fileURLToPath(import.meta.url));
}

export interface InstallSkillsOptions extends SkillsSourceOverrides {
  /** Directory to install into (its `dirijen-recall/` etc. are created). */
  targetDir?: string;
  /** Install into `~/.agents/skills/` instead of `./.agents/skills/`. */
  global?: boolean;
  /** Override home directory when `global` is true (primarily for tests). Default: `resolveHomeDir(process.env)`. */
  homeDir?: string;
  /** Base for a project install. Default: the process cwd. */
  cwd?: string;
}

/**
 * Copy each built-in skill's `SKILL.md` into place, overwriting any existing
 * copy (update semantics). Every source is checked before any copy so a broken
 * resource directory cannot leave a partial install behind. Returns the
 * installed paths, in install order.
 */
export async function installSkills(opts: InstallSkillsOptions = {}): Promise<string[]> {
  const sourceRoot = resolveSkillsSourceDir(skillsSourceDir(), {
    ...(opts.sourceDir !== undefined ? { sourceDir: opts.sourceDir } : {}),
    ...(opts.resourceDir !== undefined ? { resourceDir: opts.resourceDir } : {}),
  });
  const targetRoot =
    opts.targetDir ??
    (opts.global
      ? join(opts.homeDir ?? resolveHomeDir(process.env), '.agents', 'skills')
      : join(opts.cwd ?? process.cwd(), '.agents', 'skills'));
  const sources = resolveSkillSources(sourceRoot);
  for (const { path: source } of sources) {
    const found = await stat(source).then(
      (info) => info.isFile(),
      () => false,
    );
    if (!found) {
      throw new Error(
        `built-in skill not found: ${source} — pass --resource-dir <dir> or reinstall @dirijen/cli`,
      );
    }
  }
  const installed: string[] = [];
  for (const { name, path: source } of sources) {
    const destination = join(targetRoot, name, SKILL_FILE_NAME);
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(source, destination);
    installed.push(destination);
  }
  return installed;
}
