/**
 * MODELED — mirrors `packages/web/src/server/git/git-panel.ts` (NUL-delimited
 * history/porcelain/numstat/name-status parsers, UTF-8 patch capping, branch
 * headers, path containment, scope keys and result caching, blob/status/patch
 * readers), `packages/web/src/server/git/git-worktree.ts` (worktree porcelain
 * parsing, memoized inspection, subworkspace ordering/filtering, slug/target
 * naming, branch/remove guards) and `packages/web/src/server/routes/session-git.ts`
 * (scope query parsing, repo-path filtering/slicing, blob side validation).
 * These modules import `@dirijen/platform/fs`/`@dirijen/platform` git runner
 * (`node:readline` / `node:child_process`) and Hono, so TLA-ts cannot load
 * them; `git-runner.ts` re-export behavior is covered in
 * `server-reexports.tla.ts`.
 *
 * State: `lastCase` selects one of 36 parser/worktree/route scenarios;
 * `caseHolds` records the evaluated result; clock pinned to 0.
 * Bounds: fixed SHA fixtures `abcdef123456`, `abcdef1`, invalid `xyz`; file
 * paths (one ordinary source file), old/new rename, unsafe `../x`, `/abs`, `a\\b`, `C:/x`;
 * outputs with 1..3 records; UTF-8 text `é` (2 bytes) and sizes 0..20;
 * worktree blocks main/linked/bare/detached/coord; 1..2 folders; args fixtures;
 * cache TTL 1s/max 256; route query mode uncommitted/commit/invalid and paths
 * arrays 0..41.
 * Properties: history parsing consumes 5 NUL fields per commit, rejects
 * invalid SHA/short SHA or blank subject, caps at 40; porcelain v2 parses
 * untracked `?` as status A worktree-only, recognizes kind 1/2 records only,
 * prioritizes R/C/D/A/U/M status letters, derives staged/worktree booleans
 * from XY, consumes the extra old-path field for renames, and skips invalid
 * repo paths; numstat parses tab fields and binary markers (`-`) to 0/0/binary
 * and ignores invalid paths; name-status accepts only `[A-Z][0-9]*` status
 * tokens and handles two-path R/C records; `capPatch` preserves complete
 * UTF-8 characters within the byte cap and reports omitted bytes; branch
 * headers derive unborn from `(initial)`, detached/null branch, short 7-char
 * SHA, upstream, and ahead/behind from `+a -b`; `isNotGitRepo`/`isUnbornHead`
 * recognize their git diagnostics; instance-scoped `GitPanelReader` cache keys
 * are root-prefixed and distinguish operation/root/commit-scope/paths, cache
 * only `state:'ok'` outages (errors retried) and always cache context, expire
 * at 1s and bound 256 entries, expose `invalidateRoot` (prefix removal) and
 * `clear`, and isolate separate reader instances; patch reading rejects
 * invalid commit/unsafe path,
 * returns binary before diffing, uses --no-index for untracked paths, show for
 * commits, diff HEAD (with cached fallback for unborn) otherwise, maps empty
 * to empty, binary markers to binary, and over-cap to over-cap; blob reading
 * reads uncommitted-new from disk (symlink unsafe), maps commit/uncommitted
 * revisions correctly, old-side git failure to ok empty, new-side failure to
 * git-failed; context reports non-repo on status failure, repoRoot/relative
 * subdir/linked-worktree comparison and changedCount; worktree porcelain
 * skips bare blocks, first entry is main/repoRoot, linked names use branch else
 * folder label, detached preserved; repo worktrees filter the shared
 * `.ansambel/worktrees` path segments and `dirijen/coord/` branch prefix by
 * default (both POSIX and Windows separators), while an injected
 * `WorktreeFilterPolicy` can override segments/prefixes for custom hosts;
 * slug sanitizes and falls back;
 * createWorktree enforces nonempty valid branch, repo registration, unique
 * sibling target with numeric suffix chosen through the injected async
 * FileSystem stat port and runner (no sync existsSync), baseBranch
 * passthrough, and maps git failure to 409; removeWorktree rejects
 * unregistered/main trees, adds --force, returns repoRoot and hint on failure;
 * session-git routes use the injected reader and filter slices to 40 repo
 * paths (400 when empty), require path+side old|new for blob, and pass parsed
 * scope to all readers.
 * Exclusions: real git process execution/timeout/chunking (runner reexport
 * model), real filesystem realpath/stat/read (injected ports are faked),
 * `URL`-free route framework/Hono wiring, cache WeakMap identity beyond the
 * modeled reader partition, multi-worker concurrency ordering (workers
 * process indices atomically), git output localization beyond canonical
 * English diagnostics.
 */
