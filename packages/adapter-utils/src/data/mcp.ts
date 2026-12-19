/**
 * Shared MCP server status normalization, secret-safe target sanitization,
 * and config-file readers used by harness adapters without duplicating logic.
 */

import { readFile } from 'node:fs/promises';
import type {
  AdapterCtx,
  McpServerConnectionState,
  McpServerSource,
  McpServerStatus,
} from '@dirijen/protocol/adapter';
import { isRecord, str } from './get.ts';

const MCP_STATUS_MAP: Readonly<Record<string, McpServerConnectionState>> = Object.freeze({
  connected: 'connected',
  ready: 'connected',
  online: 'connected',
  active: 'connected',
  connecting: 'connecting',
  starting: 'connecting',
  pending: 'connecting',
  initializing: 'connecting',
  failed: 'failed',
  error: 'failed',
  errored: 'failed',
  disconnected: 'failed',
  cancelled: 'failed',
  canceled: 'failed',
  needs_auth: 'needs_auth',
  'needs-auth': 'needs_auth',
  authenticationrequired: 'needs_auth',
  authentication_required: 'needs_auth',
  unauthorized: 'needs_auth',
  unauthenticated: 'needs_auth',
  disabled: 'disabled',
  off: 'disabled',
  configured: 'configured',
  notstarted: 'configured',
  not_started: 'configured',
  enabled: 'configured',
});

/** Normalize heterogeneous vendor MCP state strings via lookup table. */
export function normalizeMcpStatus(raw: unknown): McpServerConnectionState {
  if (typeof raw !== 'string') return 'configured';
  const key = raw.trim().toLowerCase().replace(/\s+/g, '_');
  // hasOwn: "constructor"/"__proto__" survive lowercasing and would otherwise
  // resolve through Object.prototype instead of the fallback.
  return (Object.hasOwn(MCP_STATUS_MAP, key) ? MCP_STATUS_MAP[key] : undefined) ?? 'configured';
}

function basenameOf(pathLike: string): string {
  const parts = pathLike.split(/[/\\]/).filter(Boolean);
  return parts[parts.length - 1] ?? pathLike;
}

const SAFE_PASSTHROUGH_FLAGS = new Set(['-y', '--yes', '-q', '--quiet', '--stdio']);

function safePackageArg(args: readonly string[]): string | undefined {
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    if (!arg || /\s/.test(arg)) continue;
    if (arg.startsWith('-')) {
      // Unknown `--flag value` may carry secrets in the following token; skip its value too.
      if (!arg.includes('=') && !SAFE_PASSTHROUGH_FLAGS.has(arg)) i += 1;
      continue;
    }
    if (arg.includes('=')) continue;
    if (arg.startsWith('/') || arg.includes('\\')) return basenameOf(arg);
    return arg;
  }
  return undefined;
}

function sanitizeUrlOrigin(rawUrl: string): string | undefined {
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.origin && parsed.origin !== 'null') return parsed.origin;
    if (parsed.protocol && parsed.host) return `${parsed.protocol}//${parsed.host}`;
    return parsed.protocol;
  } catch {
    return trimmed.replace(/\/\/[^/@]+@/, '//').split(/[?#]/)[0] || undefined;
  }
}

export interface SanitizeTargetInput {
  command?: string | readonly string[];
  args?: readonly string[];
  url?: string;
}

/**
 * Extract a credential-free display target (HTTP origin or executable basename + package).
 * Deliberately ignores `env`, `environment`, `headers`, URL userinfo, and query strings.
 */
export function sanitizeMcpTarget(input: SanitizeTargetInput): string | undefined {
  if (input.url) return sanitizeUrlOrigin(input.url);
  if (!input.command) return undefined;

  const argv = Array.isArray(input.command)
    ? [...input.command, ...(input.args ?? [])]
    : [input.command, ...(input.args ?? [])];
  const [cmdRaw, ...rest] = argv;
  if (typeof cmdRaw !== 'string' || !cmdRaw.trim()) return undefined;

  const binary = basenameOf(cmdRaw.trim());
  const pkgArg = safePackageArg(rest.filter((v): v is string => typeof v === 'string'));
  return pkgArg ? `${binary} ${pkgArg}` : binary;
}

function readStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const strings = value.filter((item): item is string => typeof item === 'string');
  return strings.length > 0 ? strings : undefined;
}

