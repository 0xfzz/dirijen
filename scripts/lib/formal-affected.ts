/**
 * Which formal models a change can touch. A model depends on:
 * - the files it imports, followed transitively;
 * - what it imports only as a type (its parameter types set the search bounds);
 * - the source files it names in its comments, which is all a hand-written copy has.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

/** A change to one of these can alter any model's result. */
const AFFECTS_EVERY_MODEL =
  /^(?:scripts\/run-formal\.ts|scripts\/lib\/formal-(?:affected|model-selection|verdict)\.ts|\.bun-version)$/;
const MODEL_ROOT = /^((?:packages|plugins)\/[^/]+)\//;
const COMMENT = /\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/.*$/gm;
const COMMENT_MARGIN = /^[ \t]*(?:\*(?!\/)|\/\/)/gm;
const BRACED_PATH = /([\w./-]*src\/[\w./-]*)\{([^{}]*)\}([\w./-]*)/g;
const CITED_SOURCE = /(?:(?:packages|plugins)\/[\w-]+\/)?src\/[\w./-]+?\.(?:tsx?|mjs|json|css)\b/g;
const TYPE_ONLY_SPECIFIER = /^(?:import|export)\s+type\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]/gm;

const posix = (path: string): string => path.replaceAll('\\', '/');
const isFile = (path: string): boolean => existsSync(path) && statSync(path).isFile();

/** Source paths named in a model's comments, as repo-relative paths. Strings are fixtures. */
export function citedSources(model: string, source: string): string[] {
  const home = MODEL_ROOT.exec(model)?.[1] ?? '';
  // `src/a/{b,c}.ts`, possibly wrapped over lines, names both files.
  const comments = (source.match(COMMENT) ?? [])
    .join('\n')
    .replace(COMMENT_MARGIN, '')
    .replace(BRACED_PATH, (_, head: string, names: string, tail: string) =>
      names
        .split(',')
        .map((name) => `${head}${name.trim()}${tail}`)
        .join(' '),
    );
  const cited = [...comments.matchAll(CITED_SOURCE)].map(([path]) =>
    path.startsWith('src/') ? `${home}/${path}` : path,
  );
  return [...new Set(cited)].sort();
}

const transpilers = {
  ts: new Bun.Transpiler({ loader: 'ts' }),
  tsx: new Bun.Transpiler({ loader: 'tsx' }),
};

/** Absolute paths one import may mean. A missing file still matches its deletion. */
function importTargets(from: string, specifier: string): string[] {
  if (specifier.startsWith('.')) {
    const base = resolve(dirname(from), specifier);
    const candidates = [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts')];
    const found = candidates.find(isFile);
    return found === undefined ? candidates : [found];
  }
  try {
    return [Bun.resolveSync(specifier, dirname(from))];
  } catch {
    return [];
  }
}

function runtimeImports(file: string): string[] {
  const loader = file.endsWith('.tsx') ? 'tsx' : 'ts';
  return transpilers[loader].scanImports(readFileSync(file, 'utf8')).map((found) => found.path);
}

/** `model` and every repo file it runs code from, following imports. */
export function importedFiles(root: string, model: string, cache = new Map<string, string[]>()): Set<string> {
  const start = join(root, model);
  const inRepo = (file: string): string | undefined => {
    const path = posix(relative(root, file));
    return path.startsWith('..') || path.includes('node_modules/') ? undefined : path;
  };
  const targetsOf = (file: string): string[] => {
    const hit = cache.get(file);
    if (hit !== undefined) return hit;
    const targets = /\.(?:tsx?|mjs)$/.test(file) && isFile(file) ? runtimeImports(file) : [];
    const resolved = targets.flatMap((specifier) => importTargets(file, specifier));
    cache.set(file, resolved);
    return resolved;
  };

  const seen = new Set<string>([model]);
  const queue = [...targetsOf(start)];
  while (queue.length > 0) {
    const file = queue.pop() ?? '';
    const path = inRepo(file);
    if (path === undefined || seen.has(path)) continue;
    seen.add(path);
    queue.push(...targetsOf(file));
  }
  return seen;
}

/** Every repo file that can change what `model` checks, including itself. */
export function modelDependencies(
  root: string,
  model: string,
  cache = new Map<string, string[]>(),
): ReadonlySet<string> {
  const start = join(root, model);
  const source = readFileSync(start, 'utf8');
  const seen = importedFiles(root, model, cache);
  for (const match of source.matchAll(TYPE_ONLY_SPECIFIER)) {
    for (const file of importTargets(start, match[1] ?? '')) seen.add(posix(relative(root, file)));
  }
  for (const path of citedSources(model, source)) seen.add(path);
  return seen;
}

/** The repo-relative models that depend on any of the changed repo-relative files. */
export function affectedModels(
  root: string,
  models: readonly string[],
  changed: readonly string[],
): readonly string[] {
  if (changed.some((path) => AFFECTS_EVERY_MODEL.test(path))) return [...models];
  const touched = new Set(changed);
  const cache = new Map<string, string[]>();
  return models.filter((model) =>
    [...modelDependencies(root, model, cache)].some((path) => touched.has(path)),
  );
}

const git = (root: string, args: readonly string[]): string | undefined => {
  const result = spawnSync('git', [...args], { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return result.status === 0 ? result.stdout : undefined;
};

const checkerVersion = (packageJson: string | undefined): string | undefined => {
  if (packageJson === undefined) return undefined;
  return (JSON.parse(packageJson) as { devDependencies?: Record<string, string> }).devDependencies?.[
    'tla-ts'
  ];
};

export interface ChangeSet {
  readonly base: string;
  readonly files: readonly string[];
  /** The checker itself was upgraded, so earlier results no longer count. */
  readonly checkerChanged: boolean;
}

/**
 * Files that differ from where this work left `since` (default: the main
 * branch), committed or not. `undefined` when there is no such point.
 */
export function changesSince(root: string, since: string | undefined): ChangeSet | undefined {
  const refs = since === undefined ? ['origin/main', 'main'] : [since];
  const base = refs
    .map((ref) => git(root, ['merge-base', ref, 'HEAD'])?.trim())
    .find((found) => found !== undefined && found !== '');
  if (base === undefined) return undefined;
  const tracked = git(root, ['diff', '--name-only', '--no-renames', base]);
  const untracked = git(root, ['ls-files', '--others', '--exclude-standard']);
  if (tracked === undefined || untracked === undefined) return undefined;
  const files = `${tracked}\n${untracked}`.split('\n').filter((line) => line !== '');
  const before = checkerVersion(git(root, ['show', `${base}:package.json`]));
  const now = checkerVersion(readFileSync(join(root, 'package.json'), 'utf8'));
  return { base, files, checkerChanged: before !== now };
}