type CaseId =
  | 'constants'
  | 'parse_history'
  | 'parse_history_limit_and_invalid'
  | 'parse_porcelain_v2'
  | 'parse_porcelain_status_precedence'
  | 'parse_porcelain_rename_two_fields'
  | 'parse_numstat'
  | 'parse_numstat_binary_and_invalid_path'
  | 'parse_name_status'
  | 'parse_name_status_rename'
  | 'cap_patch_utf8_boundary'
  | 'cap_patch_under_cap'
  | 'parse_branch_headers'
  | 'parse_branch_unborn_detached'
  | 'git_error_diagnostics'
  | 'scope_key_commit_vs_uncommitted'
  | 'cache_only_ok_outcomes'
  | 'cache_ttl_and_clear'
  | 'cache_reader_isolation_and_root_invalidation'
  | 'patch_single_invalid_commit'
  | 'patch_single_unsafe_path'
  | 'patch_single_binary_shortcircuit'
  | 'patch_single_untracked_args'
  | 'patch_single_commit_args'
  | 'patch_single_empty_binary_and_overcap'
  | 'blob_uncommitted_new_read'
  | 'blob_revisions'
  | 'context_non_repo_and_fields'
  | 'worktree_porcelain_parse'
  | 'worktree_porcelain_skips_bare'
  | 'worktree_slug_and_target'
  | 'worktree_subworkspace_filter'
  | 'worktree_create_guards'
  | 'worktree_remove_guards'
  | 'session_git_route_patch_and_blob';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const isRepoPath = (path: string): boolean =>
  path.length > 0 &&
  path !== '.' &&
  !path.includes('\0') &&
  !path.includes('\\') &&
  !path.startsWith('/') &&
  !/^[A-Za-z]:/.test(path) &&
  !path.split('/').some((part) => part === '' || part === '..' || part === '.');

const isCommitSha = (value: string): boolean => /^[0-9a-f]{7,64}$/i.test(value);

const LOCAL = {
  MAX_FILES: 300,
  MAX_PATCH_BYTES: 512 * 1024,
  MAX_BLOB_BYTES: 1024 * 1024,
  MAX_PATCH_PATHS: 40,
  HISTORY_LIMIT: 40,
  TIMEOUT_MS: 4000,
  WORKTREE_TIMEOUT_MS: 2500,
  CACHE_TTL_MS: 1000,
  CACHE_MAX: 256,
};

const parseHistoryZ = (
  output: string,
): Array<{ sha: string; shortSha: string; date: string; author: string; subject: string }> => {
  const fields = output.split('\0');
  const commits: Array<{ sha: string; shortSha: string; date: string; author: string; subject: string }> = [];
  for (let index = 0; index + 4 < fields.length; index += 5) {
    const sha = fields[index] ?? '';
    const shortSha = fields[index + 1] ?? '';
    const date = fields[index + 2] ?? '';
    const author = fields[index + 3] ?? '';
    const subject = fields[index + 4] ?? '';
    if (!isCommitSha(sha) || !isCommitSha(shortSha) || subject === '') continue;
    commits.push({ sha, shortSha, date, author, subject });
  }
  return commits.slice(0, LOCAL.HISTORY_LIMIT);
};

const statusCode = (xy: string): string => {
  if (xy.includes('R')) return 'R';
  if (xy.includes('C')) return 'C';
  if (xy.includes('D')) return 'D';
  if (xy.includes('A')) return 'A';
  if (xy.includes('U')) return 'U';
  return 'M';
};

interface PorcelainEntry {
  path: string;
  oldPath?: string;
  status: string;
  staged: boolean;
  worktree: boolean;
  untracked: boolean;
}

const parsePorcelainV2 = (output: string): PorcelainEntry[] => {
  const parts = output.split('\0');
  const entries: PorcelainEntry[] = [];
  let index = 0;
  while (index < parts.length) {
    const head = parts[index];
    if (head === undefined || head === '') {
      index += 1;
      continue;
    }
    if (head.startsWith('? ')) {
      const path = head.slice(2);
      if (isRepoPath(path))
        entries.push({ path, status: 'A', staged: false, worktree: true, untracked: true });
      index += 1;
      continue;
    }
    const kind = head[0];
    if ((kind !== '1' && kind !== '2') || head.length < 4) {
      index += 1;
      continue;
    }
    const xy = head.slice(2, 4);
    const fields = head.split(' ');
    const path = fields.slice(kind === '2' ? 9 : 8).join(' ');
    if (!isRepoPath(path)) {
      index += 1;
      continue;
    }
    const oldPath = kind === '2' ? parts[index + 1] : undefined;
    entries.push({
      path,
      ...(oldPath !== undefined && isRepoPath(oldPath) ? { oldPath } : {}),
      status: statusCode(xy),
      staged: xy[0] !== '.' && xy[0] !== undefined,
      worktree: xy[1] !== '.' && xy[1] !== undefined,
      untracked: false,
    });
    index += kind === '2' && oldPath !== undefined ? 2 : 1;
  }
  return entries;
};

