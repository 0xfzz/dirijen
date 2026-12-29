/**
 * Content-addressed media store + image transcoder port for tool-read images.
 *
 * The runtime treats this as a narrow port: decoded media input goes in, a
 * stable `ToolMediaRef`-compatible record comes out, and bytes are compressed,
 * metadata-stripped, deduplicated and bounded under `<stateDir>/media`.
 * The concrete image codec (Skia via `@napi-rs/canvas`) is loaded lazily so
 * non-media sessions and tests with a fake transcoder never touch native code.
 */
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { FileSystem } from '@dirijen/protocol';
import { writeFileAtomic } from './atomic-write.ts';
import { nodeFileSystem } from './fs.ts';
import { parseJsonText, writeJsonAtomic } from './json-file.ts';

export const DEFAULT_MEDIA_MAX_EDGE = 1600;
export const DEFAULT_MEDIA_MAX_OUTPUT_BYTES = 512 * 1024;
export const DEFAULT_MEDIA_MAX_INPUT_BYTES = 20 * 1024 * 1024;
export const DEFAULT_MEDIA_MAX_TOTAL_BYTES = 256 * 1024 * 1024;
export const DEFAULT_MEDIA_MAX_NAME_LENGTH = 200;
export const DEFAULT_MEDIA_TRANSCODE_QUALITY = 82;
export const DEFAULT_MEDIA_TRANSCODE_ATTEMPTS = 5;
export const DEFAULT_MEDIA_TRANSCODE_SCALE_STEP = 0.75;
export const DEFAULT_MEDIA_TRANSCODE_MIN_QUALITY = 45;
export const DEFAULT_MEDIA_TRANSCODE_QUALITY_STEP = 12;

export const SAFE_MEDIA_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp'] as const;
type SafeMediaType = (typeof SAFE_MEDIA_TYPES)[number];
const SAFE_MEDIA_TYPE_SET = new Set<string>(SAFE_MEDIA_TYPES);
const MEDIA_ID_RE = /^[a-f0-9]{64}$/;

export interface ImageTranscodeInput {
  readonly data: Uint8Array;
  readonly mediaType: string;
  readonly name?: string | undefined;
}

export interface ImageTranscodeOutput {
  readonly bytes: Uint8Array;
  readonly mediaType: string;
  readonly width: number;
  readonly height: number;
}

export interface ImageTranscoderPort {
  transcode(input: ImageTranscodeInput): Promise<ImageTranscodeOutput | undefined>;
}

export interface MediaStorePutInput {
  readonly data: Uint8Array;
  readonly mediaType: string;
  readonly name?: string | undefined;
}

export interface StoredMediaInfo {
  readonly mediaId: string;
  readonly mediaType: string;
  readonly name?: string | undefined;
  readonly width?: number | undefined;
  readonly height?: number | undefined;
  readonly bytes: number;
}

export interface StoredMediaFile {
  readonly info: StoredMediaInfo;
  readonly bytes: Uint8Array;
}

export interface MediaStorePort {
  readonly dir: string;
  /** Transcode (when possible), content-address, store and return metadata. */
  put(input: MediaStorePutInput): Promise<StoredMediaInfo | undefined>;
  read(mediaId: string): Promise<StoredMediaFile | undefined>;
  has(mediaId: string): Promise<boolean>;
  delete(mediaId: string): Promise<void>;
  /** Remove stored media whose ids are not in `referencedIds`. */
  gc(referencedIds: ReadonlySet<string>): Promise<number>;
}

export interface MediaStoreOptions {
  readonly dir: string;
  readonly fs?: FileSystem | undefined;
  readonly transcoder?: ImageTranscoderPort | undefined;
  readonly maxEdge?: number | undefined;
  readonly maxOutputBytes?: number | undefined;
  readonly maxInputBytes?: number | undefined;
  readonly maxTotalBytes?: number | undefined;
  /** Max characters kept from a media display name. */
  readonly maxNameLength?: number | undefined;
}

