/**
 * Safe, idempotent cleanup of legacy globally-installed Dirijen built-ins.
 *
 * Earlier CLI-era releases copied `dirijen-agent` / `dirijen-recall` skills into
 * global harness skill roots (`~/.agents/skills` and adapter-specific user
 * homes) and installed a `dirijen-recall` MCP entry into user harness config.
 * Dirijen now injects skills and its MCP surface per session, so startup removes
 * only exact Dirijen-owned copies whose `SKILL.md` SHA-256 matches a verified
 * historical or current allowlist.
 *
 * Safety rules:
 *   - Only canonical global user roots (`<home>/.agents/skills`) and hidden
 *     subpaths of the user home reported by adapter `inspectIntegrations` are
 *     scanned; workspaces/project directories are never touched.
 *   - Symlinked roots/directories/files and realpath escapes are rejected before
 *     reading; `SKILL.md` is opened with `O_NOFOLLOW` through `readBoundedFile`.
 *   - User-modified or unknown content is preserved and reported.
 *   - Removals are idempotent and logged; MCP entries are only auto-removed from
 *     an explicit trusted global config file or via an adapter-provided removal
 *     helper, otherwise they are reported for manual cleanup.
 */

import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import { processMcpConfigFiles, processMcpDetections } from './cleanup/legacy-builtin-cleanup-mcp.ts';
import {
  isCleanAbsolutePath,
  type LegacyBuiltinCleanupLogEntry,
  type LegacyBuiltinCleanupOptions,
  type LegacyBuiltinCleanupResult,
  type LegacyMcpRemoval,
  type LegacyMcpReport,
  type LegacySkillAllowlist,
  type LegacySkillRemoval,
  type LegacySkillSkip,
  stripTrailingSeparators,
} from './cleanup/legacy-builtin-cleanup-policy.ts';
import {
  type AdapterMcpDetection,
  type CleanupContext,
  collectSkillCandidatesAndMcp,
  processSkillCandidate,
  type SkillCandidate,
  type SkillCollectionContext,
} from './cleanup/legacy-builtin-cleanup-skills.ts';
import { buildLegacySkillAllowlist, resolveCleanupHome } from './cleanup/legacy-builtin-cleanup-support.ts';

export {
  decideLegacyMcpCleanup,
  decideLegacySkillCleanup,
  isAllowedLegacySkillDigest,
  isLegacyBuiltinSkillName,
  isLegacyRecallMcpEntry,
  LEGACY_BUILTIN_SKILL_HISTORICAL_SHA256,
  LEGACY_BUILTIN_SKILL_NAMES,
  LEGACY_RECALL_MCP_SERVER_NAME,
  type LegacyBuiltinCleanupAdapters,
  type LegacyBuiltinCleanupOptions,
  type LegacyBuiltinCleanupResult,
  type LegacySkillCandidateFacts,
  legacySkillAllowlist,
} from './cleanup/legacy-builtin-cleanup-policy.ts';

interface CleanupLocation {
  readonly fs: FileSystem;
  readonly home: string;
  readonly homeReal: string;
  readonly cwdReal: string | undefined;
}

type LocationResult = CleanupLocation | { readonly error: string };

async function resolveCleanupLocation(
  options: LegacyBuiltinCleanupOptions,
  fs: FileSystem,
): Promise<LocationResult> {
  const home = resolveCleanupHome(options);
  if (home === '') return { error: 'home directory is unavailable' };
  const homeClean = stripTrailingSeparators(home);
  if (!isCleanAbsolutePath(homeClean)) return { error: 'home directory path is invalid' };
  const homeReal = await fs.realpath(homeClean).catch(() => homeClean);
  const cwd = options.cwd?.trim();
  const cwdReal =
    cwd !== undefined && cwd !== ''
      ? await fs.realpath(cwd).catch(() => stripTrailingSeparators(cwd))
      : undefined;
  return { fs, home: homeClean, homeReal, cwdReal };
}

interface CleanupCollections {
  readonly removedSkills: LegacySkillRemoval[];
  readonly skippedSkills: LegacySkillSkip[];
  readonly removedMcp: LegacyMcpRemoval[];
  readonly reportedMcp: LegacyMcpReport[];
  readonly errors: string[];
}

