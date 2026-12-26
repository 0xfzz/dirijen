/**
 * Pure bundled-skill path rules (no Node builtins so formal models can import).
 *
 * Built-in skill assets ship inside `@dirijen/runtime` as
 * `src/skills/assets/<name>/...`; these helpers keep compatibility with the
 * historical CLI resolution API while enforcing strict containment.
 */
import { SKILL_FILE_NAME, SKILL_NAMES, type SkillName } from './constants.ts';

export interface SkillsSourceOverrides {
  /** Explicit directory holding skill folders (highest precedence; tests/embedding). */
  readonly sourceDir?: string;
  /** `--resource-dir` override for a bundled skills resource directory. */
  readonly resourceDir?: string;
}

function isAbsolutePath(path: string): boolean {
  return path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path);
}

function normalizeSegments(path: string): { prefix: string; segments: string[] } {
  const replaced = path.replace(/\\/g, '/');
  const drive = /^([A-Za-z]:)\//.exec(replaced)?.[1];
  const prefix = drive !== undefined ? `${drive}/` : replaced.startsWith('/') ? '/' : '';
  const rest = drive !== undefined ? replaced.slice(3) : replaced.replace(/^\/+/, '');
  const segments: string[] = [];
  for (const segment of rest.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (segments.length > 0) segments.pop();
      else if (prefix === '') segments.push('..');
      continue;
    }
    segments.push(segment);
  }
  return { prefix, segments };
}

/** Pure POSIX/drive-normalized `resolve(base, ...parts)`. */
export function resolvePath(base: string, ...parts: readonly string[]): string {
  let current = base;
  for (const part of parts) {
    if (part === '') continue;
    if (isAbsolutePath(part)) current = part;
    else current = `${current.replace(/[\\/]+$/, '')}/${part}`;
  }
  const { prefix, segments } = normalizeSegments(current);
  return `${prefix}${segments.join('/')}` || '/';
}

/** Pure POSIX/drive-normalized dirname. */
export function dirnamePath(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  const index = normalized.lastIndexOf('/');
  if (index < 0) return '.';
  if (index === 0) return '/';
  return normalized.slice(0, index);
}

/** Pure relative path from `root` to `candidate` (POSIX separators). */
export function relativePath(root: string, candidate: string): string {
  const left = normalizeSegments(root);
  const right = normalizeSegments(candidate);
  if (left.prefix !== right.prefix) return candidate;
  let common = 0;
  while (
    common < left.segments.length &&
    common < right.segments.length &&
    left.segments[common] === right.segments[common]
  ) {
    common += 1;
  }
  const up = Array.from({ length: left.segments.length - common }, () => '..');
  return [...up, ...right.segments.slice(common)].join('/');
}

/** True when `candidate` is strictly inside `root` (not `root` itself or an escape). */
export function isContainedInDirectory(root: string, candidate: string): boolean {
  const pathFromRoot = relativePath(resolvePath(root), resolvePath(candidate));
  return (
    pathFromRoot !== '' &&
    pathFromRoot !== '..' &&
    !pathFromRoot.startsWith('../') &&
    !isAbsolutePath(pathFromRoot)
  );
}

/**
 * Resolve the bundled skills directory from the path of a legacy CLI resource
 * module (`src/cli/skills-resource.ts` -> `src/skills`).
 */
export function skillsSourceDirFromModulePath(modulePath: string): string {
  return resolvePath(dirnamePath(modulePath), '..', 'skills');
}

/** Choose the skill source root: `sourceDir` > `resourceDir` > bundled default. */
export function resolveSkillsSourceDir(
  defaultSourceDir: string,
  overrides: SkillsSourceOverrides = {},
): string {
  return resolvePath(overrides.sourceDir ?? overrides.resourceDir ?? defaultSourceDir);
}

export interface SkillSourceFile {
  readonly name: SkillName;
  readonly path: string;
}

/**
 * Build the ordered source list and reject any path that escapes the chosen
 * resource directory (defense in depth if built-in names ever change).
 */
export function resolveSkillSources(sourceRoot: string): SkillSourceFile[] {
  const root = resolvePath(sourceRoot);
  return SKILL_NAMES.map((name) => {
    const path = resolvePath(root, name, SKILL_FILE_NAME);
    if (!isContainedInDirectory(root, path)) {
      throw new Error(`built-in skill path escapes resource directory: ${path}`);
    }
    return { name, path };
  });
}