export interface ImageTranscoderOptions {
  readonly maxEdge?: number | undefined;
  readonly maxOutputBytes?: number | undefined;
  /** Initial WebP quality (1-100). */
  readonly initialQuality?: number | undefined;
  /** Max downscale/quality retry attempts. */
  readonly maxAttempts?: number | undefined;
  /** Multiplicative downscale factor per attempt (0-1). */
  readonly scaleStep?: number | undefined;
  /** Minimum encodable quality (1-100). */
  readonly minQuality?: number | undefined;
  /** Quality decrement per attempt. */
  readonly qualityStep?: number | undefined;
}

export function normalizeMediaType(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const value = raw.split(';')[0]?.trim().toLowerCase();
  return value === undefined || value === '' ? undefined : value;
}

export function isSafeMediaType(mediaType: string): boolean {
  return SAFE_MEDIA_TYPE_SET.has(normalizeMediaType(mediaType) ?? '');
}

export function sniffRasterMediaType(bytes: Uint8Array): SafeMediaType | undefined {
  const at = (index: number): number => bytes[index] ?? -1;
  if (bytes.length >= 8 && at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) {
    return 'image/png';
  }
  if (bytes.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg';
  if (
    bytes.length >= 6 &&
    at(0) === 0x47 &&
    at(1) === 0x49 &&
    at(2) === 0x46 &&
    at(3) === 0x38 &&
    (at(4) === 0x37 || at(4) === 0x39) &&
    at(5) === 0x61
  ) {
    return 'image/gif';
  }
  if (
    bytes.length >= 12 &&
    at(0) === 0x52 &&
    at(1) === 0x49 &&
    at(2) === 0x46 &&
    at(3) === 0x46 &&
    at(8) === 0x57 &&
    at(9) === 0x45 &&
    at(10) === 0x42 &&
    at(11) === 0x50
  ) {
    return 'image/webp';
  }
  if (bytes.length >= 2 && at(0) === 0x42 && at(1) === 0x4d) return 'image/bmp';
  return undefined;
}

/** Decode a base64 or `data:image/...;base64,...` payload into raw bytes. */
export function decodeMediaPayload(
  data: string,
  declaredMediaType?: string | undefined,
): { readonly bytes: Uint8Array; readonly mediaType: string | undefined } | undefined {
  const trimmed = data.trim();
  if (trimmed === '') return undefined;
  let mediaType = normalizeMediaType(declaredMediaType);
  let payload = trimmed;
  if (trimmed.startsWith('data:')) {
    const comma = trimmed.indexOf(',');
    if (comma < 0) return undefined;
    const meta = trimmed.slice(5, comma);
    if (!/;base64(?:;|$)/i.test(meta)) return undefined;
    const mime = meta.split(';')[0];
    if (mime !== undefined && mime !== '') mediaType = normalizeMediaType(mime);
    payload = trimmed.slice(comma + 1);
  }
  try {
    const bytes = new Uint8Array(Buffer.from(payload, 'base64'));
    return bytes.byteLength > 0 ? { bytes, mediaType } : undefined;
  } catch {
    return undefined;
  }
}

let canvasModulePromise: Promise<typeof import('@napi-rs/canvas') | undefined> | undefined;

function loadCanvasModule(): Promise<typeof import('@napi-rs/canvas') | undefined> {
  canvasModulePromise ??= import('@napi-rs/canvas').catch(() => undefined);
  return canvasModulePromise;
}

type CanvasModule = typeof import('@napi-rs/canvas');
type CanvasImage = Awaited<ReturnType<CanvasModule['loadImage']>>;

async function loadCanvasImage(canvas: CanvasModule, data: Uint8Array): Promise<CanvasImage | undefined> {
  try {
    return await canvas.loadImage(Buffer.from(data));
  } catch {
    return undefined;
  }
}

function encodeCanvasImage(
  canvas: CanvasModule,
  image: CanvasImage,
  width: number,
  height: number,
  quality: number,
): ImageTranscodeOutput | undefined {
  try {
    const target = canvas.createCanvas(width, height);
    const context = target.getContext('2d');
    context.drawImage(image, 0, 0, width, height);
    const encoded = target.toBuffer('image/webp', quality);
    const bytes = new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength);
    return { bytes, mediaType: 'image/webp', width, height };
  } catch {
    return undefined;
  }
}

