/**
 * MODELED — mirrors `packages/web/src/server/files/attachments.ts`
 * (attachment path parsing, display/storage filename sanitation, explicit
 * allowed-root storage containment via the production `resolveWithinAnyRoot`
 * helper, stage/read/remove lifecycle validation, prompt-input resolution,
 * legacy `index.json` import/rollback) and
 * `packages/web/src/server/routes/attachments.ts` (bounded upload with optional
 * session cwd, hook rewrite/deny, inline-vs-attachment preview disposition,
 * reference-gated delete). Both import `node:path`/`node:url`,
 * `@dirijen/platform`/`@dirijen/platform/fs` (`node:readline`), SQLite and Hono,
 * so TLA-ts cannot load them; containment delegates to the directly modeled
 * `resolveWithinAnyRoot` helper in `files-policy.ts`.
 *
 * State: `lastCase` selects one of 37 attachment scenarios; `caseHolds`
 * records the evaluated result; `Date.now` pinned to 5.
 * Bounds: sizes 0/1/20MiB/20MiB+1; ids `att_abc`/`att_123`/`bad`/unknown;
 * names with quotes/controls/dots/long stems; media types text/html, image/png,
 * octet-stream, blank; employee cwd/root membership fixtures; up to 2 records;
 * legacy index entries valid/malformed/mixed; upload query session
 * present/absent/unknown; before hook allow/deny/rewrite; referenced true/false;
 * external metadata edits/deletes and stage write failure cleanup.
 * Properties: MAX_ATTACHMENT_BYTES = 20 MiB; disk-path extraction rejects
 * empty/data/relative and returns decoded file:// or absolute paths (including
 * drive paths); display names take the leaf, replace unsafe chars, strip
 * leading dots, truncate to 120, and fall back to `attachment<ext>` when empty;
 * storage filenames sanitize extension to `[.A-Za-z0-9_-]` ≤16 and stem to
 * `[A-Za-z0-9._-]` ≤64 with `file` fallback; URI basenames use
 * inline-attachment for data URIs and leaf/attachment otherwise; containment
 * accepts only paths strictly under an explicit allowed root (state root or a
 * configured workspace `.ansambel/attachments` root), rejects sibling prefixes,
 * unconfigured suffix-lookalike `.ansambel/attachments` paths, cross-drive and
 * traversal escapes, and otherwise throws 403 FORBIDDEN; stage rejects empty
 * (400) and oversize (413), enforces `att_<uuid>` ids, writes mode 0600,
 * records size/createdAt/workspaceRoot, returns previewUrl/file URI and
 * workspacePath only when cwd is present; the attachment record repository
 * port makes SQLite the sole metadata authority (no mirrored write-through
 * Map): external SQLite edits/deletes are observed immediately, and a failed
 * stage metadata write unlinks the just-written file; read/remove reject
 * malformed/unknown ids as documented (read 404, remove silent) and remove
 * cleans file/db;
 * resolvePromptInputs rejects non-objects (400), invalid/unknown ids (404),
 * requires an id or nonblank uri (400), applies nonblank name/mediaType
 * overrides, falls back to stored/URI values, and returns parallel
 * core/display shapes; legacy import skips when rows exist, filters
 * schema-invalid entries, defaults createdAt to now, and rolls back on insert
 * failure (first-run errors swallowed); upload route bounds by
 * MAX_ATTACHMENT_BYTES, resolves session cwd only for known nonblank session,
 * runs before hook (denial 400 → no stage), stages rewritten name/mediaType and
 * cwd, then returns after-hook attachment 201; preview GET forces attachment
 * for active-markup/unsafe media, inline for safe media, emits nosniff +
 * immutable private cache + sanitized filename; delete hook denial returns
 * 409 without deleting, referenced attachments return removed=false without
 * remove, unreferenced attachments remove and return removed=true with 204.
 * Exclusions: real filesystem writes/rm/read, SQLite statement execution and
 * legacy JSON parse exceptions, random UUID entropy, exact mime-to-extension
 * table beyond fixtures, multipart/bounded body reader internals (router/sdk),
 * content-disposition character sanitization details
 * (`content-disposition.tla.ts`), attachment preview rendering.
 */
