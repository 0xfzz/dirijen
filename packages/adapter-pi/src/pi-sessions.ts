/**
 * Pi's persisted sessions on disk, read from `~/.pi/agent/sessions/` (or
 * `PI_CODING_AGENT_SESSION_DIR` / `PI_CODING_AGENT_DIR/sessions`).
 */

import { join } from 'node:path';
import { extractTextBlocks, isRecord, resolveHomeDir, str, truncateSessionTitle } from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import { type AdapterCtx, DirijenError, type NativeSessionInfo, parseJson } from '@dirijen/protocol/adapter';
import { PI_DESCRIPTOR } from './descriptor.ts';

/** Resolve Pi's agent config directory (`PI_CODING_AGENT_DIR` or `~/.pi/agent`). */
export function piAgentDir(
  env?: Record<string, string | undefined>,
  homeDir?: string,
  ctx?: Pick<AdapterCtx, 'env'>,
): string {
  const source = env ?? ctx?.env() ?? {};
  const override = source[PI_DESCRIPTOR.env.agentDir]?.trim();
  if (override) return override;
  return join(resolveHomeDir(env, homeDir), PI_DESCRIPTOR.paths.homeDir, PI_DESCRIPTOR.paths.agentDirName);
}

export function piSessionsRoot(
  env?: Record<string, string | undefined>,
  homeDir?: string,
  ctx?: Pick<AdapterCtx, 'env'>,
): string {
  const source = env ?? ctx?.env() ?? {};
  const override = source[PI_DESCRIPTOR.env.sessionDir]?.trim();
  if (override) return override;
  return join(piAgentDir(env, homeDir, ctx), PI_DESCRIPTOR.paths.sessionsDirName);
}

export function encodePiSessionDir(cwd: string): string {
  const cleaned = cwd.replace(/^[\\/]+/, '').replace(/[\\/:]/g, '-');
  return `--${cleaned}--`;
}

function userTextOf(content: unknown): string | undefined {
  const text = extractTextBlocks(content);
  return text && text.trim() !== '' ? text : undefined;
}

function createHeadScanner() {
  let nativeId: string | undefined;
  let cwd: string | undefined;
  let sessionName: string | undefined;
  let firstPrompt: string | undefined;

  return {
    feed(raw: string): void {
      if (!raw.trim()) return;
      // Pi persists a >100 KB `role: "system"` snapshot before the first user
      // message; skip JSON.parse on lines that cannot carry header, name, or prompt.
      const maybeHeader = nativeId === undefined && raw.includes('"type":"session"');
      const maybeInfo = raw.includes('"type":"session_info"');
      const maybeUser = firstPrompt === undefined && raw.includes('"role":"user"');
      if (!maybeHeader && !maybeInfo && !maybeUser) return;

      const entry = parseJson(raw);
      if (!isRecord(entry)) return;

      if (entry['type'] === 'session') {
        nativeId ??= str(entry['id']);
        cwd ??= str(entry['cwd']);
      } else if (entry['type'] === 'session_info') {
        const name = str(entry['name']);
        if (name && name.trim() !== '') sessionName = name;
      } else if (firstPrompt === undefined && entry['type'] === 'message' && isRecord(entry['message'])) {
        if (entry['message']['role'] === 'user') {
          firstPrompt = userTextOf(entry['message']['content']);
        }
      }
    },

    finish(): { nativeId?: string; cwd?: string; title?: string } {
      const title = truncateSessionTitle(sessionName ?? firstPrompt);
      return {
        ...(nativeId ? { nativeId } : {}),
        ...(cwd ? { cwd } : {}),
        ...(title ? { title } : {}),
      };
    },
  };
}

export function describePiSessionHead(text: string): {
  nativeId?: string;
  cwd?: string;
  title?: string;
} {
  const scanner = createHeadScanner();
  for (const raw of text.split('\n')) scanner.feed(raw);
  return scanner.finish();
}

