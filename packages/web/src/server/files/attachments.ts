import { tmpdir } from 'node:os';
import { basename, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readJsonFile } from '@dirijen/platform';
import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import type {
  Attachment,
  MessageAttachment,
  PromptAttachmentInput,
  UploadedAttachment,
} from '@dirijen/web-sdk';
import {
  ATTACHMENT_WORKSPACE_DIR,
  extensionForMimeType,
  normalizeWorkspaceAttachmentPath,
  resolveAttachmentMediaType,
} from '@dirijen/web-sdk';
import * as v from 'valibot';
import { HttpError } from '../http.ts';
import { openWebDatabase, type WebDatabase } from '../state/sqlite-db.ts';
import { resolveWithinAnyRoot } from './files-policy.ts';

/** 20 MiB per uploaded file — ample for screenshots, PDFs, and code files without unbounded RAM. */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

const VALID_ID_RE = /^att_[a-f0-9-]+$/i;
const ATTACHMENT_WORKSPACE_SEGMENTS = ATTACHMENT_WORKSPACE_DIR.split('/');

/** Parse a file/data URI or absolute path into a filesystem path when possible. */
export function attachmentDiskPath(uri: string): string | undefined {
  const trimmed = uri.trim();
  if (trimmed === '' || trimmed.startsWith('data:')) return undefined;
  if (trimmed.startsWith('file://')) {
    try {
      return fileURLToPath(trimmed);
    } catch {
      return undefined;
    }
  }
  if (trimmed.startsWith('/') || /^[A-Za-z]:[\\/]/.test(trimmed)) return trimmed;
  return undefined;
}

export interface StoredAttachment {
  id: string;
  name: string;
  mediaType: string;
  size: number;
  filePath: string;
  createdAt: number;
  /** Explicit workspace storage root when staged outside the default stateDir/attachments root. */
  workspaceRoot?: string;
}

const LegacyStoredAttachmentSchema = v.object({
  id: v.string(),
  name: v.string(),
  mediaType: v.string(),
  size: v.number(),
  filePath: v.string(),
  createdAt: v.exactOptional(v.number()),
  workspaceRoot: v.exactOptional(v.string()),
});

/**
 * Attachment metadata repository port. SQLite is the authoritative
 * implementation whenever a database exists; the in-memory variant is only a
 * fallback for ephemeral attachment stores without a state directory.
 */
export interface AttachmentRecordRepository {
  get(id: string): StoredAttachment | undefined;
  list(): StoredAttachment[];
  put(record: StoredAttachment): void;
  delete(id: string): void;
}

export interface AttachmentStoreOptions {
  readonly now?: () => number;
  readonly randomUUID?: () => string;
  /** Override persistence (tests); defaults to SQLite when a DB exists. */
  readonly repository?: AttachmentRecordRepository;
}

export interface AttachmentStore {
  stage(input: {
    data: Uint8Array;
    name?: string;
    mediaType?: string;
    cwd?: string;
  }): Promise<UploadedAttachment>;
  read(id: string): Promise<{ record: StoredAttachment; bytes: Uint8Array }>;
  remove(id: string): Promise<void>;
  resolvePromptInputs(inputs: readonly PromptAttachmentInput[]): Promise<{
    coreAttachments: Attachment[];
    displayAttachments: MessageAttachment[];
  }>;
  dispose(): Promise<void>;
}