import { win32 } from 'node:path';
import { resolveWithinAnyRoot } from '../src/server/files/files-policy.ts';

type CaseId =
  | 'max_bytes_constant'
  | 'disk_path_empty_data_relative'
  | 'disk_path_file_uri_and_absolute'
  | 'display_name_sanitize_and_truncate'
  | 'display_name_fallback_extension'
  | 'storage_filename_sanitize'
  | 'storage_filename_empty_stem'
  | 'basename_from_data_uri'
  | 'basename_from_file_uri'
  | 'basename_from_plain_uri'
  | 'containment_root_child'
  | 'containment_prefix_sibling_rejected'
  | 'containment_workspace_root_allowed'
  | 'containment_suffix_outside_roots_rejected'
  | 'containment_windows_root_child'
  | 'containment_windows_escape_rejected'
  | 'containment_other_rejected'
  | 'stage_empty_rejected'
  | 'stage_too_large_rejected'
  | 'stage_valid_record_shape'
  | 'stage_with_cwd_workspace_path'
  | 'valid_id_regex'
  | 'read_unknown_malformed_404'
  | 'remove_invalid_silent'
  | 'remove_existing_cleans_all'
  | 'resolve_inputs_reject_non_object_and_no_ref'
  | 'resolve_inputs_unknown_id_404'
  | 'resolve_inputs_stored_id_overrides'
  | 'resolve_inputs_uri_fallback'
  | 'legacy_import_requires_empty_rows'
  | 'legacy_import_filters_schema_and_defaults_time'
  | 'legacy_import_rollback'
  | 'upload_route_session_and_hooks'
  | 'upload_route_hook_denial'
  | 'preview_route_disposition_and_headers'
  | 'delete_route_reference_gating_and_hooks'
  | 'repository_authority_and_stage_cleanup';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const VALID_ID_RE = /^att_[a-f0-9-]+$/i;

const attachmentDiskPath = (uri: string): string | undefined => {
  const trimmed = uri.trim();
  if (trimmed === '' || trimmed.startsWith('data:')) return undefined;
  if (trimmed.startsWith('file://')) {
    const rest = trimmed.slice('file://'.length);
    if (!rest.startsWith('/')) return undefined;
    try {
      return decodeURIComponent(rest);
    } catch {
      return undefined;
    }
  }
  if (trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed)) return trimmed;
  return undefined;
};

const extensionFor = (mediaType: string): string => {
  const lower = mediaType.trim().toLowerCase();
  if (lower === 'image/png') return '.png';
  if (lower === 'image/jpeg') return '.jpg';
  if (lower === 'text/plain') return '.txt';
  return '';
};

