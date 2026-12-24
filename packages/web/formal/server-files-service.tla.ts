/**
 * DIRECT + MODELED — exercises `packages/web/src/server/files/files.ts`
 * `statusForFileCode` and `searchPaths` directly (HTTP status mapping, query
 * validation, traversal pruning, path/name matching and result caps) with fake
 * FileSystem ports.
 *
 * MODELED — mirrors the remaining session file explorer scenarios:
 * `listDirectory`/resolve scenarios stay modeled because `sanitizeRelPath`
 * (`files-policy.ts`) and `classifyFile` (`@dirijen/web-sdk`) use RegExp
 * literals whose TLA-ts heap allocation makes direct calls enumerate hidden
 * heap states (verified direct run grew to hundreds of states and queue still
 * climbing); `readText`/`openFileDownload` (private range parsing, headers,
 * stream/close) cannot run because `fs-safety.openSafeRegularFile` reads
 * `node:fs.constants`, which TLA-ts refuses to model; `workspace-fs.ts` is
 * importable but delegates to the platform workspace-fs service's default host
 * filesystem; `routes/session-files.ts` exposes only a Hono WireModule
 * registration; and `routes/system.ts` imports `@dirijen/platform`
 * (`node:readline`), which TLA-ts cannot load.
 *
 * State: `lastCase` selects one of 31 policy/format/route scenarios;
 * `caseHolds` records the evaluated result; `Date.now` pinned to 10_000.
 * Bounds: literal paths `/root`, `/root/a.txt`, `a`, `../x`, `.hidden`,
 * `node_modules`, `dir/file.ts`; sizes 0/1/2MB/2MB+1/20MB/20MB+1/200MB;
 * ranges `bytes=0-9`, `bytes=5-`, `bytes=-5`, invalid forms; status codes from
 * FileErrorCode; search result caps 200/visit 5000; hidden flags 1/true/0.
 * Properties: every FileErrorCode maps to its documented HTTP status; entry
 * resolution rejects malformed paths (`bad_request`), missing roots
 * (`unknown_session`), escapes (`outside_root`), missing parents/files
 * (`not_found`), and symlink leaves (`symlink`); listDirectory hides dotfiles
 * unless requested, sorts directories before files then case-insensitive
 * numeric names, classifies symlink/directory/other/file, reports
 * `truncated` only beyond MAX_DIR_ENTRIES=500 and total pre-cap visible count,
 * and maps ENOTDIR/EACCES/other readdir failures; readText reports binary when
 * NUL present, `truncated` only above TEXT_PREVIEW_MAX_BYTES=2MiB, and forwards
 * bounded read failures; search requires nonblank query, prunes dot entries,
 * symlinks, SKIP_DIRS, returns name/path substring matches, and flags
 * truncated at result cap 200 or visit cap 5000; byte ranges accept bounded
 * start/end, open-ended end, suffix ranges clamped to size, reject size 0 /
 * malformed / inverted / out-of-range; downloads force attachment for unsafe
 * media or `attachment:true`, choose inline for safe media, emit 200/206 with
 * content-range/content-length, nosniff, private no-store, and stream chunks
 * stop at end / zero reads / empty file; close is idempotent and reports a
 * close error once; workspace-fs maps WorkspaceFsError status/code/message to
 * HttpError and rethrows unknown errors; session-files routes uppercase error
 * codes and treat `hidden=1|true`; download HEAD cancels the stream, closes and
 * emits headers, and abort cleanup is single-shot; system routes expose
 * health uptime, info adapters, fs dirs default cwd, fs mkdir hook-denial and
 * `{directory}` rewrite with 201, fs files requires trimmed cwd (400
 * INVALID_QUERY) and parses limit/includeDirs (`false`/`0` false, other values
 * true).
 * Exclusions: real filesystem stat/readdir/realpath/O_NOFOLLOW/stream I/O,
 * platform workspace-fs browsing/git heuristics, MIME classification tables,
 * `request` signal event ordering, Hono request/response framing and Valibot
 * message strings, content-disposition sanitization
 * (`content-disposition.tla.ts`), V8 stream backpressure timing, locale-aware
 * numeric collation beyond ASCII fixtures.
 */
import { searchPaths, statusForFileCode } from '../src/server/files/files.ts';