async function decodeRasterCanvasImage(
  input: ImageTranscodeInput,
): Promise<{ canvas: CanvasModule; image: CanvasImage } | undefined> {
  const declared = normalizeMediaType(input.mediaType);
  if (declared === undefined || !SAFE_MEDIA_TYPE_SET.has(declared)) return undefined;
  const canvas = await loadCanvasModule();
  if (canvas === undefined) return undefined;
  const image = await loadCanvasImage(canvas, input.data);
  return image === undefined ? undefined : { canvas, image };
}

/**
 * Concrete image transcoder: decodes a safe raster image, strips metadata by
 * redrawing onto a fresh canvas, downscales to max edge and re-encodes as WebP
 * within the output cap. Returns `undefined` when decoding/encoding fails so
 * the store can fall back to a bounded original or drop the media.
 */
export function createCanvasImageTranscoder(opts: ImageTranscoderOptions = {}): ImageTranscoderPort {
  const maxEdge = Math.max(1, Math.floor(opts.maxEdge ?? DEFAULT_MEDIA_MAX_EDGE));
  const maxOutputBytes = Math.max(1, Math.floor(opts.maxOutputBytes ?? DEFAULT_MEDIA_MAX_OUTPUT_BYTES));
  const initialQuality = Math.min(
    100,
    Math.max(1, Math.floor(opts.initialQuality ?? DEFAULT_MEDIA_TRANSCODE_QUALITY)),
  );
  const maxAttempts = Math.max(1, Math.floor(opts.maxAttempts ?? DEFAULT_MEDIA_TRANSCODE_ATTEMPTS));
  const minQuality = Math.min(
    100,
    Math.max(1, Math.floor(opts.minQuality ?? DEFAULT_MEDIA_TRANSCODE_MIN_QUALITY)),
  );
  const qualityStep = Math.max(0, Math.floor(opts.qualityStep ?? DEFAULT_MEDIA_TRANSCODE_QUALITY_STEP));
  const requestedScaleStep = opts.scaleStep ?? DEFAULT_MEDIA_TRANSCODE_SCALE_STEP;
  const scaleStep =
    Number.isFinite(requestedScaleStep) && requestedScaleStep > 0 && requestedScaleStep < 1
      ? requestedScaleStep
      : DEFAULT_MEDIA_TRANSCODE_SCALE_STEP;

  return {
    async transcode(input) {
      const decoded = await decodeRasterCanvasImage(input);
      if (decoded === undefined) return undefined;
      const { canvas, image } = decoded;
      const sourceWidth = image.width;
      const sourceHeight = image.height;
      if (!(sourceWidth > 0) || !(sourceHeight > 0)) return undefined;
      let scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight));
      let quality = initialQuality;
      let smallest: ImageTranscodeOutput | undefined;
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        const width = Math.max(1, Math.round(sourceWidth * scale));
        const height = Math.max(1, Math.round(sourceHeight * scale));
        const output = encodeCanvasImage(canvas, image, width, height, quality);
        if (output === undefined) return smallest;
        if (smallest === undefined || output.bytes.byteLength < smallest.bytes.byteLength) smallest = output;
        if (output.bytes.byteLength <= maxOutputBytes) return output;
        scale *= scaleStep;
        quality = Math.max(minQuality, quality - qualityStep);
      }
      return smallest;
    },
  };
}

function mediaPaths(dir: string, mediaId: string): { readonly bytes: string; readonly meta: string } {
  return { bytes: join(dir, mediaId), meta: join(dir, `${mediaId}.json`) };
}

