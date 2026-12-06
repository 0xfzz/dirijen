/**
 * File classification and limits shared by the Files server and client.
 * Pure extension/basename decisions — no filesystem or platform access — so
 * both sides agree on what a path is before the server ever reads it.
 */

export type FileKind =
  | 'text'
  | 'markdown'
  | 'image'
  | 'pdf'
  | 'audio'
  | 'video'
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'csv'
  | 'binary';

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

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.avif']);
const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.ogg', '.oga', '.flac', '.m4a', '.aac']);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.m4v', '.webm', '.mov', '.avi', '.mkv']);
const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown', '.mdown', '.mdx']);

const DOCUMENT_EXTENSIONS = new Set(['.doc', '.docx', '.odt', '.rtf']);
const SPREADSHEET_EXTENSIONS = new Set(['.xls', '.xlsx', '.xlsm', '.ods']);
const PRESENTATION_EXTENSIONS = new Set(['.ppt', '.pptx', '.odp']);
const CSV_EXTENSIONS = new Set(['.csv', '.tsv']);

/** Source/config text formats shown read-only (and HTML/SVG only as source). */
const TEXT_EXTENSIONS = new Set([
  '.txt',
  '.log',
  '.json',
  '.jsonc',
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
  '.less',
  '.html',
  '.htm',
  '.svg',
  '.xml',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.sh',
  '.bash',
  '.zsh',
  '.fish',
  '.py',
  '.rb',
  '.go',
  '.rs',
  '.java',
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.cs',
  '.php',
  '.sql',
  '.graphql',
  '.gql',
  '.env',
  '.conf',
  '.cnf',
  '.properties',
  '.proto',
  '.vue',
  '.svelte',
  '.dart',
  '.lock',
]);

/** Extensionless files whose conventional basename marks them as text. */
const TEXT_BASENAMES = new Set([
  'makefile',
  'dockerfile',
  'license',
  'license.md',
  'readme',
  'readme.md',
  'changelog',
  'changelog.md',
  'gitignore',
  'gitattributes',
  'editorconfig',
  'dockerignore',
  'npmrc',
  'procfile',
  'gemfile',
  'rakefile',
]);

function extensionOf(name: string): string {
  const index = name.lastIndexOf('.');
  if (index <= 0) return '';
  return name.slice(index).toLowerCase();
}

export function classifyFile(name: string): FileKind {
  const ext = extensionOf(name);
  if (MARKDOWN_EXTENSIONS.has(ext)) return 'markdown';
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (ext === '.pdf') return 'pdf';
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  if (DOCUMENT_EXTENSIONS.has(ext)) return 'document';
  if (SPREADSHEET_EXTENSIONS.has(ext)) return 'spreadsheet';
  if (PRESENTATION_EXTENSIONS.has(ext)) return 'presentation';
  if (CSV_EXTENSIONS.has(ext)) return 'csv';
  if (TEXT_EXTENSIONS.has(ext)) return 'text';
  if (ext === '' && TEXT_BASENAMES.has(name.toLowerCase())) return 'text';
  const lower = name.toLowerCase();
  if (lower.startsWith('.env') || TEXT_BASENAMES.has(lower.replace(/^\./, ''))) return 'text';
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
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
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