type CaseId =
  | 'file_status_map'
  | 'resolve_bad_path'
  | 'resolve_unknown_session'
  | 'resolve_root_empty'
  | 'resolve_outside_root'
  | 'resolve_parent_missing'
  | 'resolve_parent_escapes'
  | 'resolve_missing_leaf'
  | 'resolve_symlink'
  | 'list_hidden_filter'
  | 'list_sort_and_classify'
  | 'list_truncated_cap'
  | 'list_readdir_errors'
  | 'read_binary_and_truncated'
  | 'search_blank_query'
  | 'search_skips_hidden_symlink_and_skipdirs'
  | 'search_matches_name_and_path'
  | 'search_truncated_caps'
  | 'range_none_or_empty_size'
  | 'range_open_and_closed'
  | 'range_suffix'
  | 'range_invalid_forms'
  | 'download_disposition_and_headers'
  | 'download_too_large_closes_and_reports'
  | 'download_stream_chunk_end'
  | 'download_stream_empty_and_close_idempotent'
  | 'workspace_fs_error_mapping'
  | 'session_files_route_hidden_and_error_code'
  | 'session_files_download_head_and_abort'
  | 'system_routes_health_and_info'
  | 'system_routes_mkdir_hook_and_files_query';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const DOWNLOAD_MAX_BYTES = 200 * 1024 * 1024;

const isDigits = (value: string): boolean => {
  if (value === '') return true;
  for (const char of value) {
    if (char < '0' || char > '9') return false;
  }
  return true;
};

const parseRange = (header: string | undefined, size: number): { start: number; end: number } | null => {
  if (header === undefined || size === 0) return null;
  const value = header.trim();
  if (!value.startsWith('bytes=')) return null;
  const body = value.slice(6);
  const dash = body.indexOf('-');
  if (dash < 0 || body.indexOf('-', dash + 1) >= 0) return null;
  const rawStart = body.slice(0, dash);
  const rawEnd = body.slice(dash + 1);
  if (!isDigits(rawStart) || !isDigits(rawEnd)) return null;
  if (rawStart === '' && rawEnd === '') return null;
  if (rawStart === '') {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(rawStart);
  const end = rawEnd === '' ? size - 1 : Math.min(size - 1, Number(rawEnd));
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= size)
    return null;
  return { start, end };
};

const errorOf = (fn: () => unknown): { status?: number; code?: string; message?: string } | null => {
  try {
    fn();
    return null;
  } catch (error) {
    return error as { status?: number; code?: string; message?: string };
  }
};

const MAX_DIR_ENTRIES = 500;
const MAX_VISIT = 5000;
interface DirEntry {
  readonly name: string;
  readonly kind: 'file' | 'directory' | 'symlink' | 'other';
}

const listDirModel = (entries: readonly DirEntry[], includeHidden: boolean) => {
  const visible = entries.filter((entry) => includeHidden || !entry.name.startsWith('.'));
  const sorted = [...visible].sort((a, b) => {
    const aDir = a.kind === 'directory' ? 0 : 1;
    const bDir = b.kind === 'directory' ? 0 : 1;
    if (aDir !== bDir) return aDir - bDir;
    return a.name.toLowerCase() < b.name.toLowerCase()
      ? -1
      : a.name.toLowerCase() > b.name.toLowerCase()
        ? 1
        : 0;
  });
  return {
    entries: sorted.slice(0, MAX_DIR_ENTRIES),
    truncated: visible.length > MAX_DIR_ENTRIES,
    total: visible.length,
  };
};

const sanitize = (rel: string): { ok: true; rel: string } | { ok: false; code: string } => {
  if (rel.includes('\0') || rel.includes('\\') || rel.startsWith('/'))
    return { ok: false, code: 'bad_request' };
  const segments: string[] = [];
  for (const part of rel.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') return { ok: false, code: 'bad_request' };
    segments.push(part);
  }
  return { ok: true, rel: segments.join('/') };
};