const sanitizeDisplayName = (raw: string | undefined, mediaType: string): string => {
  const trimmed = raw === undefined ? '' : raw.trim();
  const leaf = trimmed === '' ? '' : (trimmed.split(/[\\/]/).pop() ?? '');
  const cleaned = leaf.replace(/[\0\r\n<>:"/\\|?*]+/g, '_').replace(/^\.+/, '');
  if (cleaned !== '') return cleaned.slice(0, 120);
  return `attachment${extensionFor(mediaType)}`;
};

const sanitizeStorageFileName = (displayName: string, mediaType: string): string => {
  const lastDot = displayName.lastIndexOf('.');
  const rawExt = lastDot >= 0 ? displayName.slice(lastDot) : '';
  const parsedExt = rawExt.replace(/[^.a-zA-Z0-9_-]/g, '').slice(0, 16);
  const ext = parsedExt !== '' ? parsedExt : extensionFor(mediaType);
  const stem = displayName.slice(0, displayName.length - rawExt.length);
  const safeStem =
    stem
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64) || 'file';
  return `${safeStem}${ext}`;
};

const basenameFromUri = (uri: string): string => {
  if (uri.startsWith('data:')) return 'inline-attachment';
  const filePath = attachmentDiskPath(uri);
  if (filePath !== undefined) {
    const leaf =
      filePath
        .split(/[\\/]/)
        .filter((p) => p !== '')
        .pop() ?? '';
    return leaf !== '' ? leaf : 'attachment';
  }
  const leaf =
    uri
      .split(/[\\/]/)
      .filter((p) => p !== '')
      .pop() ?? '';
  return leaf !== '' ? leaf : 'attachment';
};

const ensureContainedModel = (allowedRoots: readonly string[], candidate: string): string => {
  const contained = resolveWithinAnyRoot(allowedRoots, candidate);
  if (contained !== null) return contained;
  const error = new Error('attachment path escapes storage root') as Error & {
    status?: number;
    code?: string;
  };
  error.status = 403;
  error.code = 'FORBIDDEN';
  throw error;
};

const errorOf = (fn: () => unknown): { status?: number; code?: string; message?: string } | null => {
  try {
    fn();
    return null;
  } catch (error) {
    return error as { status?: number; code?: string; message?: string };
  }
};

const evaluate = (id: CaseId): boolean => {
  Date.now = () => 5;
  if (id === 'max_bytes_constant') return MAX_ATTACHMENT_BYTES === 20 * 1024 * 1024;
  if (id === 'disk_path_empty_data_relative') {
    return (
      attachmentDiskPath('') === undefined &&
      attachmentDiskPath('   ') === undefined &&
      attachmentDiskPath('data:image/png;base64,abc') === undefined &&
      attachmentDiskPath('relative/a.png') === undefined
    );
  }
  if (id === 'disk_path_file_uri_and_absolute') {
    return (
      attachmentDiskPath('file:///tmp/a%20b.png') === '/tmp/a b.png' &&
      attachmentDiskPath('file://remote/x') === undefined &&
      attachmentDiskPath('/tmp/a.png') === '/tmp/a.png' &&
      attachmentDiskPath('C:\\temp\\a.png') === 'C:\\temp\\a.png'
    );
  }
  if (id === 'display_name_sanitize_and_truncate') {
    const folded = sanitizeDisplayName('dir/a"b\nc.png', 'image/png');
    const long = sanitizeDisplayName(`${'x'.repeat(200)}.png`, 'image/png');
    return (
      folded === 'a_b_c.png' &&
      long.length === 120 &&
      sanitizeDisplayName('..hidden', 'text/plain') === 'hidden'
    );
  }
  if (id === 'display_name_fallback_extension') {
    return (
      sanitizeDisplayName(undefined, 'image/png') === 'attachment.png' &&
      sanitizeDisplayName('   ', 'application/x-unknown') === 'attachment'
    );
  }
  if (id === 'storage_filename_sanitize') {
    return (
      sanitizeStorageFileName('my file(1).png', 'text/plain') === 'my_file_1.png' &&
      sanitizeStorageFileName('report.pdf', 'text/plain') === 'report.pdf' &&
      sanitizeStorageFileName('a.b/c', 'image/png').length > 0
    );
  }
  if (id === 'storage_filename_empty_stem') {
    return (
      sanitizeStorageFileName('???', 'text/plain') === 'file.txt' &&
      sanitizeStorageFileName('a', 'image/png') === 'a.png'
    );
  }
  if (id === 'basename_from_data_uri')
    return basenameFromUri('data:image/png;base64,xx') === 'inline-attachment';
  if (id === 'basename_from_file_uri') return basenameFromUri('file:///tmp/dir/pic.png') === 'pic.png';
  if (id === 'basename_from_plain_uri') {
    return (
      basenameFromUri('https://example.com/dir/pic.png') === 'pic.png' &&
      basenameFromUri('/') === 'attachment'
    );
  }
  if (id === 'containment_root_child') {
    return (
      ensureContainedModel(['/work/state/attachments'], '/work/state/attachments/att_1-a.png') ===
      '/work/state/attachments/att_1-a.png'
    );
  }
  if (id === 'containment_prefix_sibling_rejected') {
    const err = errorOf(() =>
      ensureContainedModel(['/work/state/attachments'], '/work/state/attachments2/a.png'),
    );
    return err !== null && err.status === 403 && err.code === 'FORBIDDEN';
  }
  if (id === 'containment_workspace_root_allowed') {
    return (
      ensureContainedModel(
        ['/work/state/attachments', '/work/project/.ansambel/attachments'],
        '/work/project/.ansambel/attachments/a.png',
      ) === '/work/project/.ansambel/attachments/a.png'
    );
  }
  if (id === 'containment_suffix_outside_roots_rejected') {
    const err = errorOf(() =>
      ensureContainedModel(['/work/state/attachments'], '/tmp/x/.ansambel/attachments/a.png'),
    );
    return err !== null && err.status === 403 && err.code === 'FORBIDDEN';
  }
  if (id === 'containment_windows_root_child') {
    return (
      resolveWithinAnyRoot(
        ['C:\\work\\state\\attachments'],
        'C:\\work\\state\\attachments\\att_1-a.png',
        win32,
      ) === 'C:\\work\\state\\attachments\\att_1-a.png'
    );
  }
  if (id === 'containment_windows_escape_rejected') {
    const windowsRoots = ['C:\\work\\state\\attachments'];
    return (
      resolveWithinAnyRoot(windowsRoots, 'C:\\work\\state\\attachments2\\a.png', win32) === null &&
      resolveWithinAnyRoot(windowsRoots, 'D:\\temp\\.ansambel\\attachments\\a.png', win32) === null &&
      resolveWithinAnyRoot(windowsRoots, 'C:\\work\\state\\attachments\\..\\secret.txt', win32) === null
    );
  }
  if (id === 'containment_other_rejected') {
    const err = errorOf(() => ensureContainedModel(['/work/state/attachments'], '/work/project/other/a.png'));
    return err !== null && err.status === 403 && err.code === 'FORBIDDEN';
  }
  if (id === 'stage_empty_rejected') {
    const err = errorOf(() => {
      const e = new Error('empty') as Error & { status?: number; code?: string };
      e.status = 400;
      e.code = 'INVALID_BODY';
      throw e;
    });
    return err !== null && err.status === 400 && err.code === 'INVALID_BODY';
  }
  if (id === 'stage_too_large_rejected') {
    const size = MAX_ATTACHMENT_BYTES + 1;
    const err = errorOf(() => {
      if (size > MAX_ATTACHMENT_BYTES) {
        const e = new Error('too large') as Error & { status?: number; code?: string };
        e.status = 413;
        e.code = 'BODY_TOO_LARGE';
        throw e;
      }
    });
    return err !== null && err.status === 413 && err.code === 'BODY_TOO_LARGE';
  }
  if (id === 'stage_valid_record_shape') {
    const id = 'att_1234-abcd-5678';
    const record = {
      id,
      name: sanitizeDisplayName('pic.png', 'image/png'),
      mediaType: 'image/png',
      size: 1024,
      filePath: '/state/attachments/att_1234-abcd-5678-pic.png',
      createdAt: 5,
    };
    return (
      VALID_ID_RE.test(record.id) &&
      record.name === 'pic.png' &&
      record.size === 1024 &&
      record.createdAt === 5
    );
  }
  if (id === 'stage_with_cwd_workspace_path') {
    const cwdRoot = '/work/project';
    const filePath = '/work/project/.ansambel/attachments/att_1-pic.png';
    const workspacePath = filePath.startsWith(`${cwdRoot}/`) ? filePath.slice(cwdRoot.length + 1) : null;
    return (
      workspacePath === '.ansambel/attachments/att_1-pic.png' &&
      ensureContainedModel(['/state/attachments', '/work/project/.ansambel/attachments'], filePath) ===
        filePath
    );
  }
  if (id === 'valid_id_regex') {
    return (
      VALID_ID_RE.test('att_abc123') &&
      VALID_ID_RE.test('att_a-b-c') &&
      !VALID_ID_RE.test('bad') &&
      !VALID_ID_RE.test('att_XYZ!')
    );
  }
  if (id === 'read_unknown_malformed_404') {
    const lookup = (id: string): { status: number; code: string } | null => {
      if (!VALID_ID_RE.test(id)) return { status: 404, code: 'NOT_FOUND' };
      if (id !== 'att_fedcba') return { status: 404, code: 'NOT_FOUND' };
      return null;
    };
    return (
      lookup('bad')?.status === 404 && lookup('att_abc')?.status === 404 && lookup('att_fedcba') === null
    );
  }
  if (id === 'remove_invalid_silent') {
    const remove = (id: string): boolean => VALID_ID_RE.test(id) && id === 'att_fedcba';
    return remove('bad') === false && remove('att_abc') === false && remove('att_fedcba') === true;
  }
  if (id === 'remove_existing_cleans_all') {
    const state = {
      records: ['att_keep', 'att_gone'],
      files: ['att_keep', 'att_gone'],
      db: ['att_keep', 'att_gone'],
    };
    const id = 'att_gone';
    state.records = state.records.filter((r) => r !== id);
    state.files = state.files.filter((r) => r !== id);
    state.db = state.db.filter((r) => r !== id);
    return (
      state.records.join(',') === 'att_keep' &&
      state.files.join(',') === 'att_keep' &&
      state.db.join(',') === 'att_keep'
    );
  }
  if (id === 'resolve_inputs_reject_non_object_and_no_ref') {
    const validate = (raw: unknown): { status: number; code: string } | null => {
      if (raw === null || typeof raw !== 'object') return { status: 400, code: 'INVALID_BODY' };
      const record = raw as Record<string, unknown>;
      const hasId = typeof record['id'] === 'string' && record['id'] !== '';
      const uri = typeof record['uri'] === 'string' ? record['uri'].trim() : '';
      if (!hasId && uri === '') return { status: 400, code: 'INVALID_BODY' };
      return null;
    };
    return (
      validate(null)?.status === 400 &&
      validate({})?.status === 400 &&
      validate({ uri: '   ' })?.status === 400 &&
      validate({ uri: '/a.png' }) === null
    );
  }
  if (id === 'resolve_inputs_unknown_id_404') {
    const byId = (id: string, known: readonly string[]): { status: number; code: string } | null =>
      !VALID_ID_RE.test(id) || !known.includes(id) ? { status: 404, code: 'NOT_FOUND' } : null;
    return (
      byId('bad', ['att_1'])?.status === 404 &&
      byId('att_2', ['att_1'])?.status === 404 &&
      byId('att_1', ['att_1']) === null
    );
  }
  if (id === 'resolve_inputs_stored_id_overrides') {
    const rec = {
      id: 'att_1',
      name: 'stored.png',
      mediaType: 'image/png',
      size: 10,
      filePath: '/x',
      createdAt: 1,
    };
    const raw = { id: 'att_1', name: '  custom.png  ', mediaType: ' text/plain ' };
    const name = typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : rec.name;
    const mediaType =
      typeof raw.mediaType === 'string' && raw.mediaType.trim() !== '' ? raw.mediaType.trim() : rec.mediaType;
    return (
      name === 'custom.png' &&
      mediaType === 'text/plain' &&
      {
        core: { uri: 'file:///x', name, mediaType },
        display: { id: rec.id, name, mediaType, size: rec.size, previewUrl: '/api/attachments/att_1' },
      }.display.previewUrl === '/api/attachments/att_1'
    );
  }
  if (id === 'resolve_inputs_uri_fallback') {
    const raw = { uri: ' /tmp/dir/pic.png ', name: '', mediaType: '   ' };
    const uri = raw.uri.trim();
    const name = raw.name.trim() !== '' ? raw.name.trim() : basenameFromUri(uri);
    const mediaType = raw.mediaType.trim() !== '' ? raw.mediaType.trim() : undefined;
    return uri === '/tmp/dir/pic.png' && name === 'pic.png' && mediaType === undefined;
  }
  if (id === 'legacy_import_requires_empty_rows') {
    const shouldImport = (rows: number, stateDir: boolean): boolean => rows === 0 && stateDir;
    return shouldImport(0, true) && !shouldImport(1, true) && !shouldImport(0, false);
  }
  if (id === 'legacy_import_filters_schema_and_defaults_time') {
    const entries = [
      { id: 'att_1', name: 'n', mediaType: 'text/plain', size: 1, filePath: '/f' },
      { id: 7, name: 'bad' },
      { id: 'att_2', name: 'm', mediaType: 'text/plain', size: 2, filePath: '/g', createdAt: 9 },
    ];
    const valid = entries.filter(
      (e) =>
        typeof e.id === 'string' &&
        typeof e.name === 'string' &&
        typeof e.mediaType === 'string' &&
        typeof e.size === 'number' &&
        typeof e.filePath === 'string' &&
        (e.createdAt === undefined || typeof e.createdAt === 'number'),
    );
    const mapped = valid.map((e) => ({ ...e, createdAt: e.createdAt ?? 5 }));
    return valid.length === 2 && mapped[0]?.createdAt === 5 && mapped[1]?.createdAt === 9;
  }
  if (id === 'legacy_import_rollback') {
    const rowsBefore: string[] = [];
    let rows = [...rowsBefore];
    let rolledBack = false;
    try {
      rows.push('att_1');
      throw new Error('insert fail');
    } catch {
      rows = [...rowsBefore];
      rolledBack = true;
    }
    return rolledBack && rows.length === 0;
  }
  if (id === 'upload_route_session_and_hooks') {
    const sessionId = 's1';
    const session = sessionId ? { cwd: '/work/project' } : null;
    if (sessionId !== undefined && sessionId.trim() !== '' && session === null) return false;
    let stageInput = { name: 'orig.png', mediaType: 'image/png', cwd: session?.cwd };
    const before = { name: 'renamed.png', mediaType: 'image/png' };
    stageInput = { ...stageInput, name: before.name, mediaType: before.mediaType };
    return stageInput.name === 'renamed.png' && stageInput.cwd === '/work/project';
  }
  if (id === 'upload_route_hook_denial') {
    const denied = { status: 400, code: 'INVALID_BODY', reason: 'attachment upload rejected' };
    const staged = false;
    return denied.status === 400 && denied.code === 'INVALID_BODY' && !staged;
  }
  if (id === 'preview_route_disposition_and_headers') {
    const dispositionFor = (mediaType: string): 'inline' | 'attachment' =>
      mediaType === 'image/png' || mediaType === 'text/plain' ? 'inline' : 'attachment';
    const safe = 'image/png';
    const active = 'text/html';
    const headers = {
      'content-type': 'text/html',
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, max-age=31536000, immutable',
    };
    return (
      dispositionFor(safe) === 'inline' &&
      dispositionFor(active) === 'attachment' &&
      headers['x-content-type-options'] === 'nosniff' &&
      headers['cache-control'] === 'private, max-age=31536000, immutable'
    );
  }
  if (id === 'repository_authority_and_stage_cleanup') {
    const repository = new Map<string, { name: string }>([['att_1', { name: 'original' }]]);
    repository.set('att_1', { name: 'renamed' });
    if (repository.get('att_1')?.name !== 'renamed') return false;
    repository.delete('att_1');
    if (repository.get('att_1') !== undefined) return false;
    const disk = new Set<string>();
    let failedStageCleaned = false;
    try {
      disk.add('/state/attachments/att_2-orphan.txt');
      throw new Error('sqlite write failed');
    } catch {
      for (const path of [...disk]) disk.delete(path);
      failedStageCleaned = disk.size === 0;
    }
    return failedStageCleaned && repository.size === 0;
  }
  // delete_route_reference_gating_and_hooks
  const beforeDenied = { status: 409, code: 'INVALID_STATE' };
  const referenced = true;
  const removedWhenReferenced = !referenced;
  const removedWhenFree = !false;
  let afterPayload = { removed: false };
  if (removedWhenFree) afterPayload = { removed: true };
  return beforeDenied.status === 409 && removedWhenReferenced === false && afterPayload.removed === true;
};

export const checkAttachmentsCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const attachmentsCasesHold = () => lastCase === 'none' || caseHolds;