function cleanName(name: string | undefined, maxLength: number): string | undefined {
  if (name === undefined) return undefined;
  let cleaned = '';
  for (const char of name) {
    const code = char.charCodeAt(0);
    if (code >= 0x20 && code !== 0x7f) cleaned += char;
  }
  const trimmed = cleaned.trim();
  if (trimmed === '') return undefined;
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
}

function parseStoredMeta(raw: unknown, mediaId: string, byteLength: number): StoredMediaInfo | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const mediaType = normalizeMediaType(
    typeof record['mediaType'] === 'string' ? record['mediaType'] : undefined,
  );
  if (mediaType === undefined || !SAFE_MEDIA_TYPE_SET.has(mediaType)) return undefined;
  const name = typeof record['name'] === 'string' && record['name'] !== '' ? record['name'] : undefined;
  const width =
    typeof record['width'] === 'number' && Number.isFinite(record['width']) && record['width'] > 0
      ? Math.round(record['width'])
      : undefined;
  const height =
    typeof record['height'] === 'number' && Number.isFinite(record['height']) && record['height'] > 0
      ? Math.round(record['height'])
      : undefined;
  return {
    mediaId,
    mediaType,
    ...(name !== undefined ? { name } : {}),
    ...(width !== undefined ? { width } : {}),
    ...(height !== undefined ? { height } : {}),
    bytes: byteLength,
  };
}

interface PreparedMedia {
  bytes: Uint8Array;
  mediaType: string;
  width?: number;
  height?: number;
}

function validTranscodedMedia(
  output: ImageTranscodeOutput | undefined,
  maxOutputBytes: number,
): PreparedMedia | undefined {
  if (output === undefined) return undefined;
  const mediaType = normalizeMediaType(output.mediaType);
  if (
    output.bytes.byteLength === 0 ||
    output.bytes.byteLength > maxOutputBytes ||
    mediaType === undefined ||
    !SAFE_MEDIA_TYPE_SET.has(mediaType) ||
    !(output.width > 0) ||
    !(output.height > 0)
  ) {
    return undefined;
  }
  return {
    bytes: output.bytes,
    mediaType,
    width: Math.round(output.width),
    height: Math.round(output.height),
  };
}

async function prepareMediaForStorage(
  input: MediaStorePutInput,
  transcoder: ImageTranscoderPort,
  maxOutputBytes: number,
): Promise<PreparedMedia | undefined> {
  let prepared: PreparedMedia | undefined;
  try {
    prepared = validTranscodedMedia(await transcoder.transcode(input), maxOutputBytes);
  } catch {
    prepared = undefined;
  }
  if (prepared !== undefined) return prepared;
  // Codec unavailable/corrupt: keep a bounded original for safe raster types,
  // never an unbounded or unsafe payload.
  if (input.data.byteLength > maxOutputBytes) return undefined;
  const mediaType = sniffRasterMediaType(input.data);
  return mediaType === undefined ? undefined : { bytes: input.data, mediaType };
}

interface StoredMediaEntry {
  id: string;
  size: number;
  mtimeMs: number;
}

async function collectStoredMediaEntries(
  fs: FileSystem,
  dir: string,
): Promise<{ entries: StoredMediaEntry[]; total: number }> {
  const files = await fs.readdir(dir);
  const entries: StoredMediaEntry[] = [];
  let total = 0;
  for (const name of files) {
    if (!MEDIA_ID_RE.test(name)) continue;
    const info = await fs.stat(join(dir, name)).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    });
    if (info === undefined || !info.isFile()) continue;
    total += info.size;
    entries.push({ id: name, size: info.size, mtimeMs: info.mtimeMs });
  }
  return { entries, total };
}

/**
 * Create a content-addressed media store rooted at `opts.dir`.
 * Deduplicates by compressed bytes' SHA-256 and evicts oldest media when the
 * bounded total size is exceeded.
 */