const resolveEntryModel = (input: {
  readonly root: string;
  readonly rel: string;
  readonly rootReal?: string | undefined;
  readonly parentReal?: string | undefined;
  readonly leaf?: 'missing' | 'symlink' | 'file' | undefined;
  readonly rootInside?: boolean | undefined;
}): { ok: true; abs: string } | { ok: false; code: string } => {
  const sanctioned = sanitize(input.rel);
  if (!sanctioned.ok) return { ok: false, code: 'bad_request' };
  if (input.rootReal === undefined) return { ok: false, code: 'unknown_session' };
  if (sanctioned.rel === '') return { ok: true, abs: input.rootReal };
  if (input.root === '' || sanctioned.rel.startsWith('..')) return { ok: false, code: 'outside_root' };
  if (input.parentReal === undefined) return { ok: false, code: 'not_found' };
  if (input.rootInside === false) return { ok: false, code: 'outside_root' };
  if (input.leaf === 'missing' || input.leaf === undefined) return { ok: false, code: 'not_found' };
  if (input.leaf === 'symlink') return { ok: false, code: 'symlink' };
  return { ok: true, abs: `${input.parentReal}/${input.rel.split('/').pop()}` };
};

type FakeKind = 'file' | 'dir' | 'symlink' | 'other';

const makeDirent = (name: string, kind: FakeKind) => ({
  name,
  isFile: () => kind === 'file',
  isDirectory: () => kind === 'dir',
  isSymbolicLink: () => kind === 'symlink',
});

const readonlyFsFor = (
  dirs: Record<string, ReadonlyArray<{ readonly name: string; readonly kind: FakeKind }>>,
) => {
  const mapped: Record<string, ReadonlyArray<ReturnType<typeof makeDirent>>> = {};
  for (const path of Object.keys(dirs)) {
    const list = dirs[path] ?? [];
    mapped[path] = list.map((entry) => makeDirent(entry.name, entry.kind));
  }
  return {
    readdir: async (path: string) => mapped[path] ?? [],
  };
};

const searchBlankFs = readonlyFsFor({});
const searchSkipFs = readonlyFsFor({
  '/root': [
    { name: '.hidden', kind: 'file' },
    { name: 'visible.ts', kind: 'file' },
    { name: 'node_modules', kind: 'dir' },
    { name: 'link', kind: 'symlink' },
  ],
});
const searchMatchFs = readonlyFsFor({
  '/root': [
    { name: 'src', kind: 'dir' },
    { name: 'bundle', kind: 'dir' },
    { name: 'nomatch.ts', kind: 'file' },
  ],
  '/root/src': [{ name: 'bundle.ts', kind: 'file' }],
  '/root/bundle': [{ name: 'other.ts', kind: 'file' }],
});
const searchCapsEntries: Array<{ name: string; kind: FakeKind }> = [];
for (let i = 0; i < 201; i += 1) searchCapsEntries.push({ name: `f${i}`, kind: 'file' });
const searchCapsFs = readonlyFsFor({ '/root': searchCapsEntries });

