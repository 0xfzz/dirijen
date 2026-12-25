/**
 * Streaming readers for Command Code's v3 JSONL transcripts.
 *
 * Session discovery only needs the header and a few bounded facts (title
 * candidates and latest timestamp), while history folding still reads every
 * entry. Both paths consume `AdapterCtx.fs.readLines` so large transcripts are
 * never loaded as one string through the generic filesystem port.
 */
import { extractTextBlocks, num, obj, str } from '@dirijen/harness-kit';
import type { AdapterCtx } from '@dirijen/protocol/adapter';
import { parseJson } from '@dirijen/protocol/adapter';

export interface CommandCodeSessionHeader {
  id: string;
  cwd?: string;
  timestamp?: string;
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

export interface CommandCodeTranscriptHead {
  readonly header: CommandCodeSessionHeader;
  readonly sessionName?: string;
  readonly firstPrompt?: string;
  readonly latestTimestamp?: number;
}

export function stripTrailingCr(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line;
}

/** Read only the first physical line of a transcript through the line stream. */
export async function readCommandCodeFirstLine(ctx: AdapterCtx, path: string): Promise<string | undefined> {
  try {
    for await (const raw of ctx.fs.readLines(path)) {
      const line = stripTrailingCr(raw);
      return line.trim() === '' ? undefined : line;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

/**
 * Stream a transcript once to recover the header plus the facts session
 * listing needs: the last nonblank `session_info` name, the first nonblank user
 * prompt, and the latest parseable timestamp.
 */
export async function scanCommandCodeTranscript(
  ctx: AdapterCtx,
  path: string,
): Promise<CommandCodeTranscriptHead | undefined> {
  let firstLineSeen = false;
  let header: CommandCodeSessionHeader | undefined;
  let sessionName: string | undefined;
  let firstPrompt: string | undefined;
  let latestTimestamp: number | undefined;

  try {
    for await (const raw of ctx.fs.readLines(path)) {
      const line = stripTrailingCr(raw);
      let record: Record<string, unknown> | undefined;
      if (!firstLineSeen) {
        firstLineSeen = true;
        const first = line.trim();
        if (first === '') return undefined;
        header = parseCommandCodeSessionHeader(first);
        if (!header) return undefined;
        record = obj(parseJson(first));
      }

      const maybeInfo = line.includes('"session_info"');
      const maybeUser = firstPrompt === undefined && line.includes('"message"');
      const maybeTimestamp = line.includes('"timestamp"');
      if (!maybeInfo && !maybeUser && !maybeTimestamp) continue;

      const parsed = record ?? obj(parseJson(line));
      if (!parsed) continue;
      if (maybeInfo && parsed['type'] === 'session_info') {
        const candidate = str(parsed['name']);
        if (candidate && candidate.trim() !== '') sessionName = candidate;
      }
      if (maybeUser && parsed['type'] === 'message') {
        const message = obj(parsed['message']);
        if (message?.['role'] === 'user') {
          const said = extractTextBlocks(message['content']);
          if (said && said.trim() !== '') firstPrompt = said;
        }
      }
      if (maybeTimestamp) {
        const timestamp = str(parsed['timestamp']);
        if (timestamp) {
          const parsedTimestamp = Date.parse(timestamp);
          if (
            !Number.isNaN(parsedTimestamp) &&
            (latestTimestamp === undefined || parsedTimestamp > latestTimestamp)
          ) {
            latestTimestamp = parsedTimestamp;
          }
        }
      }
    }
  } catch {
    return undefined;
  }

  if (!header) return undefined;
  return {
    header,
    ...(sessionName !== undefined ? { sessionName } : {}),
    ...(firstPrompt !== undefined ? { firstPrompt } : {}),
    ...(latestTimestamp !== undefined ? { latestTimestamp } : {}),
  };
}
