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
import { obj, resolveHomeDir, str, truncateSessionTitle } from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import { type AdapterCtx, type NativeSessionInfo, parseJson } from '@dirijen/protocol/adapter';
import {
  parseCommandCodeSessionHeader,
  readCommandCodeFirstLine,
  scanCommandCodeTranscript,
} from './commandcode-transcript.ts';
import { COMMAND_CODE_DESCRIPTOR } from './descriptor.ts';

export { parseCommandCodeSessionHeader } from './commandcode-transcript.ts';

export interface CommandCodeSessionMeta {
  title?: string;
  entrypoint?: string;
  parentSessionId?: string;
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

export function commandCodeProjectsRoot(env?: Record<string, string>, homeDir?: string): string {
  return join(
    resolveHomeDir(env, homeDir),
    COMMAND_CODE_DESCRIPTOR.paths.homeDir,
    COMMAND_CODE_DESCRIPTOR.paths.projectsDir,
  );
}

const TRANSCRIPT_SUFFIX = COMMAND_CODE_DESCRIPTOR.paths.transcriptSuffix;

function isTranscriptFileName(name: string): boolean {
  return (
    name.endsWith(TRANSCRIPT_SUFFIX) &&
    !name.includes('.checkpoints.') &&
    !name.includes('.prompts.') &&
    !name.includes('.scheduled-tasks.') &&
    !name.endsWith('.v2.bak')
  );
}

async function projectDirs(ctx: AdapterCtx, env?: Record<string, string>): Promise<string[]> {
  const root = commandCodeProjectsRoot(env, ctx.homeDir());
  const entries = await ctx.fs.readdir(root, { withFileTypes: true }).catch((error: unknown) => {
    if ((error as { code?: string }).code === 'ENOENT') return [];
    throw error;
  });
  return entries.filter((entry) => entry.isDirectory()).map((entry) => join(root, entry.name));
}

async function readMeta(
  ctx: AdapterCtx,
  dir: string,
  id: string,
): Promise<CommandCodeSessionMeta | undefined> {
  try {
    return parseCommandCodeSessionMeta(
      await ctx.fs.readFile(join(dir, `${id}${COMMAND_CODE_DESCRIPTOR.paths.metaSuffix}`), 'utf8'),
    );
  } catch {
    return undefined;
  }
}

async function describeSessionFile(
  ctx: AdapterCtx,
  path: string,
  dir: string,
): Promise<NativeSessionInfo | undefined> {
  const scanned = await scanCommandCodeTranscript(ctx, path);
  if (!scanned) return undefined;
  const { header } = scanned;
  const nativeId = header.id;
  if (!nativeId || !/^[A-Za-z0-9._-]+$/.test(nativeId)) return undefined;

  const meta = await readMeta(ctx, dir, nativeId);
  if (meta?.entrypoint === 'print') return undefined;

  const info = await ctx.fs.stat(path).catch(() => undefined);
  const titleSource = meta?.title ?? scanned.sessionName ?? scanned.firstPrompt;
  const title = truncateSessionTitle(titleSource);
  const updatedAt = scanned.latestTimestamp ?? info?.mtimeMs;
  const cwd = header.cwd;

  return {
    nativeId,
    ...(title ? { title } : {}),
    ...(cwd ? { cwd } : {}),
    ...(updatedAt === undefined ? {} : { updatedAt }),
  };
}

export async function listCommandCodeSessions(
  opts: { cwd?: string; env?: Record<string, string>; ctx?: AdapterCtx } = {},
): Promise<NativeSessionInfo[]> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const wantedCwd = normalizeCwd(opts.cwd);
  const dirs = await projectDirs(ctx, opts.env);
  const found: NativeSessionInfo[] = [];
  for (const dir of dirs) {
    const files = await ctx.fs.readdir(dir).catch(() => [] as string[]);
    for (const file of files) {
      if (!isTranscriptFileName(file)) continue;
      const path = join(dir, file);
      const info = await describeSessionFile(ctx, path, dir);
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
  opts: { cwd?: string; env?: Record<string, string>; ctx?: AdapterCtx } = {},
): Promise<string | undefined> {
  if (!/^[A-Za-z0-9._-]+$/.test(nativeId)) return undefined;
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const wantedCwd = normalizeCwd(opts.cwd);
  const dirs = await projectDirs(ctx, opts.env);
  let fallback: string | undefined;
  for (const dir of dirs) {
    const path = join(dir, `${nativeId}${TRANSCRIPT_SUFFIX}`);
    const info = await ctx.fs.stat(path).catch(() => undefined);
    if (!info?.isFile()) continue;
    if (!wantedCwd) return path;
    fallback ??= path;
    const first = await readCommandCodeFirstLine(ctx, path);
    const header = first ? parseCommandCodeSessionHeader(first) : undefined;
    if (normalizeCwd(header?.cwd) === wantedCwd) return path;
  }
  return fallback;
}