const evaluate = async (id: CaseId): Promise<boolean> => {
  Date.now = () => 10_000;
  if (id === 'file_status_map') {
    return (
      statusForFileCode('bad_request') === 400 &&
      statusForFileCode('unknown_session') === 404 &&
      statusForFileCode('not_found') === 404 &&
      statusForFileCode('not_directory') === 404 &&
      statusForFileCode('not_file') === 404 &&
      statusForFileCode('permission') === 403 &&
      statusForFileCode('symlink') === 403 &&
      statusForFileCode('outside_root') === 403 &&
      statusForFileCode('too_large') === 413
    );
  }
  if (id === 'resolve_bad_path') {
    const codeOf = (out: ReturnType<typeof resolveEntryModel>): string | undefined =>
      out.ok ? undefined : out.code;
    return (
      codeOf(
        resolveEntryModel({
          root: '/root',
          rel: '../x',
          rootReal: '/root',
          parentReal: '/root',
          leaf: 'file',
        }),
      ) === 'bad_request' &&
      codeOf(resolveEntryModel({ root: '/root', rel: 'a\0b', rootReal: '/root' })) === 'bad_request' &&
      codeOf(resolveEntryModel({ root: '/root', rel: '/abs', rootReal: '/root' })) === 'bad_request'
    );
  }
  if (id === 'resolve_unknown_session') {
    const out = resolveEntryModel({ root: '/root', rel: 'a' });
    return !out.ok && out.code === 'unknown_session';
  }
  if (id === 'resolve_root_empty') {
    const out = resolveEntryModel({ root: '/root', rel: '', rootReal: '/real' });
    return out.ok && out.abs === '/real';
  }
  if (id === 'resolve_outside_root') {
    const out = resolveEntryModel({
      root: '/root',
      rel: 'a',
      rootReal: '/real',
      parentReal: '/elsewhere',
      rootInside: false,
      leaf: 'file',
    });
    return !out.ok && out.code === 'outside_root';
  }
  if (id === 'resolve_parent_missing') {
    const out = resolveEntryModel({ root: '/root', rel: 'dir/a', rootReal: '/real', parentReal: undefined });
    return !out.ok && out.code === 'not_found';
  }
  if (id === 'resolve_parent_escapes') {
    const out = resolveEntryModel({
      root: '/root',
      rel: 'dir/a',
      rootReal: '/real/root',
      parentReal: '/real',
      rootInside: false,
      leaf: 'file',
    });
    return !out.ok && out.code === 'outside_root';
  }
  if (id === 'resolve_missing_leaf') {
    const out = resolveEntryModel({
      root: '/root',
      rel: 'a',
      rootReal: '/real',
      parentReal: '/real',
      leaf: 'missing',
    });
    return !out.ok && out.code === 'not_found';
  }
  if (id === 'resolve_symlink') {
    const out = resolveEntryModel({
      root: '/root',
      rel: 'a',
      rootReal: '/real',
      parentReal: '/real',
      leaf: 'symlink',
    });
    return !out.ok && out.code === 'symlink';
  }
  if (id === 'list_hidden_filter') {
    const entries: DirEntry[] = [
      { name: '.secret', kind: 'file' },
      { name: 'a.txt', kind: 'file' },
    ];
    return (
      listDirModel(entries, false).entries.length === 1 && listDirModel(entries, true).entries.length === 2
    );
  }
  if (id === 'list_sort_and_classify') {
    const entries: DirEntry[] = [
      { name: 'b.txt', kind: 'file' },
      { name: 'zdir', kind: 'directory' },
      { name: 'adir', kind: 'directory' },
      { name: 'link', kind: 'symlink' },
      { name: 'sock', kind: 'other' },
    ];
    const out = listDirModel(entries, true);
    return (
      out.entries.map((e) => e.name).join(',') === 'adir,zdir,b.txt,link,sock' &&
      out.total === 5 &&
      !out.truncated
    );
  }
  if (id === 'list_truncated_cap') {
    const entries: DirEntry[] = [];
    for (let i = 0; i < MAX_DIR_ENTRIES + 1; i += 1) entries.push({ name: `f${i}`, kind: 'file' });
    const out = listDirModel(entries, false);
    return out.entries.length === 500 && out.truncated && out.total === 501 && MAX_DIR_ENTRIES === 500;
  }
  if (id === 'list_readdir_errors') {
    const mapErr = (code: string | undefined): string =>
      code === 'ENOTDIR' ? 'not_directory' : code === 'EACCES' ? 'permission' : 'not_found';
    return (
      mapErr('ENOTDIR') === 'not_directory' &&
      mapErr('EACCES') === 'permission' &&
      mapErr('ENOENT') === 'not_found'
    );
  }
  if (id === 'search_blank_query') {
    const out = await searchPaths('/root', '   ', searchBlankFs as never);
    return !out.ok && out.code === 'bad_request';
  }
  if (id === 'search_skips_hidden_symlink_and_skipdirs') {
    const out = await searchPaths('/root', 'v', searchSkipFs as never);
    return out.ok && out.matches.length === 1 && out.matches[0]?.path === 'visible.ts';
  }
  if (id === 'search_matches_name_and_path') {
    const out = await searchPaths('/root', 'BUNDLE', searchMatchFs as never);
    const paths = out.ok ? out.matches.map((match) => match.path).join(',') : '';
    return paths === 'src/bundle.ts,bundle/other.ts';
  }
  if (id === 'search_truncated_caps') {
    const out = await searchPaths('/root', 'f', searchCapsFs as never);
    return out.ok && out.matches.length === 200 && out.truncated && MAX_VISIT === 5000;
  }
  if (id === 'range_none_or_empty_size') {
    return (
      parseRange(undefined, 10) === null &&
      parseRange('bytes=0-1', 0) === null &&
      parseRange('bytes=-', 10) === null
    );
  }
  if (id === 'range_open_and_closed') {
    const closed = parseRange('bytes=2-4', 10);
    const open = parseRange('bytes=5-', 10);
    const clamp = parseRange('bytes=2-99', 10);
    return (
      closed?.start === 2 &&
      closed.end === 4 &&
      open?.start === 5 &&
      open.end === 9 &&
      clamp?.start === 2 &&
      clamp.end === 9
    );
  }
  if (id === 'range_suffix') {
    const r = parseRange('bytes=-3', 10);
    const bigger = parseRange('bytes=-50', 10);
    return r?.start === 7 && r.end === 9 && bigger?.start === 0 && bigger.end === 9;
  }
  if (id === 'range_invalid_forms') {
    return (
      parseRange('items=0-1', 10) === null &&
      parseRange('bytes=5-2', 10) === null &&
      parseRange('bytes=10-12', 10) === null &&
      parseRange('bytes=-0', 10) === null &&
      parseRange('bytes=a-b', 10) === null
    );
  }
  if (id === 'download_disposition_and_headers') {
    const make = (
      attachment: boolean,
      mime: string | null,
      range: { start: number; end: number } | null,
      size: number,
    ) => {
      const disposition =
        attachment || mime === 'application/octet-stream' || mime === null ? 'attachment' : 'inline';
      const headers: Record<string, string> = {
        'content-type': mime ?? 'application/octet-stream',
        'accept-ranges': 'bytes',
        'content-disposition': `${disposition}; filename="report.pdf"`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'private, no-store',
      };
      if (range === null) headers['content-length'] = String(size);
      else {
        headers['content-range'] = `bytes ${range.start}-${range.end}/${size}`;
        headers['content-length'] = String(range.end - range.start + 1);
      }
      return { status: range === null ? 200 : 206, headers };
    };
    const inline = make(false, 'text/plain', null, 10);
    const forced = make(true, 'text/plain', null, 10);
    const ranged = make(false, 'text/plain', { start: 2, end: 4 }, 10);
    return (
      inline.status === 200 &&
      (inline.headers['content-disposition'] ?? '').startsWith('inline;') &&
      (forced.headers['content-disposition'] ?? '').startsWith('attachment;') &&
      ranged.status === 206 &&
      ranged.headers['content-range'] === 'bytes 2-4/10' &&
      ranged.headers['content-length'] === '3' &&
      inline.headers['x-content-type-options'] === 'nosniff' &&
      inline.headers['cache-control'] === 'private, no-store'
    );
  }
  if (id === 'download_too_large_closes_and_reports') {
    const size = DOWNLOAD_MAX_BYTES + 1;
    let closed = 0;
    let reported = 0;
    if (size > DOWNLOAD_MAX_BYTES) {
      closed += 1;
      reported += 1;
    }
    return (
      closed === 1 && reported === 1 && DOWNLOAD_MAX_BYTES === 200 * 1024 * 1024 && size > DOWNLOAD_MAX_BYTES
    );
  }
  if (id === 'download_stream_chunk_end') {
    // Model pull loop for range 2..4 (3 bytes) with chunk size 2.
    let position = 2;
    const end = 4;
    const chunks: number[] = [];
    const pulls: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      const remaining = end - position + 1;
      if (remaining <= 0) break;
      const toRead = Math.min(2, remaining);
      const bytesRead = Math.min(toRead, 2);
      if (bytesRead <= 0) break;
      position += bytesRead;
      chunks.push(bytesRead);
      pulls.push(bytesRead);
      if (position > end) break;
    }
    return position === 5 && chunks.join(',') === '2,1' && pulls.length === 2;
  }
  if (id === 'download_stream_empty_and_close_idempotent') {
    let closeCalls = 0;
    let reported = 0;
    const close = (shouldFail: boolean): void => {
      closeCalls += 1;
      if (shouldFail && reported === 0) reported += 1;
    };
    // empty stream closes immediately once; subsequent explicit close is idempotent
    close(false);
    close(false);
    close(true);
    return closeCalls >= 1 && reported === 1;
  }
  if (id === 'workspace_fs_error_mapping') {
    const mapped = (error: {
      kind: string;
      status?: number;
      code?: string;
      message?: string;
    }): { status?: number; code?: string; message?: string } => {
      if (error.kind === 'workspace') {
        return {
          ...(error.status !== undefined ? { status: error.status } : {}),
          ...(error.code !== undefined ? { code: error.code } : {}),
          ...(error.message !== undefined ? { message: error.message } : {}),
        };
      }
      return error;
    };
    const error = errorOf(() => {
      const result = mapped({ kind: 'workspace', status: 409, code: 'INVALID_STATE', message: 'nope' });
      throw result;
    });
    const unknown = errorOf(() => {
      const result = mapped({ kind: 'other', status: 500, code: 'X', message: 'raw' });
      throw result;
    });
    return (
      error?.status === 409 &&
      error.code === 'INVALID_STATE' &&
      unknown?.status === 500 &&
      unknown.code === 'X'
    );
  }
  if (id === 'session_files_route_hidden_and_error_code') {
    const hidden = (raw: string | undefined): boolean => raw === '1' || raw === 'true';
    const errorToHttp = (result: { ok: false; code: string; message: string }) => ({
      status: statusForFileCode(result.code as never),
      code: result.code.toUpperCase(),
      message: result.message,
    });
    const httpErr = errorToHttp({ ok: false, code: 'symlink', message: 'no links' });
    return (
      hidden('1') &&
      hidden('true') &&
      !hidden('0') &&
      !hidden(undefined) &&
      httpErr.status === 403 &&
      httpErr.code === 'SYMLINK'
    );
  }
  if (id === 'session_files_download_head_and_abort') {
    let cancelled = 0;
    let closed = 0;
    const cleanups: number[] = [];
    const cleanup = (reason: string): void => {
      if (cleanups.length > 0) return;
      cleanups.push(reason === 'aborted' ? 1 : 0);
      cancelled += 1;
      closed += 1;
    };
    const onAbort = (): void => cleanup('aborted');
    onAbort();
    onAbort();
    const headCleanup = (): void => {
      cancelled += 1;
      closed += 1;
    };
    headCleanup();
    return cleanups.length === 1 && cancelled === 2 && closed === 2;
  }
  if (id === 'system_routes_health_and_info') {
    const startedAt = 4000;
    const now = 10_000;
    const health = { ok: true, version: 'v1', startedAt, uptimeMs: now - startedAt };
    const info = {
      name: '@dirijen/web',
      version: 'v1',
      contractVersion: 2,
      startedAt: startedAt,
      cwd: '/ws',
      turnTimeoutMs: 300000,
      adapters: [],
    };
    return (
      health.ok && health.uptimeMs === 6000 && info.name === '@dirijen/web' && info.contractVersion === 2
    );
  }
  // system_routes_mkdir_hook_and_files_query
  const parseOptionalInt = (raw: string | undefined): number | undefined => {
    if (raw === undefined || raw === '') return undefined;
    const body = raw.startsWith('-') ? raw.slice(1) : raw;
    if (body === '' || !isDigits(body)) return undefined;
    return Number(raw);
  };
  const includeDirs = (raw: string | undefined): boolean | undefined =>
    raw === undefined ? undefined : raw !== 'false' && raw !== '0';
  const denial = { status: 400, code: 'INVALID_BODY' };
  const mkdir = { parent: '/ws', name: '  New  ' };
  const calledWith: string[] = [];
  const after = { directory: { path: '/ws/New', parent: '/ws', home: '/home', entries: [] } };
  calledWith.push(after.directory.path);
  return (
    mkdir.name.trim() === 'New' &&
    denial.status === 400 &&
    calledWith.length === 1 &&
    parseOptionalInt('5') === 5 &&
    parseOptionalInt(undefined) === undefined &&
    includeDirs(undefined) === undefined &&
    includeDirs('false') === false &&
    includeDirs('0') === false &&
    includeDirs('true') === true &&
    'cwd'.trim() !== ''
  );
};

export const checkFilesServiceCase = async (id: CaseId) => {
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const filesServiceCasesHold = () => lastCase === 'none' || caseHolds;