function inferTransport(entry: Record<string, unknown>, hasUrl: boolean): McpServerStatus['transport'] {
  const raw = str(entry['type']) ?? str(entry['transport']);
  if (raw === 'sse') return 'sse';
  if (raw === 'http' || raw === 'remote' || raw === 'streamable_http' || hasUrl) return 'http';
  if (raw === 'stdio' || raw === 'local' || entry['command'] !== undefined) return 'stdio';
  return undefined;
}

export interface RecordMcpOptions {
  source: McpServerSource;
  scope?: string;
  toolGroups?: ReadonlyMap<string, readonly string[]>;
}

/**
 * Convert standard `{ [serverName]: config }` records (used across CLI config files)
 * into normalized, secret-free `McpServerStatus[]`.
 */
export function mcpStatusesFromRecord(record: unknown, opts: RecordMcpOptions): McpServerStatus[] {
  if (!isRecord(record)) return [];
  const out: McpServerStatus[] = [];

  for (const [name, rawEntry] of Object.entries(record)) {
    if (!name || !isRecord(rawEntry)) continue;
    const disabled = rawEntry['disabled'] === true || rawEntry['enabled'] === false;
    const url = str(rawEntry['url']) ?? str(rawEntry['serverUrl']);
    const command = Array.isArray(rawEntry['command'])
      ? readStringArray(rawEntry['command'])
      : str(rawEntry['command']);
    const args = readStringArray(rawEntry['args']);
    const transport = inferTransport(rawEntry, Boolean(url));
    const target = sanitizeMcpTarget({
      ...(command !== undefined ? { command } : {}),
      ...(args !== undefined ? { args } : {}),
      ...(url !== undefined ? { url } : {}),
    });
    const tools = opts.toolGroups?.get(name);

    out.push({
      name,
      status: disabled ? 'disabled' : 'configured',
      source: opts.source,
      ...(transport ? { transport } : {}),
      ...(target ? { target } : {}),
      ...(opts.scope ? { scope: opts.scope } : {}),
      ...(tools ? { tools: [...tools] } : {}),
    });
  }

  return out;
}

/**
 * Strip `//` and `/* *\/` comments plus trailing commas outside JSON string literals
 * so JSONC configs parse reliably without third-party deps.
 */
export function stripJsonc(text: string): string {
  let stripped = '';
  let inString = false;
  let escaped = false;
  let i = 0;

  while (i < text.length) {
    const ch = text[i] as string;
    const next = text[i + 1];

    if (inString) {
      stripped += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = true;
      stripped += ch;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      while (i < text.length && text[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    stripped += ch;
    i += 1;
  }

  // Second pass: drop trailing commas before `}` or `]` outside strings.
  let out = '';
  inString = false;
  escaped = false;
  for (let j = 0; j < stripped.length; j += 1) {
    const ch = stripped[j] as string;
    if (inString) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ',') {
      let look = j + 1;
      while (look < stripped.length && /\s/.test(stripped[look] as string)) look += 1;
      if (stripped[look] === '}' || stripped[look] === ']') continue;
    }
    out += ch;
  }

  return out;
}

/** Read and parse a JSON (or JSONC) config object; returns `undefined` on missing/malformed files. */
export async function readJsonConfig(
  path: string,
  opts: {
    allowJsonc?: boolean;
    readText?: (filePath: string) => Promise<string>;
    fs?: Pick<AdapterCtx['fs'], 'read'>;
    ctx?: Pick<AdapterCtx, 'fs'>;
  } = {},
): Promise<Record<string, unknown> | undefined> {
  try {
    const fsReader = opts.fs ?? opts.ctx?.fs;
    const reader = opts.readText ?? (fsReader ? (p: string) => fsReader.read(p) : undefined);
    const raw = await (reader ? reader(path) : readFile(path, 'utf8'));
    let parsed: unknown;
    if (opts.allowJsonc) {
      const bunJsonc = (globalThis as { Bun?: { JSONC?: { parse?: (input: string) => unknown } } }).Bun
        ?.JSONC;
      parsed = typeof bunJsonc?.parse === 'function' ? bunJsonc.parse(raw) : JSON.parse(stripJsonc(raw));
    } else {
      parsed = JSON.parse(raw);
    }
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}