export function createMediaStore(opts: MediaStoreOptions): MediaStorePort {
  const dir = opts.dir;
  const fs = opts.fs ?? nodeFileSystem;
  const maxEdge = opts.maxEdge ?? DEFAULT_MEDIA_MAX_EDGE;
  const maxOutputBytes = opts.maxOutputBytes ?? DEFAULT_MEDIA_MAX_OUTPUT_BYTES;
  const maxInputBytes = opts.maxInputBytes ?? DEFAULT_MEDIA_MAX_INPUT_BYTES;
  const maxTotalBytes = opts.maxTotalBytes ?? DEFAULT_MEDIA_MAX_TOTAL_BYTES;
  const maxNameLength = Math.max(1, Math.floor(opts.maxNameLength ?? DEFAULT_MEDIA_MAX_NAME_LENGTH));
  const transcoder =
    opts.transcoder ??
    createCanvasImageTranscoder({
      maxEdge,
      maxOutputBytes,
    });

  const ensureDir = async (): Promise<void> => {
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  };

  const writeAtomic = async (path: string, bytes: Uint8Array): Promise<void> => {
    await writeFileAtomic(path, bytes, { mode: 0o600 }, fs);
  };

  const readMeta = async (mediaId: string, byteLength: number): Promise<StoredMediaInfo | undefined> => {
    try {
      const raw = parseJsonText(await fs.readFile(mediaPaths(dir, mediaId).meta, 'utf8'));
      return parseStoredMeta(raw, mediaId, byteLength);
    } catch {
      return undefined;
    }
  };

  const removeMediaPaths = async (
    paths: readonly string[],
    shouldIgnore: (error: unknown) => boolean,
  ): Promise<void> => {
    for (const path of paths) {
      try {
        await fs.unlink(path);
      } catch (error) {
        if (!shouldIgnore(error)) throw error;
      }
    }
  };

  const removeStoredMedia = async (mediaId: string): Promise<void> => {
    const paths = mediaPaths(dir, mediaId);
    await removeMediaPaths(
      [paths.bytes, paths.meta],
      (error) => (error as NodeJS.ErrnoException).code === 'ENOENT',
    );
  };

  const enforceTotalCap = async (keepId: string): Promise<boolean> => {
    const { entries, total: initialTotal } = await collectStoredMediaEntries(fs, dir);
    if (initialTotal <= maxTotalBytes) return true;
    entries.sort((a, b) => a.mtimeMs - b.mtimeMs);
    let total = initialTotal;
    for (const entry of entries) {
      if (total <= maxTotalBytes) break;
      if (entry.id === keepId && entries.length > 1) {
        // Keep the freshly inserted file unless it alone exceeds the cap;
        // rotate it to the end of the eviction order by breaking ties above.
        continue;
      }
      await removeStoredMedia(entry.id);
      // Only successful removals free budget; never hide an eviction failure.
      total -= entry.size;
      if (entry.id === keepId) return false;
    }
    return true;
  };

  const storePreparedMedia = async (
    info: StoredMediaInfo,
    bytes: Uint8Array,
  ): Promise<StoredMediaInfo | undefined> => {
    const paths = mediaPaths(dir, info.mediaId);
    const existing = await fs.stat(paths.bytes).catch(() => undefined);
    const metaExisted = (await fs.stat(paths.meta).catch(() => undefined))?.isFile() === true;
    let insertedBytes = false;
    let insertedMeta = false;
    const rollbackNewFiles = async (): Promise<void> => {
      // Best-effort compensation must preserve the original storage failure.
      await removeMediaPaths(
        [insertedBytes ? paths.bytes : undefined, insertedMeta ? paths.meta : undefined].filter(
          (path): path is string => path !== undefined,
        ),
        () => true,
      );
    };
    try {
      if (existing === undefined || !existing.isFile()) {
        await writeAtomic(paths.bytes, bytes);
        insertedBytes = existing === undefined;
      }
      const existingInfo = await readMeta(info.mediaId, bytes.byteLength);
      const meta = existingInfo ?? info;
      // Metadata goes through the shared JSON + atomic-write helper (mkdir +
      // temp file + fsync + rename), so a missing parent dir or crash cannot
      // corrupt or tear it.
      await writeJsonAtomic(paths.meta, meta, { mode: 0o600 }, fs);
      insertedMeta = !metaExisted;
      const retained = await enforceTotalCap(info.mediaId);
      if (!retained) {
        await rollbackNewFiles();
        return undefined;
      }
      return meta;
    } catch (error) {
      await rollbackNewFiles();
      throw error;
    }
  };

  return {
    dir,
    async put(input) {
      const declared = normalizeMediaType(input.mediaType);
      if (declared === undefined || !SAFE_MEDIA_TYPE_SET.has(declared)) return undefined;
      if (input.data.byteLength === 0 || input.data.byteLength > maxInputBytes) return undefined;
      if (sniffRasterMediaType(input.data) === undefined) return undefined;
      const name = cleanName(input.name, maxNameLength);
      const prepared = await prepareMediaForStorage(
        {
          data: input.data,
          mediaType: declared,
          ...(name !== undefined ? { name } : {}),
        },
        transcoder,
        maxOutputBytes,
      );
      if (prepared === undefined || prepared.bytes.byteLength > maxTotalBytes) return undefined;
      const mediaId = createHash('sha256').update(prepared.bytes).digest('hex');
      const info: StoredMediaInfo = {
        mediaId,
        mediaType: prepared.mediaType,
        ...(name !== undefined ? { name } : {}),
        ...(prepared.width !== undefined ? { width: prepared.width } : {}),
        ...(prepared.height !== undefined ? { height: prepared.height } : {}),
        bytes: prepared.bytes.byteLength,
      };
      await ensureDir();
      return storePreparedMedia(info, prepared.bytes);
    },

    async read(mediaId) {
      if (!MEDIA_ID_RE.test(mediaId)) return undefined;
      const paths = mediaPaths(dir, mediaId);
      try {
        const bytes = new Uint8Array(await fs.readFile(paths.bytes));
        const info = await readMeta(mediaId, bytes.byteLength);
        if (info === undefined) return undefined;
        return { info, bytes };
      } catch {
        return undefined;
      }
    },

    async has(mediaId) {
      if (!MEDIA_ID_RE.test(mediaId)) return false;
      const info = await fs.stat(mediaPaths(dir, mediaId).bytes).catch(() => undefined);
      return info?.isFile() === true;
    },

    async delete(mediaId) {
      if (!MEDIA_ID_RE.test(mediaId)) return;
      const paths = mediaPaths(dir, mediaId);
      await fs.unlink(paths.bytes).catch(() => undefined);
      await fs.unlink(paths.meta).catch(() => undefined);
    },

    async gc(referencedIds) {
      const files = await fs.readdir(dir).catch(() => []);
      const seen = new Set<string>();
      let removed = 0;
      for (const name of files) {
        if (name.endsWith('.json')) {
          const id = name.slice(0, -5);
          if (MEDIA_ID_RE.test(id)) seen.add(id);
        } else if (MEDIA_ID_RE.test(name)) {
          seen.add(name);
        } else if (name.includes('.tmp')) {
          await fs.unlink(join(dir, name)).catch(() => undefined);
        }
      }
      for (const id of seen) {
        if (referencedIds.has(id)) continue;
        await fs.unlink(mediaPaths(dir, id).bytes).catch(() => undefined);
        await fs.unlink(mediaPaths(dir, id).meta).catch(() => undefined);
        removed += 1;
      }
      return removed;
    },
  };
}

/** Media store rooted at `<stateDir>/media` with the default image transcoder. */
export function createStateMediaStore(
  stateDir: string,
  opts: Omit<MediaStoreOptions, 'dir'> = {},
): MediaStorePort {
  return createMediaStore({ ...opts, dir: join(stateDir, 'media') });
}
