/**
 * File classification and limits shared by the Files server and client.
 * Pure extension/basename decisions — no filesystem or platform access — so
 * both sides agree on what a path is before the server ever reads it.
 */

export const FILE_KINDS = [
  'text',
  'markdown',
  'image',
  'pdf',
  'audio',
  'video',
  'document',
  'spreadsheet',
  'presentation',
  'csv',
  'archive',
  'binary',
] as const;

export type FileKind = (typeof FILE_KINDS)[number];

/** Text previews read at most this many bytes (filesystem cost guard). */
export const TEXT_PREVIEW_MAX_BYTES = 2 * 1024 * 1024;
/** Raster images larger than this are metadata + download only. */
export const IMAGE_PREVIEW_MAX_BYTES = 20 * 1024 * 1024;
/** PDFs and office documents larger than this download instead of rendering inline. */
export const DOCUMENT_PREVIEW_MAX_BYTES = 50 * 1024 * 1024;
/** One directory page. A larger listing must be paged, never truncated silently. */
export const MAX_DIR_ENTRIES = 500;
/** Filename-search results per response. */
export const MAX_SEARCH_RESULTS = 200;

const IMAGE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.ico',
  '.avif',
  '.tif',
  '.tiff',
  '.heic',
  '.heif',
  '.jxl',
]);
const AUDIO_EXTENSIONS = new Set([
  '.mp3',
  '.mpeg',
  '.wav',
  '.ogg',
  '.oga',
  '.opus',
  '.flac',
  '.m4a',
  '.aac',
  '.weba',
  '.mid',
  '.midi',
]);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.m4v', '.webm', '.mov', '.avi', '.mkv', '.m3u8']);
const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown', '.mdown', '.mdx']);

const DOCUMENT_EXTENSIONS = new Set([
  '.doc',
  '.docx',
  '.docm',
  '.dot',
  '.dotx',
  '.dotm',
  '.odt',
  '.rtf',
  '.pages',
  '.wpd',
  '.wp',
  '.wp5',
  '.wp6',
  '.hwp',
  '.hwpx',
  '.ofd',
  '.epub',
  '.fb2',
  '.umd',
  '.chm',
  '.typ',
  '.typst',
  '.eml',
  '.msg',
  '.mbox',
  '.xps',
]);
const SPREADSHEET_EXTENSIONS = new Set([
  '.xls',
  '.xlsx',
  '.xlsm',
  '.xlsb',
  '.xltx',
  '.xltm',
  '.xlt',
  '.xla',
  '.xlam',
  '.ods',
  '.fods',
  '.numbers',
  '.dbf',
]);
const PRESENTATION_EXTENSIONS = new Set([
  '.ppt',
  '.pptx',
  '.pptm',
  '.pot',
  '.potx',
  '.potm',
  '.ppsx',
  '.ppsm',
  '.odp',
  '.key',
]);
const CSV_EXTENSIONS = new Set(['.csv', '.tsv']);
const ARCHIVE_EXTENSIONS = new Set([
  '.zip',
  '.zipx',
  '.7z',
  '.rar',
  '.tar',
  '.gz',
  '.gzip',
  '.tgz',
  '.bz2',
  '.bzip2',
  '.tbz',
  '.tbz2',
  '.xz',
  '.txz',
  '.lzma',
  '.zst',
  '.tzst',
  '.cab',
  '.ar',
  '.cpio',
  '.iso',
  '.xar',
  '.lha',
  '.lzh',
  '.jar',
  '.war',
  '.ear',
  '.apk',
  '.cbz',
  '.cbr',
]);

