/**
 * MODELED — mirrors `packages/platform/src/module-loader.ts`
 * (`resolveContainedEntry`). The module imports under TLA-ts, but
 * `resolveContainedEntry` calls host-reading `nodeFileSystem.realpathSync`
 * (backed by `node:fs`), which TLA-ts rejects at call time; the realpath +
 * separator-boundary containment rules are therefore reproduced over a finite
 * virtual filesystem.
 *
 * State: `caseId` selects one root/entry/virtual-filesystem case.
 * Bounds: 14 root/entry cases over a fixed POSIX virtual filesystem.
 * No constraints or symmetry reductions.
 * Exclusions: `importContainedModule` dynamic import and `?rev` mtime cache
 * busting, relative root inputs, non-POSIX path separators, real filesystem
 * races, filesystem error codes beyond ENOENT.
 */
type EntryCase =
  | 'root_symlink_inside'
  | 'exact_root_dot'
  | 'exact_root_empty'
  | 'missing_root'
  | 'parent_escape'
  | 'deep_escape'
  | 'absolute_entry'
  | 'sibling_prefix'
  | 'nested_inside'
  | 'missing_candidate'
  | 'symlink_file_escape'
  | 'symlink_dir_inside'
  | 'symlink_dir_escape'
  | 'double_dot_inside';

interface VirtualFile {
  readonly path: string;
  readonly real: string;
}

interface EntryCaseData {
  readonly rootInput: string;
  readonly rootReal: string | null;
  readonly entry: string;
  readonly files: readonly VirtualFile[];
  readonly expected: string | null;
}

let caseId: EntryCase = 'root_symlink_inside';

export const chooseCase = (next: EntryCase) => {
  caseId = next;
};

const ROOT_FILES: readonly VirtualFile[] = [
  { path: '/link/root', real: '/real/root' },
  { path: '/real/root', real: '/real/root' },
  { path: '/real/root/a', real: '/real/root/a' },
  { path: '/real/root/src/index.ts', real: '/real/root/src/index.ts' },
  { path: '/real/root/package.json', real: '/real/root/package.json' },
  { path: '/real/root/link', real: '/outside/secret' },
  { path: '/real/root/inner/a', real: '/real/root/sub/a' },
  { path: '/real/root/escape/a', real: '/outside/a' },
  { path: '/real/root2/a', real: '/real/root2/a' },
];

function dataFor(selected: EntryCase): EntryCaseData {
  if (selected === 'root_symlink_inside') {
    return {
      rootInput: '/link/root',
      rootReal: '/real/root',
      entry: 'a',
      files: ROOT_FILES,
      expected: '/real/root/a',
    };
  }
  if (selected === 'exact_root_dot') {
    return {
      rootInput: '/real/root',
      rootReal: '/real/root',
      entry: '.',
      files: ROOT_FILES,
      expected: '/real/root',
    };
  }
  if (selected === 'exact_root_empty') {
    return {
      rootInput: '/real/root',
      rootReal: '/real/root',
      entry: '',
      files: ROOT_FILES,
      expected: '/real/root',
    };
  }
  if (selected === 'missing_root') {
    return {
      rootInput: '/missing/root',
      rootReal: null,
      entry: 'a',
      files: ROOT_FILES,
      expected: null,
    };
  }
  if (selected === 'parent_escape') {
    return {
      rootInput: '/real/root',
      rootReal: '/real/root',
      entry: '../outside',
      files: ROOT_FILES,
      expected: null,
    };
  }
  if (selected === 'deep_escape') {
    return {
      rootInput: '/real/root',
      rootReal: '/real/root',
      entry: 'a/../../outside',
      files: ROOT_FILES,
      expected: null,
    };
  }
  if (selected === 'absolute_entry') {
    return {
      rootInput: '/real/root',
      rootReal: '/real/root',
      entry: '/etc/passwd',
      files: ROOT_FILES,
      expected: null,
    };
  }
  if (selected === 'sibling_prefix') {
    return {
      rootInput: '/real/root',
      rootReal: '/real/root',
      entry: '../root2/a',
      files: ROOT_FILES,
      expected: null,
    };
  }
  if (selected === 'nested_inside') {
    return {
      rootInput: '/real/root',
      rootReal: '/real/root',
      entry: 'src/index.ts',
      files: ROOT_FILES,
      expected: '/real/root/src/index.ts',
    };
  }
  if (selected === 'missing_candidate') {
    return {
      rootInput: '/real/root',
      rootReal: '/real/root',
      entry: 'missing.ts',
      files: ROOT_FILES,
      expected: null,
    };
  }
  if (selected === 'symlink_file_escape') {
    return {
      rootInput: '/real/root',
      rootReal: '/real/root',
      entry: 'link',
      files: ROOT_FILES,
      expected: null,
    };
  }
  if (selected === 'symlink_dir_inside') {
    return {
      rootInput: '/real/root',
      rootReal: '/real/root',
      entry: 'inner/a',
      files: ROOT_FILES,
      expected: '/real/root/sub/a',
    };
  }
  if (selected === 'symlink_dir_escape') {
    return {
      rootInput: '/real/root',
      rootReal: '/real/root',
      entry: 'escape/a',
      files: ROOT_FILES,
      expected: null,
    };
  }
  return {
    rootInput: '/real/root',
    rootReal: '/real/root',
    entry: 'src/../package.json',
    files: ROOT_FILES,
    expected: '/real/root/package.json',
  };
}

