/**
 * Pure policy and public contracts for legacy global builtin cleanup.
 *
 * Kept free of OS/filesystem imports so the decision rules can be modeled
 * directly and imported without side effects.
 */

import type { FileSystem } from '@dirijen/platform/fs';
import type { IntegrationStatus, IntegrationTarget, McpServerStatus } from '@dirijen/protocol';

export const LEGACY_BUILTIN_SKILL_NAMES = ['dirijen-agent', 'dirijen-recall'] as const;
export type LegacyBuiltinSkillName = (typeof LEGACY_BUILTIN_SKILL_NAMES)[number];

export const LEGACY_BUILTIN_SKILL_FILE = 'SKILL.md';
export const LEGACY_RECALL_MCP_SERVER_NAME = 'dirijen-recall';

/** Pre-MCP shipped `SKILL.md` digests captured before skill rewrites. */
export const LEGACY_BUILTIN_SKILL_HISTORICAL_SHA256: Readonly<
  Record<LegacyBuiltinSkillName, readonly string[]>
> = {
  'dirijen-agent': [
    '4447cdf364f65c75a89c0f127df31e390d645bf34a0f9e2a09182f4c36ad65c8',
    '732a9c5a297a53b39b2ebb486c45146ab7683f710602e95e44338ea5432a40eb',
  ],
  'dirijen-recall': [
    '9e7e727cdd8ca4cf585d3c35a394cd010bd019aa579ae77876fa430d5a9aa497',
    '2e3ca9ced2971bc2467a1ec3e57fe2d2faa761e71262312efb1572fc9c9987ea',
    '565e098f71f4a352ed833884f38c33562d7b663502b986d859afeb4f74ef9de8',
    'd504199cd32071b0e0017538fc312880d5819cea07279548cd8ca4e7c86948bf',
  ],
};

export type LegacySkillAllowlist = Readonly<Record<LegacyBuiltinSkillName, readonly string[]>>;

export interface LegacySkillAllowlistInput {
  /** Extra current digests (lowercase or mixed-case hex). */
  readonly currentSkillHashes?: Partial<Record<LegacyBuiltinSkillName, readonly string[]>>;
  /** Extra current hashes shared by both legacy skill names. */
  readonly extraHashes?: readonly string[];
}

/** Merge the static historical allowlist with optional current digests. */
export function legacySkillAllowlist(input: LegacySkillAllowlistInput = {}): LegacySkillAllowlist {
  const extra = (input.extraHashes ?? []).map((digest) => digest.toLowerCase());
  return {
    'dirijen-agent': [
      ...new Set([
        ...LEGACY_BUILTIN_SKILL_HISTORICAL_SHA256['dirijen-agent'],
        ...(input.currentSkillHashes?.['dirijen-agent'] ?? []).map((d) => d.toLowerCase()),
        ...extra,
      ]),
    ],
    'dirijen-recall': [
      ...new Set([
        ...LEGACY_BUILTIN_SKILL_HISTORICAL_SHA256['dirijen-recall'],
        ...(input.currentSkillHashes?.['dirijen-recall'] ?? []).map((d) => d.toLowerCase()),
        ...extra,
      ]),
    ],
  };
}

export function isLegacyBuiltinSkillName(value: string): value is LegacyBuiltinSkillName {
  return (LEGACY_BUILTIN_SKILL_NAMES as readonly string[]).includes(value);
}

export function isAllowedLegacySkillDigest(
  skill: LegacyBuiltinSkillName,
  digest: string,
  allowlist: LegacySkillAllowlist = LEGACY_BUILTIN_SKILL_HISTORICAL_SHA256,
): boolean {
  return allowlist[skill].includes(digest.toLowerCase());
}

export type LegacySkillCleanupDecision =
  | 'absent'
  | 'remove'
  | 'skip-unrelated'
  | 'skip-workspace'
  | 'skip-escape'
  | 'skip-symlink'
  | 'skip-not-file'
  | 'skip-modified';

export interface LegacySkillCandidateFacts {
  readonly name: string;
  readonly present: boolean;
  readonly rootInsideGlobal: boolean;
  readonly inWorkspace: boolean;
  readonly rootSymlink: boolean;
  readonly dirSymlink: boolean;
  readonly fileSymlink: boolean;
  readonly escapesRoot: boolean;
  readonly fileRegular: boolean;
  readonly digest: string | null;
  readonly allowlist: LegacySkillAllowlist;
}

/** Pure policy: remove only a regular legacy-owned file matching the allowlist. */
export function decideLegacySkillCleanup(facts: LegacySkillCandidateFacts): LegacySkillCleanupDecision {
  if (!isLegacyBuiltinSkillName(facts.name)) return 'skip-unrelated';
  if (!facts.present) return 'absent';
  if (facts.inWorkspace) return 'skip-workspace';
  if (!facts.rootInsideGlobal || facts.escapesRoot) return 'skip-escape';
  if (facts.rootSymlink || facts.dirSymlink || facts.fileSymlink) return 'skip-symlink';
  if (!facts.fileRegular) return 'skip-not-file';
  if (facts.digest === null) return 'skip-modified';
  return isAllowedLegacySkillDigest(facts.name, facts.digest, facts.allowlist) ? 'remove' : 'skip-modified';
}

