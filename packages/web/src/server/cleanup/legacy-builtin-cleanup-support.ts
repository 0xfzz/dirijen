/**
 * Shared filesystem/allowlist helpers for legacy builtin cleanup.
 */

import { resolveHomeDir } from '@dirijen/platform/env';
import type { FileSystem } from '@dirijen/platform/fs';
import type { IntegrationTarget } from '@dirijen/protocol';
import { readBoundedFile } from '../files/fs-safety.ts';
import {
  isCleanAbsolutePath,
  joinParts,
  LEGACY_BUILTIN_SKILL_FILE,
  LEGACY_BUILTIN_SKILL_NAMES,
  LEGACY_RECALL_MCP_SERVER_NAME,
  type LegacyBuiltinCleanupOptions,
  type LegacyBuiltinSkillName,
  type LegacySkillAllowlist,
  legacySkillAllowlist,
} from './legacy-builtin-cleanup-policy.ts';

export const MAX_SKILL_BYTES = 512 * 1024;
export const MAX_MCP_CONFIG_BYTES = 2 * 1024 * 1024;

export const LEGACY_SKILL_TARGETS: readonly IntegrationTarget[] = LEGACY_BUILTIN_SKILL_NAMES.map((name) => ({
  id: `legacy-${name}-skill`,
  kind: 'skill',
  name,
}));

export const LEGACY_RECALL_MCP_TARGET: IntegrationTarget = {
  id: 'legacy-dirijen-recall-mcp',
  kind: 'mcp',
  name: LEGACY_RECALL_MCP_SERVER_NAME,
  title: 'Recall MCP server',
  mcp: {
    name: LEGACY_RECALL_MCP_SERVER_NAME,
    transport: 'stdio',
    command: 'dirijen',
    args: ['recall', 'mcp'],
  },
};

export async function lstatOrNull(fs: FileSystem, path: string) {
  try {
    return await fs.lstat(path);
  } catch {
    return null;
  }
}

export async function sha256HexBytes(bytes: Uint8Array): Promise<string> {
  const input = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(input).set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', input);
  const view = new Uint8Array(digest);
  let out = '';
  for (const byte of view) out += byte.toString(16).padStart(2, '0');
  return out;
}

function encodeText(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

export async function buildLegacySkillAllowlist(
  options: LegacyBuiltinCleanupOptions,
  fs: FileSystem,
): Promise<LegacySkillAllowlist> {
  const currentHashes: Record<LegacyBuiltinSkillName, string[]> = {
    'dirijen-agent': [...(options.currentSkillHashes?.['dirijen-agent'] ?? [])],
    'dirijen-recall': [...(options.currentSkillHashes?.['dirijen-recall'] ?? [])],
  };
  for (const name of LEGACY_BUILTIN_SKILL_NAMES) {
    const content = options.currentSkillContent?.[name];
    if (content !== undefined) currentHashes[name].push(await sha256HexBytes(encodeText(content)));
    if (options.canonicalSkillsDir !== undefined) {
      const skillsDir = options.canonicalSkillsDir.trim();
      if (isCleanAbsolutePath(skillsDir)) {
        const path = joinParts(skillsDir, name, LEGACY_BUILTIN_SKILL_FILE);
        const read = await readBoundedFile(path, MAX_SKILL_BYTES, { probeOverflow: true }, fs);
        if (read.ok && read.size <= MAX_SKILL_BYTES) {
          currentHashes[name].push(await sha256HexBytes(read.buffer));
        }
      }
    }
  }
  return legacySkillAllowlist({ currentSkillHashes: currentHashes });
}

export function resolveCleanupHome(options: LegacyBuiltinCleanupOptions): string {
  const explicit = options.homeDir?.trim();
  if (explicit !== undefined && explicit !== '') return explicit;
  try {
    return resolveHomeDir(options.env ?? {});
  } catch {
    return '';
  }
}

export function stringEnv(
  env: Readonly<Record<string, string | undefined>> | undefined,
): Record<string, string> | undefined {
  if (env === undefined) return undefined;
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string') out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}
