/**
 * Command Code's saved sessions under `~/.commandcode/projects/`.
 *
 * Transcripts are v3 JSONL files: a session header line followed by tree
 * entries (`message`, `session_info`, `label`, …). Sidecar `<id>.meta.json`
 * carries a title and printf entrypoint. Project folders are slugged by cwd,
 * but the slug algorithm is not part of the public contract, so listing scans
 * project folders and reads each header's real `cwd` instead of guessing it.
 */
import { join, resolve } from 'node:path';
import { extractTextBlocks, num, obj, resolveHomeDir, str, truncateSessionTitle } from '@dirijen/harness-kit';
import { readdir, readFile, stat } from '@dirijen/platform/fs';
import type { NativeSessionInfo } from '@dirijen/protocol/adapter';

export interface CommandCodeSessionHeader {
  id: string;
  cwd?: string;
  timestamp?: string;
}

export interface CommandCodeSessionMeta {
  title?: string;
  entrypoint?: string;
  parentSessionId?: string;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function parseCommandCodeSessionHeader(line: string): CommandCodeSessionHeader | undefined {
  const record = obj(parseJson(line.trim()));
  if (!record) return undefined;
  if (record['type'] !== 'session') return undefined;
  if (num(record['version']) !== 3) return undefined;
  const id = str(record['id']);
  if (!id) return undefined;
  const cwd = str(record['cwd']);
  const timestamp = str(record['timestamp']);
  return { id, ...(cwd ? { cwd } : {}), ...(timestamp ? { timestamp } : {}) };
}

export function parseCommandCodeSessionMeta(raw: unknown): CommandCodeSessionMeta | undefined {
  const record = obj(typeof raw === 'string' ? parseJson(raw) : raw);
  if (!record) return undefined;
  const title = str(record['title']);
  const entrypoint = str(record['entrypoint']);
  const parentSessionId = str(record['parentSessionId']);
  if (title === undefined && entrypoint === undefined && parentSessionId === undefined) return undefined;
  return {
    ...(title ? { title } : {}),
    ...(entrypoint ? { entrypoint } : {}),
    ...(parentSessionId ? { parentSessionId } : {}),
  };
}

function normalizeCwd(path: string | undefined): string | undefined {
  if (!path) return undefined;
  const trimmed = path.trim();
  if (trimmed === '') return undefined;
  return resolve(trimmed);
}

export function commandCodeProjectsRoot(env?: Record<string, string>): string {
  return join(resolveHomeDir(env), '.commandcode', 'projects');
}

const TRANSCRIPT_SUFFIX = '.jsonl';

function isTranscriptFileName(name: string): boolean {
  return (
    name.endsWith(TRANSCRIPT_SUFFIX) &&
    !name.includes('.checkpoints.') &&
    !name.includes('.prompts.') &&
    !name.includes('.scheduled-tasks.') &&
    !name.endsWith('.v2.bak')
  );
}

async function projectDirs(env?: Record<string, string>): Promise<string[]> {
  const root = commandCodeProjectsRoot(env);
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory()).map((entry) => join(root, entry.name));
}

async function firstLine(path: string): Promise<string | undefined> {
  try {
    const text = await readFile(path, 'utf8');
    const newline = text.indexOf('\n');
    const line = newline === -1 ? text : text.slice(0, newline);
    return line.trim() === '' ? undefined : line;
  } catch {
    return undefined;
  }
}

async function readMeta(dir: string, id: string): Promise<CommandCodeSessionMeta | undefined> {
  try {
    return parseCommandCodeSessionMeta(await readFile(join(dir, `${id}.meta.json`), 'utf8'));
  } catch {
    return undefined;
  }
}

function sessionInfoTitle(text: string): string | undefined {
  let name: string | undefined;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.includes('"session_info"')) continue;
    const record = obj(parseJson(raw));
    if (record?.['type'] !== 'session_info') continue;
    const candidate = str(record['name']);
    if (candidate && candidate.trim() !== '') name = candidate;
  }
  return name;
}

function firstUserText(text: string): string | undefined {
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.includes('"message"')) continue;
    const record = obj(parseJson(raw));
    if (record?.['type'] !== 'message') continue;
    const message = obj(record['message']);
    if (message?.['role'] !== 'user') continue;
    const said = extractTextBlocks(message['content']);
    if (said && said.trim() !== '') return said;
  }
  return undefined;
}

function latestEntryTimestamp(text: string): number | undefined {
  let latest: number | undefined;
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.includes('"timestamp"')) continue;
    const record = obj(parseJson(raw));
    const timestamp = str(record?.['timestamp']);
    if (!timestamp) continue;
    const parsed = Date.parse(timestamp);
    if (!Number.isNaN(parsed) && (latest === undefined || parsed > latest)) latest = parsed;
  }
  return latest;
}

async function describeSessionFile(path: string, dir: string): Promise<NativeSessionInfo | undefined> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    return undefined;
  }
  const newline = text.indexOf('\n');
  const first = (newline === -1 ? text : text.slice(0, newline)).trim();
  if (first === '') return undefined;
  const header = parseCommandCodeSessionHeader(first);
  if (!header) return undefined;
  const nativeId = header.id;
  if (!nativeId || !/^[A-Za-z0-9._-]+$/.test(nativeId)) return undefined;

  const meta = await readMeta(dir, nativeId);
  if (meta?.entrypoint === 'print') return undefined;

  const info = await stat(path).catch(() => undefined);
  const titleSource = meta?.title ?? sessionInfoTitle(text) ?? firstUserText(text);
  const title = truncateSessionTitle(titleSource);
  const updatedAt = latestEntryTimestamp(text) ?? info?.mtimeMs;
  const cwd = header.cwd;

  return {
    nativeId,
    ...(title ? { title } : {}),
    ...(cwd ? { cwd } : {}),
    ...(updatedAt === undefined ? {} : { updatedAt }),
  };
}

export async function listCommandCodeSessions(
  opts: { cwd?: string; env?: Record<string, string> } = {},
): Promise<NativeSessionInfo[]> {
  const wantedCwd = normalizeCwd(opts.cwd);
  const dirs = await projectDirs(opts.env);
  const found: NativeSessionInfo[] = [];
  for (const dir of dirs) {
    const files = await readdir(dir).catch(() => [] as string[]);
    for (const file of files) {
      if (!isTranscriptFileName(file)) continue;
      const path = join(dir, file);
      const info = await describeSessionFile(path, dir);
      if (!info) continue;
      const sessionCwd = normalizeCwd(info.cwd);
      if (wantedCwd && sessionCwd && wantedCwd !== sessionCwd) continue;
      if (wantedCwd && !sessionCwd) continue;
      found.push(info);
    }
  }
  return found.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}

export async function findCommandCodeSessionFile(
  nativeId: string,
  opts: { cwd?: string; env?: Record<string, string> } = {},
): Promise<string | undefined> {
  if (!/^[A-Za-z0-9._-]+$/.test(nativeId)) return undefined;
  const wantedCwd = normalizeCwd(opts.cwd);
  const dirs = await projectDirs(opts.env);
  let fallback: string | undefined;
  for (const dir of dirs) {
    const path = join(dir, `${nativeId}${TRANSCRIPT_SUFFIX}`);
    const info = await stat(path).catch(() => undefined);
    if (!info?.isFile()) continue;
    if (!wantedCwd) return path;
    fallback ??= path;
    const first = await firstLine(path);
    const header = first ? parseCommandCodeSessionHeader(first) : undefined;
    if (normalizeCwd(header?.cwd) === wantedCwd) return path;
  }
  return fallback;
}