export interface LegacyMcpStatusFacts {
  readonly serverName: string;
  readonly installed: boolean;
  readonly supported: boolean;
  readonly upToDate?: boolean;
  readonly source?: string;
  readonly scope?: string;
  readonly target?: string;
  readonly canRemove: boolean;
}

export type LegacyMcpCleanupDecision = 'absent' | 'remove' | 'report';

function targetLooksLegacy(target: string): boolean {
  const normalized = target.trim().toLowerCase();
  return normalized === 'dirijen' || normalized.startsWith('dirijen ');
}

/** Pure policy for legacy `dirijen-recall` MCP statuses. */
export function decideLegacyMcpCleanup(facts: LegacyMcpStatusFacts): LegacyMcpCleanupDecision {
  if (!facts.supported || !facts.installed) return 'absent';
  if (facts.serverName !== LEGACY_RECALL_MCP_SERVER_NAME) return 'absent';
  if (facts.source !== undefined && facts.source !== 'config') return 'report';
  if (facts.scope === 'project' || facts.scope === 'local') return 'report';
  if (facts.upToDate === false) return 'report';
  if (facts.target !== undefined && !targetLooksLegacy(facts.target)) return 'report';
  if (facts.upToDate !== true || !facts.canRemove) return 'report';
  return 'remove';
}

/**
 * Recognize only the legacy stdio Dirijen recall MCP shape. Unrelated entries
 * named `dirijen-recall` (different command/args/transport) are preserved.
 */
export function isLegacyRecallMcpEntry(entry: unknown): boolean {
  if (!isObjectRecord(entry)) return false;
  if (typeof entry['url'] === 'string' && entry['url'].trim() !== '') return false;
  const rawCommand = entry['command'];
  let argv: string[];
  if (Array.isArray(rawCommand)) {
    argv = rawCommand.filter((item): item is string => typeof item === 'string');
  } else if (typeof rawCommand === 'string') {
    const args = Array.isArray(entry['args'])
      ? entry['args'].filter((item): item is string => typeof item === 'string')
      : [];
    argv = [rawCommand, ...args];
  } else {
    return false;
  }
  let recallIndex = -1;
  for (let index = 1; index < argv.length - 1; index += 1) {
    if (argv[index] === 'recall' && argv[index + 1] === 'mcp') {
      recallIndex = index;
      break;
    }
  }
  if (recallIndex < 1) return false;
  return argv.slice(0, recallIndex).some((token) => token.toLowerCase().includes('dirijen'));
}

export interface LegacyBuiltinCleanupLogEntry {
  readonly level: 'info' | 'warn';
  readonly message: string;
  readonly data?: Record<string, unknown>;
}

export interface LegacySkillRemoval {
  readonly skill: LegacyBuiltinSkillName;
  readonly source: string;
  readonly root: string;
  readonly directory: string;
  readonly file: string;
  readonly digest: string;
  readonly directoryRemoved: boolean;
  readonly adapterId?: string;
}

export interface LegacySkillSkip {
  readonly skill: string;
  readonly source: string;
  readonly root: string;
  readonly decision: LegacySkillCleanupDecision;
  readonly reason: string;
  readonly file?: string;
  readonly digest?: string;
  readonly adapterId?: string;
}

export interface LegacyMcpRemoval {
  readonly adapterId: string;
  readonly serverName: string;
  readonly reason: string;
  readonly path?: string;
  readonly location?: string;
}

export interface LegacyMcpReport {
  readonly adapterId: string;
  readonly serverName: string;
  readonly reason: string;
  readonly path?: string;
  readonly location?: string;
  readonly scope?: string;
  readonly target?: string;
}

export interface LegacyBuiltinCleanupResult {
  readonly removedSkills: readonly LegacySkillRemoval[];
  readonly skippedSkills: readonly LegacySkillSkip[];
  readonly removedMcp: readonly LegacyMcpRemoval[];
  readonly reportedMcp: readonly LegacyMcpReport[];
  readonly errors: readonly string[];
  readonly changed: boolean;
}

export interface LegacyMcpConfigTarget {
  readonly path: string;
  readonly key?: 'mcpServers' | 'mcp';
  readonly allowJsonc?: boolean;
  readonly adapterId?: string;
}

interface LegacyAdapterMcpRemoval {
  readonly removed: boolean;
  readonly reason?: string;
  readonly path?: string;
  readonly location?: string;
}