/** Source/config text formats shown read-only (and HTML/SVG/diagrams can toggle visual/source). */
const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.log',
  '.lrc',
  '.json',
  '.jsonc',
  '.json5',
  '.ipynb',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.mts',
  '.cts',
  '.tsx',
  '.jsx',
  '.css',
  '.scss',
  '.sass',
  '.less',
  '.styl',
  '.html',
  '.htm',
  '.svg',
  '.xml',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.cnf',
  '.properties',
  '.plist',
  '.env',
  '.sh',
  '.bash',
  '.zsh',
  '.fish',
  '.bat',
  '.ps1',
  '.psm1',
  '.awk',
  '.jq',
  '.py',
  '.rb',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.kts',
  '.scala',
  '.swift',
  '.c',
  '.h',
  '.cpp',
  '.cc',
  '.hpp',
  '.cs',
  '.php',
  '.lua',
  '.r',
  '.zig',
  '.nix',
  '.ex',
  '.exs',
  '.erl',
  '.hs',
  '.clj',
  '.jl',
  '.nim',
  '.dart',
  '.v',
  '.sv',
  '.vhd',
  '.sql',
  '.prisma',
  '.graphql',
  '.gql',
  '.proto',
  '.tf',
  '.hcl',
  '.tfvars',
  '.gradle',
  '.cmake',
  '.bzl',
  '.vue',
  '.svelte',
  '.astro',
  '.tex',
  '.http',
  '.gv',
  '.diff',
  '.patch',
  '.mmd',
  '.mermaid',
  '.drawio',
  '.dio',
  '.excalidraw',
  '.puml',
  '.plantuml',
  '.lock',
]);

/** Extensions that support both rendered visual preview (via universal viewer) and source line mentions. */
const VISUAL_SOURCE_EXTENSIONS = new Set([
  '.svg',
  '.html',
  '.htm',
  '.diff',
  '.patch',
  '.ipynb',
  '.mmd',
  '.mermaid',
  '.drawio',
  '.dio',
  '.excalidraw',
  '.puml',
  '.plantuml',
]);

/** Extensionless files whose conventional basename marks them as text. */
const TEXT_BASENAMES = new Set([
  'makefile',
  'dockerfile',
  'justfile',
  'cmakelists.txt',
  'podfile',
  'cartfile',
  'vagrantfile',
  'brewfile',
  'fastfile',
  'appfile',
  'license',
  'license.md',
  'readme',
  'readme.md',
  'changelog',
  'changelog.md',
  'authors',
  'contributors',
  'copying',
  'notice',
  'gitignore',
  'gitattributes',
  'editorconfig',
  'dockerignore',
  'npmrc',
  'nvmrc',
  'prettierrc',
  'eslintrc',
  'procfile',
  'gemfile',
  'rakefile',
]);

function extensionOf(name: string): string {
  const index = name.lastIndexOf('.');
  if (index <= 0) return '';
  return name.slice(index).toLowerCase();
}

export function isVisualSourceFilename(name: string): boolean {
  return VISUAL_SOURCE_EXTENSIONS.has(extensionOf(name));
}

export function classifyFile(name: string): FileKind {
  const ext = extensionOf(name);
  if (MARKDOWN_EXTENSIONS.has(ext)) return 'markdown';
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (ext === '.pdf') return 'pdf';
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  if (ARCHIVE_EXTENSIONS.has(ext)) return 'archive';
  if (DOCUMENT_EXTENSIONS.has(ext)) return 'document';
  if (SPREADSHEET_EXTENSIONS.has(ext)) return 'spreadsheet';
  if (PRESENTATION_EXTENSIONS.has(ext)) return 'presentation';
  if (CSV_EXTENSIONS.has(ext)) return 'csv';
  if (TEXT_EXTENSIONS.has(ext)) return 'text';
  if (ext === '' && TEXT_BASENAMES.has(name.toLowerCase())) return 'text';
  const lower = name.toLowerCase();
  if (lower.startsWith('.env') || TEXT_BASENAMES.has(lower) || TEXT_BASENAMES.has(lower.replace(/^\./, ''))) {
    return 'text';
  }
  return 'binary';
}