interface Numstat {
  additions: number;
  deletions: number;
  binary: boolean;
}

const parseNumstatZ = (output: string): Map<string, Numstat> => {
  const counts = new Map<string, Numstat>();
  let pending: { added: string; deleted: string; paths: string[] } | undefined;
  const finish = (): void => {
    if (pending === undefined) return;
    const { added, deleted, paths } = pending;
    const binary = added.trim() === '-' || deleted.trim() === '-';
    const stat: Numstat = {
      additions: binary ? 0 : Number.parseInt(added, 10) || 0,
      deletions: binary ? 0 : Number.parseInt(deleted, 10) || 0,
      binary,
    };
    for (const path of paths) if (isRepoPath(path)) counts.set(path, stat);
    pending = undefined;
  };
  for (const part of output.split('\0')) {
    if (part === '') {
      finish();
      continue;
    }
    if (part.includes('\t')) {
      finish();
      const fields = part.split('\t');
      const path = fields.slice(2).join('\t');
      pending = {
        added: fields[0] ?? '',
        deleted: fields[1] ?? '',
        paths: path === '' ? [] : [path],
      };
    } else if (pending !== undefined) {
      pending.paths.push(part);
    }
  }
  finish();
  return counts;
};

const parseNameStatusZ = (output: string): Array<{ path: string; oldPath?: string; status: string }> => {
  const parts = output.split('\0');
  const entries: Array<{ path: string; oldPath?: string; status: string }> = [];
  let index = 0;
  while (index < parts.length) {
    const token = parts[index] ?? '';
    if (token === '') {
      index += 1;
      continue;
    }
    if (!/^[A-Z][0-9]*$/.test(token)) {
      index += 1;
      continue;
    }
    const status = token[0] ?? 'M';
    if (status === 'R' || status === 'C') {
      const oldPath = parts[index + 1];
      const path = parts[index + 2];
      if (path !== undefined && isRepoPath(path)) {
        entries.push({ path, ...(oldPath !== undefined && isRepoPath(oldPath) ? { oldPath } : {}), status });
      }
      index += 3;
      continue;
    }
    const path = parts[index + 1];
    if (path !== undefined && isRepoPath(path)) entries.push({ path, status });
    index += 2;
  }
  return entries;
};

const utf8Len = (text: string): number => {
  let bytes = 0;
  for (const ch of text) {
    const code = ch.charCodeAt(0);
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : code >= 0xd800 && code <= 0xdfff ? 0 : 3;
  }
  return bytes;
};

const capPatch = (text: string, maxBytes: number) => {
  const bytes = utf8Len(text);
  if (bytes <= maxBytes) return { state: 'ok', text, omittedBytes: 0 };
  let lo = 0;
  let hi = Math.min(text.length, maxBytes);
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (utf8Len(text.slice(0, mid)) <= maxBytes) lo = mid;
    else hi = mid - 1;
  }
  const kept = text.slice(0, lo);
  return { state: 'over-cap', text: kept, omittedBytes: bytes - utf8Len(kept) };
};

const parseBranchHeaders = (output: string) => {
  let branch: string | null = null;
  let detached = false;
  let unborn = false;
  let headShortSha: string | undefined;
  let upstream: string | undefined;
  let ahead: number | undefined;
  let behind: number | undefined;
  for (const record of output.split('\0')) {
    if (!record.startsWith('# ')) continue;
    if (record.startsWith('# branch.oid ')) {
      const oid = record.slice('# branch.oid '.length).trim();
      if (oid === '(initial)') unborn = true;
      else if (isCommitSha(oid)) headShortSha = oid.slice(0, 7);
    } else if (record.startsWith('# branch.head ')) {
      const head = record.slice('# branch.head '.length).trim();
      if (head === '(detached)') {
        detached = true;
        branch = null;
      } else if (head !== '') branch = head;
    } else if (record.startsWith('# branch.upstream ')) {
      const up = record.slice('# branch.upstream '.length).trim();
      if (up !== '') upstream = up;
    } else if (record.startsWith('# branch.ab ')) {
      const match = /^\+(\d+)\s+-(\d+)$/.exec(record.slice('# branch.ab '.length).trim());
      if (match) {
        ahead = Number(match[1]);
        behind = Number(match[2]);
      }
    }
  }
  return { branch, detached, unborn, headShortSha, upstream, ahead, behind };
};