function sanitizeDisplayName(raw: string | undefined, mediaType: string): string {
  const leaf = raw ? basename(raw.trim()) : '';
  const cleaned = leaf.replace(/[\0\r\n<>:"/\\|?*]+/g, '_').replace(/^\.+/, '');
  if (cleaned !== '') return cleaned.slice(0, 120);
  const ext = extensionForMimeType(mediaType);
  return `attachment${ext}`;
}

function sanitizeStorageFileName(displayName: string, mediaType: string): string {
  const parsedExt = extname(displayName)
    .replace(/[^.a-zA-Z0-9_-]/g, '')
    .slice(0, 16);
  const ext = parsedExt || extensionForMimeType(mediaType);
  const stem = displayName.slice(0, displayName.length - extname(displayName).length);
  const safeStem =
    stem
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 64) || 'file';
  return `${safeStem}${ext}`;
}

function basenameFromUri(uri: string): string {
  if (uri.startsWith('data:')) return 'inline-attachment';
  const filePath = attachmentDiskPath(uri);
  if (filePath !== undefined) return basename(filePath) || 'attachment';
  try {
    return basename(uri) || 'attachment';
  } catch {
    return 'attachment';
  }
}

interface AttachmentRow {
  id: string;
  name: string;
  media_type: string;
  size: number;
  file_path: string;
  created_at: number;
  workspace_root?: string | null;
}

const AttachmentRowSchema = v.object({
  id: v.string(),
  name: v.string(),
  media_type: v.string(),
  size: v.number(),
  file_path: v.string(),
  created_at: v.number(),
  workspace_root: v.optional(v.nullable(v.string())),
});

function decodeAttachmentRow(row: unknown): StoredAttachment | undefined {
  const parsed = v.safeParse(AttachmentRowSchema, row);
  if (!parsed.success) return undefined;
  const value = parsed.output;
  return {
    id: value.id,
    name: value.name,
    mediaType: value.media_type,
    size: value.size,
    filePath: value.file_path,
    createdAt: value.created_at,
    ...(typeof value.workspace_root === 'string' && value.workspace_root !== ''
      ? { workspaceRoot: value.workspace_root }
      : {}),
  };
}

function createSqliteAttachmentRepository(db: WebDatabase['db']): AttachmentRecordRepository {
  const listStmt = db.prepare('SELECT * FROM attachments');
  const getStmt = db.prepare('SELECT * FROM attachments WHERE id = ?');
  const putStmt = db.prepare(
    `INSERT OR REPLACE INTO attachments
       (id, name, media_type, size, file_path, created_at, workspace_root)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const deleteStmt = db.prepare('DELETE FROM attachments WHERE id = ?');

  return {
    get(id) {
      const row = getStmt.get(id) as AttachmentRow | undefined;
      return row === undefined ? undefined : decodeAttachmentRow(row);
    },
    list() {
      const rows = listStmt.all() as AttachmentRow[] | undefined;
      const out: StoredAttachment[] = [];
      for (const row of rows ?? []) {
        const decoded = decodeAttachmentRow(row);
        if (decoded !== undefined) out.push(decoded);
      }
      return out;
    },
    put(record) {
      putStmt.run(
        record.id,
        record.name,
        record.mediaType,
        record.size,
        record.filePath,
        record.createdAt,
        record.workspaceRoot ?? null,
      );
    },
    delete(id) {
      deleteStmt.run(id);
    },
  };
}

function createMemoryAttachmentRepository(): AttachmentRecordRepository {
  const records = new Map<string, StoredAttachment>();
  return {
    get: (id) => records.get(id),
    list: () => [...records.values()],
    put: (record) => {
      records.set(record.id, record);
    },
    delete: (id) => {
      records.delete(id);
    },
  };
}

export async function createAttachmentStore(
  stateDir?: string,
  injectedDb?: WebDatabase,
  fs: FileSystem = nodeFileSystem,
  options: AttachmentStoreOptions = {},
): Promise<AttachmentStore> {
  const now = options.now ?? Date.now;
  const generateId = options.randomUUID ?? (() => crypto.randomUUID());
  const ownedTmp = stateDir === undefined;
  const dir = stateDir
    ? join(stateDir, 'attachments')
    : await fs.mkdtemp(join(tmpdir(), 'dirijen-web-attachments-'));
  const resolvedRoot = resolve(dir);
  const legacyIndexFile = join(resolvedRoot, 'index.json');

  await fs.mkdir(resolvedRoot, { recursive: true, mode: 0o700 });
  const webDb = injectedDb ?? (stateDir ? await openWebDatabase(stateDir, true) : null);
  const repository =
    options.repository ??
    (webDb ? createSqliteAttachmentRepository(webDb.db) : createMemoryAttachmentRepository());

  if (webDb) {
    const rows = repository.list();
    if (rows.length === 0 && stateDir) {
      // One-time import from legacy `attachments/index.json`
      try {
        const saved = await readJsonFile(legacyIndexFile, (value) => {
          if (!Array.isArray(value)) return [];
          const decoded: Array<Omit<StoredAttachment, 'createdAt'> & { createdAt?: number }> = [];
          for (const entry of value) {
            const parsed = v.safeParse(LegacyStoredAttachmentSchema, entry);
            if (parsed.success) decoded.push(parsed.output);
          }
          return decoded;
        });
        webDb.db.exec('BEGIN IMMEDIATE;');
        try {
          for (const item of saved) {
            const createdAt = item.createdAt ?? now();
            repository.put({ ...item, createdAt });
          }
          webDb.db.exec('COMMIT;');
        } catch (err) {
          webDb.db.exec('ROLLBACK;');
          throw err;
        }
      } catch {
        /* first run */
      }
    }
  }

  const ensureContained = (filePath: string, allowedRoots: readonly string[]): string => {
    const contained = resolveWithinAnyRoot(allowedRoots, filePath);
    if (contained === null) {
      throw new HttpError(403, 'FORBIDDEN', 'attachment path escapes storage root');
    }
    return contained;
  };

  const rootsForRecord = (record: StoredAttachment): readonly string[] =>
    record.workspaceRoot !== undefined ? [resolvedRoot, record.workspaceRoot] : [resolvedRoot];

  return {
    async stage(input) {
      if (input.data.length === 0) {
        throw new HttpError(400, 'INVALID_BODY', 'attachment body cannot be empty');
      }
      if (input.data.length > MAX_ATTACHMENT_BYTES) {
        throw new HttpError(413, 'BODY_TOO_LARGE', `attachment exceeds ${MAX_ATTACHMENT_BYTES} bytes limit`);
      }
      const mediaType = resolveAttachmentMediaType(input.mediaType, input.name);
      const name = sanitizeDisplayName(input.name, mediaType);
      const storageName = sanitizeStorageFileName(name, mediaType);
      const id = `att_${generateId()}`;
      const cwdRoot = input.cwd && input.cwd.trim() !== '' ? resolve(input.cwd) : undefined;
      const targetRoot =
        cwdRoot !== undefined ? resolve(cwdRoot, ...ATTACHMENT_WORKSPACE_SEGMENTS) : resolvedRoot;
      if (targetRoot !== resolvedRoot) {
        await fs.mkdir(targetRoot, { recursive: true, mode: 0o700 });
      }
      const allowedRoots = targetRoot === resolvedRoot ? [resolvedRoot] : [resolvedRoot, targetRoot];
      const filePath = ensureContained(join(targetRoot, `${id}-${storageName}`), allowedRoots);
      const workspacePath =
        cwdRoot !== undefined ? normalizeWorkspaceAttachmentPath(relative(cwdRoot, filePath)) : null;

      await fs.writeFile(filePath, input.data, { mode: 0o600 });
      const record: StoredAttachment = {
        id,
        name,
        mediaType,
        size: input.data.length,
        filePath,
        createdAt: now(),
        ...(targetRoot !== resolvedRoot ? { workspaceRoot: targetRoot } : {}),
      };
      try {
        repository.put(record);
      } catch (error) {
        // Keep disk and metadata consistent: never leave an untracked file
        // behind when the authoritative record write fails.
        await fs.unlink(filePath).catch(() => {});
        throw error;
      }

      return {
        id,
        name,
        mediaType,
        size: record.size,
        uri: pathToFileURL(filePath).href,
        previewUrl: `/api/attachments/${id}`,
        ...(workspacePath !== null ? { workspacePath } : {}),
      };
    },

    async read(id) {
      if (!VALID_ID_RE.test(id)) {
        throw new HttpError(404, 'NOT_FOUND', `no attachment '${id}'`);
      }
      const record = repository.get(id);
      if (!record) {
        throw new HttpError(404, 'NOT_FOUND', `no attachment '${id}'`);
      }
      const safePath = ensureContained(record.filePath, rootsForRecord(record));
      try {
        const bytes = await fs.readFile(safePath);
        return { record, bytes };
      } catch {
        throw new HttpError(404, 'NOT_FOUND', `attachment '${id}' is no longer on disk`);
      }
    },

    async remove(id) {
      if (!VALID_ID_RE.test(id)) return;
      const record = repository.get(id);
      if (!record) return;
      const safePath = ensureContained(record.filePath, rootsForRecord(record));
      repository.delete(id);
      await fs.unlink(safePath).catch(() => {});
    },

    async resolvePromptInputs(inputs) {
      const coreAttachments: Attachment[] = [];
      const displayAttachments: MessageAttachment[] = [];

      for (const raw of inputs) {
        if (!raw || typeof raw !== 'object') {
          throw new HttpError(400, 'INVALID_BODY', 'each attachment must be an object');
        }
        const id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : undefined;
        if (id !== undefined) {
          if (!VALID_ID_RE.test(id)) {
            throw new HttpError(404, 'NOT_FOUND', `unknown attachment '${id}'`);
          }
          const rec = repository.get(id);
          if (!rec) {
            throw new HttpError(404, 'NOT_FOUND', `unknown attachment '${id}'`);
          }
          const safePath = ensureContained(rec.filePath, rootsForRecord(rec));
          const name = typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : rec.name;
          const mediaType =
            typeof raw.mediaType === 'string' && raw.mediaType.trim() !== ''
              ? resolveAttachmentMediaType(raw.mediaType, name)
              : rec.mediaType;
          coreAttachments.push({
            uri: pathToFileURL(safePath).href,
            name,
            mediaType,
          });
          displayAttachments.push({
            id: rec.id,
            name,
            mediaType,
            size: rec.size,
            previewUrl: `/api/attachments/${rec.id}`,
          });
          continue;
        }

        const uri = typeof raw.uri === 'string' ? raw.uri.trim() : '';
        if (uri === '') {
          throw new HttpError(400, 'INVALID_BODY', "each attachment requires either 'id' or 'uri'");
        }
        const name =
          typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : basenameFromUri(uri);
        const mediaType =
          typeof raw.mediaType === 'string' && raw.mediaType.trim() !== '' ? raw.mediaType.trim() : undefined;
        coreAttachments.push({
          uri,
          ...(name ? { name } : {}),
          ...(mediaType ? { mediaType } : {}),
        });
        displayAttachments.push({
          name,
          ...(mediaType ? { mediaType } : {}),
          uri,
        });
      }

      return { coreAttachments, displayAttachments };
    },

    async dispose() {
      if (webDb && !injectedDb) {
        await webDb.close();
      }
      if (ownedTmp) {
        await fs.rm(resolvedRoot, { recursive: true, force: true }).catch(() => {});
      }
    },
  };
}