function normalizeSegments(path: string, base: readonly string[]): string[] {
  const segments: string[] = path.startsWith('/') ? [] : [...base];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') {
      if (segments.length > 0) segments.pop();
      continue;
    }
    segments.push(part);
  }
  return segments;
}

function resolvePath(base: string, entry: string): string {
  const baseSegments = normalizeSegments(base, []);
  const segments = normalizeSegments(entry, baseSegments);
  if (segments.length === 0) return '/';
  return `/${segments.join('/')}`;
}

function realpath(path: string, files: readonly VirtualFile[]): string | null {
  for (const file of files) {
    if (file.path === path) return file.real;
  }
  return null;
}

function resolveContainedEntryModeled(data: EntryCaseData): string | null {
  const rootReal = data.rootReal === null ? null : realpath(resolvePath('/', data.rootInput), data.files);
  if (rootReal === null) return null;
  const candidate = resolvePath(rootReal, data.entry);
  if (!(candidate === rootReal || candidate.startsWith(`${rootReal}/`))) return null;
  const candidateReal = realpath(candidate, data.files);
  if (candidateReal === null) return null;
  return candidateReal === rootReal || candidateReal.startsWith(`${rootReal}/`) ? candidateReal : null;
}

export const containmentRuleHoldsForEveryCase = () => {
  const data = dataFor(caseId);
  const result = resolveContainedEntryModeled(data);
  if (result === null) return true;
  if (data.rootReal === null) return false;
  return result === data.rootReal || result.startsWith(`${data.rootReal}/`);
};

export const currentCaseResolvesAsExpected = () =>
  resolveContainedEntryModeled(dataFor(caseId)) === dataFor(caseId).expected;

export const escapesAndBoundarySiblingsAreRejected = () => {
  const rejected: readonly EntryCase[] = [
    'missing_root',
    'parent_escape',
    'deep_escape',
    'absolute_entry',
    'sibling_prefix',
    'missing_candidate',
    'symlink_file_escape',
    'symlink_dir_escape',
  ];
  for (const selected of rejected) {
    if (resolveContainedEntryModeled(dataFor(selected)) !== null) return false;
  }
  return true;
};

export const containedSymlinkResolvesToRealTarget = () => {
  const inside = resolveContainedEntryModeled(dataFor('symlink_dir_inside'));
  const root = resolveContainedEntryModeled(dataFor('exact_root_dot'));
  return inside === '/real/root/sub/a' && root === '/real/root';
};

export const rootSymlinkIsResolvedBeforeContainment = () => {
  const viaLink = resolveContainedEntryModeled(dataFor('root_symlink_inside'));
  const direct = resolveContainedEntryModeled(dataFor('nested_inside'));
  return viaLink === '/real/root/a' && direct === '/real/root/src/index.ts';
};
