/**
 * Host-bound MCP config reader plus re-exports of the pure MCP helper rules.
 *
 * All parsing decisions (JSONC stripping, status normalization, target
 * sanitization) live in `mcp-pure.ts`; this module owns only the injected/host
 * text/file read and object validation.
 */
import { readFile } from '@dirijen/platform/fs';
import type { AdapterCtx } from '@dirijen/protocol/adapter';
import { parseConfigObjectText } from './mcp-pure.ts';

export * from './mcp-pure.ts';

type JsonTextReader = Pick<AdapterCtx['fs'], 'read'>;

/** Read and parse a JSON (or JSONC) config object; returns `undefined` on missing/malformed files. */
export async function readJsonConfig(
  path: string,
  opts: {
    allowJsonc?: boolean;
    readText?: (filePath: string) => Promise<string>;
    fs?: JsonTextReader;
    ctx?: { fs?: JsonTextReader | undefined };
  } = {},
): Promise<Record<string, unknown> | undefined> {
  try {
    const fsReader = opts.fs ?? opts.ctx?.fs;
    const reader = opts.readText ?? (fsReader ? (p: string) => fsReader.read(p) : undefined);
    const raw = await (reader ? reader(path) : readFile(path, 'utf8'));
    return parseConfigObjectText(raw, opts.allowJsonc === true);
  } catch {
    return undefined;
  }
}