async function executeCleanup(
  options: LegacyBuiltinCleanupOptions,
  location: CleanupLocation,
  allowlist: LegacySkillAllowlist,
  onLog: (entry: LegacyBuiltinCleanupLogEntry) => void,
  collections: CleanupCollections,
): Promise<void> {
  const { fs, home, homeReal, cwdReal } = location;
  await processMcpConfigFiles({
    options,
    fs,
    homeReal,
    cwdReal,
    onLog,
    ...collections,
  });
  const candidates = new Map<string, SkillCandidate>();
  const mcpDetections: AdapterMcpDetection[] = [];
  const collectionContext: SkillCollectionContext = {
    options,
    home,
    cwdReal,
    candidates,
    skippedSkills: collections.skippedSkills,
    mcpDetections,
    errors: collections.errors,
    addCandidate(candidate) {
      const key = `${stripTrailingSeparators(candidate.root)}\0${candidate.skill}`;
      if (!candidates.has(key)) candidates.set(key, candidate);
    },
  };
  await collectSkillCandidatesAndMcp(collectionContext);
  const skillContext: CleanupContext = {
    fs,
    homeReal,
    cwdReal,
    allowlist,
    onLog,
    removedSkills: collections.removedSkills,
    skippedSkills: collections.skippedSkills,
    errors: collections.errors,
  };
  for (const candidate of candidates.values()) {
    await processSkillCandidate(skillContext, candidate);
  }
  await processMcpDetections(
    {
      options,
      fs,
      homeReal,
      cwdReal,
      onLog,
      removedMcp: collections.removedMcp,
      reportedMcp: collections.reportedMcp,
      errors: collections.errors,
    },
    mcpDetections,
  );
}

function logCleanupOutcome(
  onLog: (entry: LegacyBuiltinCleanupLogEntry) => void,
  result: LegacyBuiltinCleanupResult,
): void {
  for (const skipped of result.skippedSkills) {
    onLog({
      level: 'info',
      message: `preserved legacy ${skipped.skill} skill candidate (${skipped.reason})`,
      data: {
        skill: skipped.skill,
        source: skipped.source,
        root: skipped.root,
        decision: skipped.decision,
        ...(skipped.file !== undefined ? { file: skipped.file } : {}),
        ...(skipped.digest !== undefined ? { digest: skipped.digest } : {}),
        ...(skipped.adapterId !== undefined ? { adapterId: skipped.adapterId } : {}),
      },
    });
  }
  for (const report of result.reportedMcp) {
    onLog({
      level: 'warn',
      message: `legacy ${report.serverName} MCP entry requires manual cleanup`,
      data: {
        adapterId: report.adapterId,
        reason: report.reason,
        ...(report.path !== undefined ? { path: report.path } : {}),
        ...(report.location !== undefined ? { location: report.location } : {}),
        ...(report.scope !== undefined ? { scope: report.scope } : {}),
        ...(report.target !== undefined ? { target: report.target } : {}),
      },
    });
  }
  const hasActivity =
    result.changed ||
    result.skippedSkills.length > 0 ||
    result.reportedMcp.length > 0 ||
    result.errors.length > 0;
  if (!hasActivity) return;
  onLog({
    level: result.errors.length > 0 || result.reportedMcp.length > 0 ? 'warn' : 'info',
    message: 'legacy builtin cleanup completed',
    data: {
      removedSkills: result.removedSkills.length,
      skippedSkills: result.skippedSkills.length,
      removedMcp: result.removedMcp.length,
      reportedMcp: result.reportedMcp.length,
      errors: result.errors.length,
    },
  });
}

/**
 * Run the idempotent legacy cleanup once. Safe to call again on retry or next
 * host start: absent files produce no removals and modified/unrelated entries
 * are left untouched.
 */
export async function runLegacyBuiltinCleanup(
  options: LegacyBuiltinCleanupOptions = {},
): Promise<LegacyBuiltinCleanupResult> {
  const fs = options.fs ?? nodeFileSystem;
  const onLog = options.onLog ?? (() => undefined);
  const collections: CleanupCollections = {
    removedSkills: [],
    skippedSkills: [],
    removedMcp: [],
    reportedMcp: [],
    errors: [],
  };
  const location = await resolveCleanupLocation(options, fs);
  if ('error' in location) {
    collections.errors.push(location.error);
    return { ...collections, changed: false };
  }
  const allowlist = await buildLegacySkillAllowlist(options, fs);
  await executeCleanup(options, location, allowlist, onLog, collections);
  const result: LegacyBuiltinCleanupResult = {
    ...collections,
    changed: collections.removedSkills.length > 0 || collections.removedMcp.length > 0,
  };
  logCleanupOutcome(onLog, result);
  return result;
}