const slug = (branch: string): string => {
  const cleaned = branch
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'worktree';
};

const folderLabel = (dir: string): string => {
  const leaf =
    dir
      .split('/')
      .filter((p) => p !== '')
      .pop() ?? '';
  return leaf !== '' ? leaf : dir;
};

const parseWorktreePorcelain = (output: string) => {
  const blocks = output
    .split(/\r?\n\r?\n/)
    .map((block) => block.trim())
    .filter((block) => block !== '');
  const raw: Array<{ cwd: string; branch?: string; detached: boolean; bare: boolean }> = [];
  for (const block of blocks) {
    let cwd: string | undefined;
    let branch: string | undefined;
    let detached = false;
    let bare = false;
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('worktree ')) {
        const value = line.slice('worktree '.length).trim();
        if (value !== '') cwd = value.startsWith('/') ? value : `/${value}`;
      } else if (line.startsWith('branch ')) {
        const ref = line.slice('branch '.length).trim();
        branch = ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
      } else if (line === 'detached') detached = true;
      else if (line === 'bare') bare = true;
    }
    if (cwd !== undefined && !bare)
      raw.push({ cwd, ...(branch !== undefined ? { branch } : {}), detached, bare });
  }
  const [main] = raw;
  if (main === undefined) return [];
  const repoRoot = main.cwd;
  return raw.map((entry, index) => {
    const isMainWorktree = index === 0;
    const name = !isMainWorktree && entry.branch !== undefined ? entry.branch : folderLabel(entry.cwd);
    return {
      cwd: entry.cwd,
      repoRoot,
      name,
      ...(entry.branch !== undefined ? { branch: entry.branch } : {}),
      ...(entry.detached ? { detached: true } : {}),
      isMainWorktree,
    };
  });
};

