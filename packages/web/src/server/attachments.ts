import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type {
  Attachment,
  MessageAttachment,
  PromptAttachmentInput,
  UploadedAttachment,
} from '../shared/api.ts';
import { HttpError } from './http.ts';

/** 20 MiB per uploaded file — ample for screenshots, PDFs, and code files without unbounded RAM. */
export const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;

const EXT_BY_MIME: Readonly<Record<string, string>> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/avif': '.avif',
  'image/svg+xml': '.svg',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
  'application/json': '.json',
  'text/csv': '.csv',
};

const VALID_ID_RE = /^att_[a-f0-9-]+$/i;

export interface StoredAttachment {
  id: string;
  name: string;
  mediaType: string;
  size: number;
  filePath: string;
  createdAt: number;
}

export interface AttachmentStore {
  stage(input: { data: Buffer; name?: string; mediaType?: string }): Promise<UploadedAttachment>;
  read(id: string): Promise<{ record: StoredAttachment; bytes: Buffer }>;
  remove(id: string): Promise<void>;
  resolvePromptInputs(inputs: readonly PromptAttachmentInput[]): Promise<{
    coreAttachments: Attachment[];
    displayAttachments: MessageAttachment[];
  }>;
  dispose(): Promise<void>;
}

function normalizeMediaType(raw: string | undefined): string {
  if (!raw) return 'application/octet-stream';
  const base = raw.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(base)) return 'application/octet-stream';
  return base;
}

function sanitizeDisplayName(raw: string | undefined, mediaType: string): string {
  const leaf = raw ? basename(raw.trim()) : '';
  const cleaned = leaf.replace(/[\0\r\n<>:"/\\|?*]+/g, '_').replace(/^\.+/, '');
  if (cleaned !== '') return cleaned.slice(0, 120);
  const ext = EXT_BY_MIME[mediaType] ?? '';
  return `attachment${ext}`;
}

function sanitizeStorageFileName(displayName: string, mediaType: string): string {
  const parsedExt = extname(displayName)
    .replace(/[^.a-zA-Z0-9_-]/g, '')
    .slice(0, 16);
  const ext = parsedExt || (EXT_BY_MIME[mediaType] ?? '');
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
  try {
    const pathname = uri.startsWith('file:') ? decodeURIComponent(new URL(uri).pathname) : uri;
    return basename(pathname) || 'attachment';
  } catch {
    return 'attachment';
  }
}

export async function createAttachmentStore(stateDir?: string): Promise<AttachmentStore> {
  const ownedTmp = stateDir === undefined;
  const dir = stateDir
    ? join(stateDir, 'attachments')
    : await mkdtemp(join(tmpdir(), 'dirijen-web-attachments-'));
  const resolvedRoot = resolve(dir);
  const indexFile = join(resolvedRoot, 'index.json');
  const records = new Map<string, StoredAttachment>();

  await mkdir(resolvedRoot, { recursive: true, mode: 0o700 });
  if (stateDir) {
    try {
      const saved = JSON.parse(await readFile(indexFile, 'utf8')) as StoredAttachment[];
      for (const item of saved) {
        if (item && typeof item.id === 'string' && typeof item.filePath === 'string') {
          records.set(item.id, item);
        }
      }
    } catch {
      /* first run */
    }
  }

  let writeChain = Promise.resolve();
  const persistIndex = async (): Promise<void> => {
    writeChain = writeChain.then(async () => {
      const tmp = `${indexFile}.tmp`;
      await writeFile(tmp, JSON.stringify([...records.values()], null, 2), { mode: 0o600 });
      await rename(tmp, indexFile);
    });
    await writeChain;
  };

  const ensureContained = (filePath: string): string => {
    const resolvedPath = resolve(filePath);
    if (!resolvedPath.startsWith(`${resolvedRoot}${sep}`)) {
      throw new HttpError(403, 'FORBIDDEN', 'attachment path escapes storage root');
    }
    return resolvedPath;
  };

  return {
    async stage(input) {
      if (input.data.length === 0) {
        throw new HttpError(400, 'INVALID_BODY', 'attachment body cannot be empty');
      }
      if (input.data.length > MAX_ATTACHMENT_BYTES) {
        throw new HttpError(413, 'BODY_TOO_LARGE', `attachment exceeds ${MAX_ATTACHMENT_BYTES} bytes limit`);
      }
      const mediaType = normalizeMediaType(input.mediaType);
      const name = sanitizeDisplayName(input.name, mediaType);
      const storageName = sanitizeStorageFileName(name, mediaType);
      const id = `att_${randomUUID()}`;
      const filePath = ensureContained(join(resolvedRoot, `${id}-${storageName}`));

      await writeFile(filePath, input.data, { mode: 0o600 });
      const record: StoredAttachment = {
        id,
        name,
        mediaType,
        size: input.data.length,
        filePath,
        createdAt: Date.now(),
      };
      records.set(id, record);
      await persistIndex();

      return {
        id,
        name,
        mediaType,
        size: record.size,
        uri: pathToFileURL(filePath).href,
        previewUrl: `/api/attachments/${id}`,
      };
    },

    async read(id) {
      if (!VALID_ID_RE.test(id)) {
        throw new HttpError(404, 'NOT_FOUND', `no attachment '${id}'`);
      }
      const record = records.get(id);
      if (!record) {
        throw new HttpError(404, 'NOT_FOUND', `no attachment '${id}'`);
      }
      const safePath = ensureContained(record.filePath);
      try {
        const bytes = await readFile(safePath);
        return { record, bytes };
      } catch {
        throw new HttpError(404, 'NOT_FOUND', `attachment '${id}' is no longer on disk`);
      }
    },

    async remove(id) {
      if (!VALID_ID_RE.test(id)) return;
      const record = records.get(id);
      if (!record) return;
      records.delete(id);
      const safePath = ensureContained(record.filePath);
      await unlink(safePath).catch(() => {});
      await persistIndex();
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
          const rec = records.get(id);
          if (!rec) {
            throw new HttpError(404, 'NOT_FOUND', `unknown attachment '${id}'`);
          }
          const safePath = ensureContained(rec.filePath);
          const name = typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : rec.name;
          const mediaType =
            typeof raw.mediaType === 'string' && raw.mediaType.trim() !== ''
              ? normalizeMediaType(raw.mediaType)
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
      if (ownedTmp) {
        await rm(resolvedRoot, { recursive: true, force: true }).catch(() => {});
      }
    },
  };
}