function stripTrailingCr(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

async function describePiSessionFile(
  ctx: AdapterCtx,
  path: string,
): Promise<{
  nativeId?: string;
  cwd?: string;
  title?: string;
}> {
  const scanner = createHeadScanner();
  try {
    for await (const raw of ctx.fs.readLines(path)) {
      scanner.feed(stripTrailingCr(raw));
    }
  } catch {
    return {};
  }
  return scanner.finish();
}

async function readPiSessionHeaderId(ctx: AdapterCtx, path: string): Promise<string | undefined> {
  try {
    for await (const raw of ctx.fs.readLines(path)) {
      const line = stripTrailingCr(raw);
      if (!line.includes('"type":"session"')) continue;
      const entry = parseJson(line);
      if (!isRecord(entry) || entry['type'] !== 'session') continue;
      const id = str(entry['id']);
      if (id) return id;
    }
  } catch (error) {
    if ((error as { code?: string }).code === 'ENOENT') return undefined;
    throw new DirijenError('ADAPTER_FAILED', `cannot read native transcript header: ${String(error)}`);
  }
  return undefined;
}

export async function findPiSessionFile(
  nativeId: string,
  opts: { cwd?: string; env?: Record<string, string>; ctx?: AdapterCtx } = {},
): Promise<string | undefined> {
  if (!/^[A-Za-z0-9._-]+$/.test(nativeId)) return undefined;
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const root = piSessionsRoot(opts.env, ctx.homeDir(), ctx);
  const allFolders = await ctx.fs.readdir(root).catch((error: unknown) => {
    if ((error as { code?: string }).code === 'ENOENT') return [] as string[];
    throw new DirijenError('ADAPTER_FAILED', `cannot list native transcript folders: ${String(error)}`);
  });
  const cwdFolder = opts.cwd ? encodePiSessionDir(opts.cwd) : undefined;
  const folders =
    cwdFolder === undefined
      ? allFolders
      : [cwdFolder, ...allFolders.filter((folder) => folder !== cwdFolder)];

  for (const folder of folders) {
    const dir = join(root, folder);
    const files = await ctx.fs.readdir(dir).catch(() => [] as string[]);
    for (const file of files) {
      if (!file.endsWith(PI_DESCRIPTOR.paths.transcriptSuffix)) continue;
      if (
        file === `${nativeId}${PI_DESCRIPTOR.paths.transcriptSuffix}` ||
        file.endsWith(`_${nativeId}${PI_DESCRIPTOR.paths.transcriptSuffix}`)
      ) {
        return join(dir, file);
      }
    }
  }

  // Fallback: check header `id` across all folders when `cwd` was omitted or moved.
  for (const folder of folders) {
    const dir = join(root, folder);
    const files = await ctx.fs.readdir(dir).catch(() => [] as string[]);
    for (const file of files) {
      if (!file.endsWith(PI_DESCRIPTOR.paths.transcriptSuffix)) continue;
      const path = join(dir, file);
      if ((await readPiSessionHeaderId(ctx, path)) === nativeId) return path;
    }
  }
  return undefined;
}

export async function listPiSessions(opts: {
  cwd?: string;
  env?: Record<string, string>;
  ctx?: AdapterCtx;
}): Promise<NativeSessionInfo[]> {
  const ctx = opts.ctx ?? createCtx({ quiet: true });
  const root = piSessionsRoot(opts.env, ctx.homeDir(), ctx);
  const dirs = opts.cwd
    ? [encodePiSessionDir(opts.cwd)]
    : await ctx.fs.readdir(root).catch(() => [] as string[]);

  const found: NativeSessionInfo[] = [];
  for (const dir of dirs) {
    const folder = join(root, dir);
    const files = await ctx.fs.readdir(folder).catch(() => [] as string[]);
    for (const file of files) {
      if (!file.endsWith(PI_DESCRIPTOR.paths.transcriptSuffix)) continue;
      const path = join(folder, file);
      const info = await ctx.fs.stat(path).catch(() => undefined);
      if (!info?.isFile()) continue;

      const described = await describePiSessionFile(ctx, path);
      const fallbackId = file.slice(0, -PI_DESCRIPTOR.paths.transcriptSuffix.length).split('_').pop() ?? '';
      const nativeId = described.nativeId ?? fallbackId;
      if (!nativeId) continue;

      const sessionCwd = opts.cwd ?? described.cwd;
      found.push({
        nativeId,
        updatedAt: info.mtimeMs,
        ...(described.title ? { title: described.title } : {}),
        ...(sessionCwd ? { cwd: sessionCwd } : {}),
      });
    }
  }

  return found.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}