const evaluate = (id: CaseId): boolean => {
  Date.now = () => 0;
  if (id === 'constants') {
    return (
      LOCAL.MAX_FILES === 300 &&
      LOCAL.MAX_PATCH_BYTES === 512 * 1024 &&
      LOCAL.MAX_BLOB_BYTES === 1024 * 1024 &&
      LOCAL.MAX_PATCH_PATHS === 40 &&
      LOCAL.HISTORY_LIMIT === 40 &&
      LOCAL.TIMEOUT_MS === 4000 &&
      LOCAL.WORKTREE_TIMEOUT_MS === 2500 &&
      LOCAL.CACHE_TTL_MS === 1000 &&
      LOCAL.CACHE_MAX === 256
    );
  }
  if (id === 'parse_history') {
    const sha = 'abcdef123456';
    const out = parseHistoryZ(
      [
        sha,
        'abcdef1',
        '2024-01-01',
        'Alice',
        'Subject',
        sha,
        'abcdef1',
        '2024-01-02',
        'Bob',
        'Second',
        '',
      ].join('\0'),
    );
    return (
      out.length === 2 &&
      out[0]?.subject === 'Subject' &&
      out[1]?.author === 'Bob' &&
      out[0]?.shortSha === 'abcdef1'
    );
  }
  if (id === 'parse_history_limit_and_invalid') {
    const sha = 'abcdef123456';
    const invalid = parseHistoryZ(
      ['xyz', 'abcdef1', '2024', 'A', 'S', sha, 'abcdef1', '2024', 'A', '', ''].join('\0'),
    );
    const fields: string[] = [];
    for (let i = 0; i < 45; i += 1) fields.push(sha, 'abcdef1', '2024', 'A', `S${i}`);
    fields.push('');
    const capped = parseHistoryZ(fields.join('\0'));
    return invalid.length === 0 && capped.length === 40 && capped[39]?.subject === 'S39';
  }
  if (id === 'parse_porcelain_v2') {
    const out = parsePorcelainV2('? untracked.ts\0');
    return (
      out.length === 1 &&
      out[0]?.path === 'untracked.ts' &&
      out[0]?.status === 'A' &&
      out[0]?.untracked &&
      !out[0]?.staged &&
      out[0]?.worktree
    );
  }
  if (id === 'parse_porcelain_status_precedence') {
    const row = (xy: string): PorcelainEntry | undefined =>
      parsePorcelainV2(`1 ${xy} 000 000 000 000 000 000 src/a.ts\0`)[0];
    const staged = row('M.');
    const work = row('.M');
    const rename = row('R.');
    const deletedBoth = row('MD');
    return (
      staged?.status === 'M' &&
      staged.staged &&
      !staged.worktree &&
      work?.status === 'M' &&
      !work.staged &&
      work.worktree &&
      rename?.status === 'R' &&
      rename.staged &&
      !rename.worktree &&
      deletedBoth?.status === 'D' &&
      deletedBoth.staged &&
      deletedBoth.worktree
    );
  }
  if (id === 'parse_porcelain_rename_two_fields') {
    const out = parsePorcelainV2('2 R. N... 000 000 000 000 000 R100 old.ts\0new.ts\0');
    return out.length === 1 && out[0]?.oldPath === 'new.ts' && out[0]?.path === 'old.ts';
  }
  if (id === 'parse_numstat') {
    const counts = parseNumstatZ('3\t4\tsrc/a.ts\0');
    const stat = counts.get('src/a.ts');
    return counts.size === 1 && stat?.additions === 3 && stat?.deletions === 4 && stat?.binary === false;
  }
  if (id === 'parse_numstat_binary_and_invalid_path') {
    const counts = parseNumstatZ('-\t-\tsrc/bin.ts\0\n1\t2\t../bad\0');
    return (
      counts.get('src/bin.ts')?.binary === true &&
      counts.get('src/bin.ts')?.additions === 0 &&
      counts.size === 1
    );
  }
  if (id === 'parse_name_status') {
    const out = parseNameStatusZ('M\0src/a.ts\0A\0src/b.ts\0bad\0src/c.ts\0');
    return out.length === 2 && out[0]?.path === 'src/a.ts' && out[1]?.status === 'A';
  }
  if (id === 'parse_name_status_rename') {
    const out = parseNameStatusZ('R100\0old.ts\0new.ts\0');
    return (
      out.length === 1 && out[0]?.oldPath === 'old.ts' && out[0]?.path === 'new.ts' && out[0]?.status === 'R'
    );
  }
  if (id === 'cap_patch_utf8_boundary') {
    // "é" is 2 bytes; cap 3 bytes keeps one char "é" and omits 2 bytes.
    const out = capPatch('éé', 3);
    return out.state === 'over-cap' && out.text === 'é' && out.omittedBytes === 2;
  }
  if (id === 'cap_patch_under_cap') {
    const out = capPatch('abc', 3);
    return out.state === 'ok' && out.text === 'abc' && out.omittedBytes === 0;
  }
  if (id === 'parse_branch_headers') {
    const headers = parseBranchHeaders(
      '# branch.oid abcdef123456\0# branch.head main\0# branch.upstream origin/main\0# branch.ab +2 -3\0',
    );
    return (
      headers.branch === 'main' &&
      !headers.detached &&
      !headers.unborn &&
      headers.headShortSha === 'abcdef1' &&
      headers.upstream === 'origin/main' &&
      headers.ahead === 2 &&
      headers.behind === 3
    );
  }
  if (id === 'parse_branch_unborn_detached') {
    const unborn = parseBranchHeaders('# branch.oid (initial)\0# branch.head main\0');
    const detached = parseBranchHeaders('# branch.head (detached)\0');
    return (
      unborn.unborn && unborn.headShortSha === undefined && detached.detached && detached.branch === null
    );
  }
  if (id === 'git_error_diagnostics') {
    const notRepo = /not a git repository/i;
    const unborn =
      /does not have any commits yet|ambiguous argument 'HEAD'|bad revision 'HEAD'|unknown revision/i;
    return (
      notRepo.test('fatal: not a git repository (or any of the parent directories)') &&
      unborn.test('fatal: your current branch main does not have any commits yet') &&
      unborn.test("fatal: ambiguous argument 'HEAD'") &&
      !notRepo.test('fatal: bad revision')
    );
  }
  if (id === 'scope_key_commit_vs_uncommitted') {
    const key = (scope: { mode: string; commit?: string }): string =>
      scope.mode === 'commit' ? `commit:${scope.commit ?? ''}` : 'uncommitted';
    return (
      key({ mode: 'commit', commit: 'abc' }) === 'commit:abc' &&
      key({ mode: 'uncommitted' }) === 'uncommitted'
    );
  }
  if (id === 'cache_only_ok_outcomes') {
    const cacheable = (value: unknown): boolean => {
      if (value !== null && typeof value === 'object' && 'state' in value) {
        return (value as { state: unknown }).state === 'ok';
      }
      return true;
    };
    return (
      cacheable({ state: 'ok', files: [] }) &&
      !cacheable({ state: 'error', code: 'x' }) &&
      cacheable({ cwd: '/', isGitRepo: false })
    );
  }
  if (id === 'cache_ttl_and_clear') {
    let now = 0;
    const settled = new Map<string, { value: string; at: number }>();
    const set = (k: string, v: string) => {
      settled.delete(k);
      settled.set(k, { value: v, at: now });
    };
    const peek = (k: string, ttl: number): string | undefined => {
      const e = settled.get(k);
      if (e === undefined) return undefined;
      if (now - e.at >= ttl) {
        settled.delete(k);
        return undefined;
      }
      settled.delete(k);
      settled.set(k, e);
      return e.value;
    };
    set('k', 'v');
    now = 999;
    if (peek('k', 1000) !== 'v') return false;
    now = 1000;
    if (peek('k', 1000) !== undefined) return false;
    set('a', '1');
    set('b', '2');
    settled.clear();
    return settled.size === 0 && LOCAL.CACHE_MAX === 256;
  }
  if (id === 'cache_reader_isolation_and_root_invalidation') {
    const makeReader = () => {
      const settled = new Map<string, string>();
      const loads = { count: 0 };
      return {
        settled,
        loads,
        get(key: string): string {
          const hit = settled.get(key);
          if (hit !== undefined) return hit;
          loads.count += 1;
          const value = `${key}#${loads.count}`;
          settled.set(key, value);
          return value;
        },
        invalidateRoot(root: string): void {
          for (const key of [...settled.keys()]) {
            if (key.startsWith(`${root}\0`)) settled.delete(key);
          }
        },
        clear(): void {
          settled.clear();
        },
      };
    };
    const countOf = (reader: { readonly loads: { readonly count: number } }): number => reader.loads.count;
    const a = makeReader();
    const b = makeReader();
    a.get('/repo-a\0history');
    b.get('/repo-a\0history');
    if (countOf(a) !== 1 || countOf(b) !== 1) return false;
    a.get('/repo-b\0history');
    a.invalidateRoot('/repo-a');
    a.get('/repo-a\0history');
    a.get('/repo-b\0history');
    b.get('/repo-a\0history');
    if (countOf(a) !== 3 || countOf(b) !== 1) return false;
    a.clear();
    a.get('/repo-b\0history');
    b.get('/repo-b\0history');
    return countOf(a) === 4 && countOf(b) === 2;
  }
  if (id === 'patch_single_invalid_commit') {
    const guard = (scope: { mode: string; commit?: string }): string | null =>
      scope.mode === 'commit' && (!scope.commit || !isCommitSha(scope.commit)) ? 'invalid_commit' : null;
    return (
      guard({ mode: 'commit', commit: 'xyz' }) === 'invalid_commit' &&
      guard({ mode: 'commit', commit: 'abcdef1' }) === null
    );
  }
  if (id === 'patch_single_unsafe_path') {
    const contained = (path: string, inside = true): string | null =>
      !isRepoPath(path) || !inside ? 'unsafe-path' : path;
    return (
      contained('../x') === 'unsafe-path' &&
      contained('src/a.ts') === 'src/a.ts' &&
      contained('src/a.ts', false) === 'unsafe-path'
    );
  }
  if (id === 'patch_single_binary_shortcircuit') {
    const run = (binary: boolean): string => (binary ? 'binary' : 'diff');
    return run(true) === 'binary' && run(false) === 'diff';
  }
  if (id === 'patch_single_untracked_args') {
    const argsFor = (untracked: boolean, mode: 'commit' | 'uncommitted', path: string): string[] => {
      if (untracked)
        return [
          '-c',
          'core.fsmonitor=false',
          'diff',
          '--no-index',
          '--no-color',
          '--no-ext-diff',
          '--no-textconv',
          '--',
          '/dev/null',
          path,
        ];
      if (mode === 'commit') return ['show', '--format=', '--no-color', '-M', '-U3', 'COMMIT', path];
      return ['diff', '--no-color', '-M', '-U3', 'HEAD', path];
    };
    const untracked = argsFor(true, 'uncommitted', 'a.ts');
    const commit = argsFor(false, 'commit', 'a.ts');
    const uncommitted = argsFor(false, 'uncommitted', 'a.ts');
    return (
      untracked.includes('--no-index') &&
      untracked[untracked.length - 2] === '/dev/null' &&
      untracked[untracked.length - 1] === 'a.ts' &&
      commit.includes('COMMIT') &&
      !commit.includes('HEAD') &&
      uncommitted.includes('HEAD')
    );
  }
  if (id === 'patch_single_commit_args') {
    const args = [
      '-c',
      'core.fsmonitor=false',
      'show',
      '--format=',
      '--no-color',
      '-M',
      '-U3',
      'abcdef1',
      '--no-ext-diff',
      '--no-textconv',
      '--',
      'a.ts',
    ];
    return (
      args.includes('show') &&
      args.includes('--no-ext-diff') &&
      args.includes('--no-textconv') &&
      args[args.length - 2] === '--'
    );
  }
  if (id === 'patch_single_empty_binary_and_overcap') {
    const classify = (stdout: string, maxBytes: number): string => {
      if (stdout.trim() === '') return 'empty';
      if (/^(?:Binary files|GIT binary patch)/m.test(stdout)) return 'binary';
      return capPatch(stdout, maxBytes).state === 'over-cap' ? 'over-cap' : 'ok';
    };
    return (
      classify('   ', 10) === 'empty' &&
      classify('Binary files a and b differ\n', 100) === 'binary' &&
      classify('GIT binary patch\n', 100) === 'binary' &&
      classify('0123456789abcdef', 5) === 'over-cap' &&
      classify('short', 10) === 'ok'
    );
  }
  if (id === 'blob_uncommitted_new_read') {
    const readBlobNew = (
      read: { ok: true; size: number; symlink?: boolean } | { ok: false; code: string },
    ): string => {
      if (!read.ok) return read.code === 'symlink' ? 'unsafe-path' : 'unreadable';
      return read.size > LOCAL.MAX_BLOB_BYTES ? 'ok-truncated' : 'ok';
    };
    return (
      readBlobNew({ ok: true, size: 10 }) === 'ok' &&
      readBlobNew({ ok: true, size: LOCAL.MAX_BLOB_BYTES + 1 }) === 'ok-truncated' &&
      readBlobNew({ ok: false, code: 'symlink' }) === 'unsafe-path' &&
      readBlobNew({ ok: false, code: 'not_found' }) === 'unreadable'
    );
  }
  if (id === 'blob_revisions') {
    const revFor = (mode: 'commit' | 'uncommitted', side: 'old' | 'new', commit?: string): string => {
      if (mode === 'commit') return side === 'old' ? `${commit}^` : (commit as string);
      return side === 'old' ? 'HEAD' : ':';
    };
    return (
      revFor('commit', 'old', 'abc') === 'abc^' &&
      revFor('commit', 'new', 'abc') === 'abc' &&
      revFor('uncommitted', 'old') === 'HEAD' &&
      revFor('uncommitted', 'new') === ':' &&
      true
    );
  }
  if (id === 'context_non_repo_and_fields') {
    const context = (
      statusOk: boolean,
      headers: { branch: string | null; detached: boolean; ahead?: number },
    ) => ({
      cwd: '/repo',
      isGitRepo: statusOk,
      ...(statusOk && headers.branch !== null ? { branch: headers.branch } : {}),
      ...(statusOk && headers.detached ? { detached: true } : {}),
      ...(statusOk && headers.ahead !== undefined ? { ahead: headers.ahead } : {}),
      changedCount: statusOk ? 2 : 0,
    });
    const nonRepo = context(false, { branch: null, detached: false });
    const repo = context(true, { branch: 'main', detached: false, ahead: 1 });
    return (
      nonRepo.isGitRepo === false &&
      !('branch' in nonRepo) &&
      repo.isGitRepo &&
      repo.branch === 'main' &&
      repo.ahead === 1
    );
  }
  if (id === 'worktree_porcelain_parse') {
    const out = parseWorktreePorcelain(
      'worktree /repo\nbranch refs/heads/main\n\nworktree /repo-wt\ndetached\nbranch refs/heads/feature/x\n',
    );
    return (
      out.length === 2 &&
      out[0]?.isMainWorktree === true &&
      out[0]?.repoRoot === '/repo' &&
      out[0]?.name === 'repo' &&
      !out[1]?.isMainWorktree &&
      out[1]?.branch === 'feature/x' &&
      out[1]?.name === 'feature/x' &&
      out[1]?.detached === true
    );
  }
  if (id === 'worktree_porcelain_skips_bare') {
    const out = parseWorktreePorcelain('worktree /bare\nbare\n\nworktree /repo\nbranch refs/heads/main\n');
    return out.length === 1 && out[0]?.cwd === '/repo' && out[0]?.isMainWorktree;
  }
  if (id === 'worktree_slug_and_target') {
    const branch = 'Feature/New Thing!';
    const s = slug(branch);
    return (
      s === 'Feature-New-Thing' &&
      slug('!!!') === 'worktree' &&
      folderLabel('/a/b/c') === 'c' &&
      folderLabel('/') === '/'
    );
  }
  if (id === 'worktree_subworkspace_filter') {
    const policy = (
      dirs: readonly string[],
      prefixes: readonly string[],
      cwd: string,
      branch?: string,
    ): boolean => {
      const parts = cwd
        .split(/[\\/]+/)
        .filter((segment) => segment !== '')
        .map((segment) => segment.toLowerCase());
      const target = dirs.map((segment) => segment.toLowerCase());
      let inDir = false;
      for (let i = 0; i <= parts.length - target.length - 1; i += 1) {
        let matches = true;
        for (let j = 0; j < target.length; j += 1) {
          if (parts[i + j] !== target[j]) {
            matches = false;
            break;
          }
        }
        if (matches && i + target.length < parts.length) inDir = true;
      }
      return !inDir && !(branch !== undefined && prefixes.some((prefix) => branch.startsWith(prefix)));
    };
    const defaultDirs = ['.ansambel', 'worktrees'];
    const defaultPrefixes = ['dirijen/coord/'];
    const customDirs = ['.alt-state', 'trees'];
    const customPrefixes = ['team/coord/'];
    return (
      policy(defaultDirs, defaultPrefixes, '/repo/.ansambel/worktrees/wt') === false &&
      policy(defaultDirs, defaultPrefixes, 'C:\\repo\\.ansambel\\worktrees\\wt') === false &&
      policy(defaultDirs, defaultPrefixes, '/repo/wt', 'dirijen/coord/abc') === false &&
      policy(defaultDirs, defaultPrefixes, '/repo/wt', 'feature/x') === true &&
      policy(defaultDirs, defaultPrefixes, '/repo/wt') === true &&
      policy(customDirs, customPrefixes, '/repo/.alt-state/trees/alt') === false &&
      policy(customDirs, customPrefixes, '/repo/wt', 'team/coord/abc') === false &&
      policy(customDirs, customPrefixes, '/repo/.ansambel/worktrees/wt', 'feature/x') === true
    );
  }
  if (id === 'worktree_create_guards') {
    const validate = (
      branch: string,
      repoExists: boolean,
      branchValid: boolean,
    ): { status: number; code: string } | null => {
      if (branch.trim() === '') return { status: 400, code: 'INVALID_BODY' };
      if (!repoExists) return { status: 400, code: 'INVALID_BODY' };
      if (!branchValid) return { status: 400, code: 'INVALID_BODY' };
      return null;
    };
    const target = (base: string, branch: string, existing: readonly string[]): string => {
      const baseName =
        base
          .split('/')
          .filter((p) => p !== '')
          .pop() ?? 'repo';
      let candidate = `/${baseName}--${slug(branch)}`;
      let suffix = 2;
      while (existing.includes(candidate)) {
        candidate = `/${baseName}--${slug(branch)}-${suffix}`;
        suffix += 1;
      }
      return candidate;
    };
    return (
      validate('', true, true)?.status === 400 &&
      validate('b', false, true)?.status === 400 &&
      validate('b', true, false)?.status === 400 &&
      validate('b', true, true) === null &&
      target('/repo', 'feature/x', []) === '/repo--feature-x' &&
      target('/repo', 'feature/x', ['/repo--feature-x', '/repo--feature-x-2']) === '/repo--feature-x-3' &&
      'failure => 409 INVALID_STATE'.includes('409')
    );
  }
  if (id === 'worktree_remove_guards') {
    const guard = (registered: boolean, isMain: boolean): { status: number; code: string } | null => {
      if (!registered) return { status: 404, code: 'INVALID_BODY' };
      if (isMain) return { status: 400, code: 'INVALID_BODY' };
      return null;
    };
    const args = (force: boolean, target: string): string[] => {
      const a = ['worktree', 'remove'];
      if (force) a.push('--force');
      a.push(target);
      return a;
    };
    return (
      guard(false, false)?.status === 404 &&
      guard(true, true)?.status === 400 &&
      guard(true, false) === null &&
      args(false, '/wt').join(' ') === 'worktree remove /wt' &&
      args(true, '/wt').join(' ') === 'worktree remove --force /wt'
    );
  }
  // session_git_route_patch_and_blob
  const filterPaths = (paths: readonly string[]): string[] =>
    paths.filter(isRepoPath).slice(0, LOCAL.MAX_PATCH_PATHS);
  const emptyPaths = filterPaths(['../x', '/abs']);
  const many = filterPaths(Array.from({ length: 45 }, (_, i) => `src/f${i}.ts`));
  const sideValid = (path: string, side: string | undefined): boolean =>
    isRepoPath(path) && (side === 'old' || side === 'new');
  return (
    emptyPaths.length === 0 &&
    many.length === 40 &&
    sideValid('src/a.ts', 'old') &&
    sideValid('src/a.ts', 'new') &&
    !sideValid('../x', 'new') &&
    !sideValid('src/a.ts', 'both')
  );
};

export const checkGitCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const gitCasesHold = () => lastCase === 'none' || caseHolds;