/** Narrow adapter-facade port used for global-only inspection/removal. */
export interface LegacyBuiltinCleanupAdapters {
  list(): Promise<readonly { readonly id: string }[]>;
  inspectIntegrations?(
    adapterId: string,
    opts: { readonly targets: readonly IntegrationTarget[]; readonly cwd?: string },
  ): Promise<readonly IntegrationStatus[]>;
  mcpServers?(adapterId: string, opts?: { readonly cwd?: string }): Promise<readonly McpServerStatus[]>;
  /** Optional adapter helper; must only remove global user config safely. */
  removeMcpServer?(
    adapterId: string,
    opts: {
      readonly serverName: string;
      readonly env?: Readonly<Record<string, string>>;
    },
  ): Promise<LegacyAdapterMcpRemoval>;
}

type GlobalSkillDirsOption = readonly string[] | (() => Promise<readonly string[]> | readonly string[]);

export interface LegacyBuiltinCleanupOptions {
  readonly fs?: FileSystem;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly homeDir?: string;
  /** Used only to reject workspace paths; never scanned. */
  readonly cwd?: string;
  readonly adapters?: LegacyBuiltinCleanupAdapters;
  readonly globalSkillDirs?: GlobalSkillDirsOption;
  /** Canonical `skills/` directory used to derive current allowlist hashes. */
  readonly canonicalSkillsDir?: string;
  readonly currentSkillContent?: Partial<Record<LegacyBuiltinSkillName, string>>;
  readonly currentSkillHashes?: Partial<Record<LegacyBuiltinSkillName, readonly string[]>>;
  readonly mcpConfigFiles?: readonly LegacyMcpConfigTarget[];
  readonly onLog?: (entry: LegacyBuiltinCleanupLogEntry) => void;
}

export function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function stripTrailingSeparators(value: string): string {
  let end = value.length;
  while (end > 1 && (value[end - 1] === '/' || value[end - 1] === '\\')) end -= 1;
  return value.slice(0, end);
}

function isAbsolutePath(value: string): boolean {
  return value.startsWith('/') || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith('\\\\');
}

function hasParentSegment(value: string): boolean {
  return value.split(/[\\/]+/).some((segment) => segment === '..');
}

export function pathBasename(value: string): string {
  const trimmed = stripTrailingSeparators(value);
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  return index < 0 ? trimmed : trimmed.slice(index + 1);
}

export function pathDirname(value: string): string {
  const trimmed = stripTrailingSeparators(value);
  const index = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (index < 0) return '';
  if (index === 0) return trimmed.slice(0, 1);
  return trimmed.slice(0, index);
}

export function joinParts(...parts: readonly string[]): string {
  let result = '';
  let separator = '/';
  for (const part of parts) {
    if (part === '') continue;
    if (result === '') {
      result = part;
      separator = part.includes('\\') && !part.includes('/') ? '\\' : '/';
      continue;
    }
    const trimmed = separator === '/' ? part.replace(/^\/+/, '') : part.replace(/^[\\/]+/, '');
    if (trimmed === '') continue;
    result =
      result.endsWith('/') || result.endsWith('\\')
        ? `${result}${trimmed}`
        : `${result}${separator}${trimmed}`;
  }
  return result === '' ? '.' : result;
}

export function isCleanAbsolutePath(value: string): boolean {
  return value !== '' && isAbsolutePath(value) && !value.includes('\0') && !hasParentSegment(value);
}

export function isHiddenHomeSubpath(path: string, home: string): boolean {
  const target = stripTrailingSeparators(path);
  const base = stripTrailingSeparators(home);
  if (target === base) return false;
  const separator = base.includes('\\') && !base.includes('/') ? '\\' : '/';
  const prefix = base.endsWith(separator) ? base : `${base}${separator}`;
  if (!target.startsWith(prefix)) return false;
  const rest = target.slice(prefix.length);
  const first = rest.split(/[\\/]+/).find((segment) => segment !== '');
  return first?.startsWith('.') === true;
}

export function isWorkspacePath(path: string, home: string, cwd: string | undefined): boolean {
  if (cwd === undefined || cwd === home) return false;
  const globalHomeCandidate = isPathInsideInternal(home, path) && isHiddenHomeSubpath(path, home);
  if (globalHomeCandidate) {
    return isPathInsideInternal(home, cwd) && (path === cwd || isPathInsideInternal(cwd, path));
  }
  return path === cwd || isPathInsideInternal(cwd, path);
}

/** Pure string containment helper matching the workspace-root checks. */
function isPathInsideInternal(root: string, candidate: string): boolean {
  const base = stripTrailingSeparators(root);
  const target = stripTrailingSeparators(candidate);
  if (target === base) return true;
  const separator = base.includes('\\') && !base.includes('/') ? '\\' : '/';
  const prefix = base.endsWith(separator) ? base : `${base}${separator}`;
  return target.startsWith(prefix);
}