const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.jsonc': 'application/json; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.tif': 'image/tiff',
  '.tiff': 'image/tiff',
  '.heic': 'image/heic',
  '.heif': 'image/heif',
  '.jxl': 'image/jxl',
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.mpeg': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/opus',
  '.weba': 'audio/webm',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.mid': 'audio/midi',
  '.midi': 'audio/midi',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.rtf': 'application/rtf',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xlsm': 'application/vnd.ms-excel.sheet.macroEnabled.12',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.odp': 'application/vnd.oasis.opendocument.presentation',
  '.csv': 'text/csv; charset=utf-8',
  '.tsv': 'text/tab-separated-values; charset=utf-8',
};

const ASSET_ONLY_MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8',
  '.properties': 'text/plain; charset=utf-8',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.bin': 'application/octet-stream',
  '.dat': 'application/octet-stream',
};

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

/**
 * Canonical MIME lookup for static web assets and plugin `dist/` bundles.
 * Falls back to `'application/octet-stream'` for unknown extensions.
 */
export function assetMimeTypeFor(name: string): string {
  const ext = extensionOf(name);
  return MIME_BY_EXT[ext] ?? ASSET_ONLY_MIME_BY_EXT[ext] ?? 'application/octet-stream';
}

/** Return the preferred file extension (including leading dot) for a media type, or `''`. */
export function extensionForMimeType(mediaType: string): string {
  const base = mediaType.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  return EXT_BY_MIME[base] ?? '';
}

/**
 * An allowlisted content type for in-tab rendering and download. Returns null
 * for unknown/executable-ish content, which the server forces to download as
 * an attachment with `application/octet-stream`.
 */
export function mimeTypeFor(name: string): string | null {
  const ext = extensionOf(name);
  const kind = classifyFile(name);
  const mapped = MIME_BY_EXT[ext];
  if (mapped !== undefined) return mapped;
  if (kind === 'text' || kind === 'markdown') return 'text/plain; charset=utf-8';
  if (kind === 'document' || kind === 'spreadsheet' || kind === 'presentation') {
    return 'application/octet-stream';
  }
  return null;
}

/**
 * Resolve a clean `type/subtype` media type for an attachment, falling back to
 * filename-based MIME inference when the caller or browser supplied none or
 * `'application/octet-stream'`.
 */
export function resolveAttachmentMediaType(rawMediaType: string | undefined, fileName?: string): string {
  const base = rawMediaType?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  const validDeclared = /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(base) ? base : '';
  if (validDeclared && validDeclared !== 'application/octet-stream') {
    return validDeclared;
  }
  if (fileName) {
    const inferred = mimeTypeFor(fileName)?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
    if (inferred && inferred !== 'application/octet-stream') {
      return inferred;
    }
  }
  return 'application/octet-stream';
}

const EXTENSION_LANGUAGE: Readonly<Record<string, string>> = {
  ts: 'ts',
  mts: 'ts',
  cts: 'ts',
  tsx: 'tsx',
  js: 'js',
  mjs: 'js',
  cjs: 'js',
  jsx: 'jsx',
  json: 'json',
  jsonc: 'json',
  css: 'css',
  scss: 'css',
  html: 'html',
  htm: 'html',
  xml: 'html',
  svg: 'html',
  md: 'md',
  mdx: 'md',
  py: 'py',
  rs: 'rs',
  go: 'go',
  sh: 'sh',
  bash: 'sh',
  zsh: 'sh',
  yml: 'yaml',
  yaml: 'yaml',
  toml: 'toml',
  sql: 'sql',
};

/** Infer a short highlighter language token from a filename or path. */
export function languageFromPath(path: string): string {
  const clean = path.trim().split('?')[0] ?? '';
  const base = clean.split('/').pop() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) {
    const lower = base.toLowerCase();
    if (lower === 'dockerfile' || lower === 'makefile') return 'sh';
    return 'text';
  }
  const ext = base.slice(dot + 1).toLowerCase();
  return EXTENSION_LANGUAGE[ext] ?? ext;
}
