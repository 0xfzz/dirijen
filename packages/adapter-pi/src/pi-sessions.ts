/**
 * Pi's persisted sessions on disk, read from `~/.pi/agent/sessions/` (or
 * `PI_CODING_AGENT_SESSION_DIR` / `PI_CODING_AGENT_DIR/sessions`).
 */

import { join } from 'node:path';
import { extractTextBlocks, isRecord, resolveHomeDir, str, truncateSessionTitle } from '@dirijen/harness-kit';
import { createReadStream, readdir, stat } from '@dirijen/platform/fs';
import type { NativeSessionInfo } from '@dirijen/protocol/adapter';
import { readLfLines } from './rpc.ts';

/** Resolve Pi's agent config directory (`PI_CODING_AGENT_DIR` or `~/.pi/agent`). */
export function piAgentDir(env?: Record<string, string>, homeDir?: string): string {
  const source = env ?? process.env;
  const override = source['PI_CODING_AGENT_DIR']?.trim();
  if (override) return override;
  return join(resolveHomeDir(env, homeDir), '.pi', 'agent');
}

export function piSessionsRoot(env?: Record<string, string>): string {
  const source = env ?? process.env;
  const override = source['PI_CODING_AGENT_SESSION_DIR']?.trim();
  if (override) return override;
  return join(piAgentDir(env), 'sessions');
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

      let entry: unknown;
      try {
        entry = JSON.parse(raw);
      } catch {
        return;
      }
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

async function describePiSessionFile(path: string): Promise<{
  nativeId?: string;
  cwd?: string;
  title?: string;
}> {
  const scanner = createHeadScanner();
  try {
    for await (const raw of readLfLines(createReadStream(path))) {
      scanner.feed(raw);
    }
  } catch {
    return {};
  }
  return scanner.finish();
}

async function readPiSessionHeaderId(path: string): Promise<string | undefined> {
  try {
    for await (const raw of readLfLines(createReadStream(path))) {
      if (!raw.includes('"type":"session"')) continue;
      let entry: unknown;
      try {
        entry = JSON.parse(raw);
      } catch {
        continue;
      }
      if (!isRecord(entry) || entry['type'] !== 'session') continue;
      const id = str(entry['id']);
      if (id) return id;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export async function findPiSessionFile(
  nativeId: string,
  opts: { cwd?: string; env?: Record<string, string> } = {},
): Promise<string | undefined> {
  if (!/^[A-Za-z0-9._-]+$/.test(nativeId)) return undefined;
  const root = piSessionsRoot(opts.env);
  const allFolders = await readdir(root).catch(() => [] as string[]);
  const cwdFolder = opts.cwd ? encodePiSessionDir(opts.cwd) : undefined;
  const folders =
    cwdFolder === undefined
      ? allFolders
      : [cwdFolder, ...allFolders.filter((folder) => folder !== cwdFolder)];

  for (const folder of folders) {
    const dir = join(root, folder);
    const files = await readdir(dir).catch(() => [] as string[]);
    for (const file of files) {
      if (!file.endsWith('.jsonl')) continue;
      if (file === `${nativeId}.jsonl` || file.endsWith(`_${nativeId}.jsonl`)) {
        return join(dir, file);
      }
    }
  }

  // Fallback: check header `id` across all folders when `cwd` was omitted or moved.
  for (const folder of folders) {
    const dir = join(root, folder);
    const files = await readdir(dir).catch(() => [] as string[]);
    for (const file of files) {
      if (!file.endsWith('.jsonl')) continue;
      const path = join(dir, file);
      if ((await readPiSessionHeaderId(path)) === nativeId) return path;
    }
  }
  return undefined;
}

export async function listPiSessions(opts: {
  cwd?: string;
  env?: Record<string, string>;
}): Promise<NativeSessionInfo[]> {
  const root = piSessionsRoot(opts.env);
  const dirs = opts.cwd ? [encodePiSessionDir(opts.cwd)] : await readdir(root).catch(() => [] as string[]);

  const found: NativeSessionInfo[] = [];
  for (const dir of dirs) {
    const folder = join(root, dir);
    const files = await readdir(folder).catch(() => [] as string[]);
    for (const file of files) {
      if (!file.endsWith('.jsonl')) continue;
      const path = join(folder, file);
      const info = await stat(path).catch(() => undefined);
      if (!info?.isFile()) continue;

      const described = await describePiSessionFile(path);
      const fallbackId = file.slice(0, -'.jsonl'.length).split('_').pop() ?? '';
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
