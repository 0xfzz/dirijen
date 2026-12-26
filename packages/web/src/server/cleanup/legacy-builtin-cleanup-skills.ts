/**
 * Legacy skill discovery and safe removal for global user skill roots.
 */

import type { FileSystem } from '@dirijen/platform/fs';
import type { IntegrationStatus, IntegrationTarget } from '@dirijen/protocol';
import { isPathInside, readBoundedFile } from '../files/fs-safety.ts';
import {
  decideLegacySkillCleanup,
  errorMessage,
  isCleanAbsolutePath,
  isHiddenHomeSubpath,
  isWorkspacePath,
  joinParts,
  LEGACY_BUILTIN_SKILL_FILE,
  LEGACY_BUILTIN_SKILL_NAMES,
  type LegacyBuiltinCleanupLogEntry,
  type LegacyBuiltinCleanupOptions,
  type LegacyBuiltinSkillName,
  type LegacySkillAllowlist,
  type LegacySkillCandidateFacts,
  type LegacySkillCleanupDecision,
  type LegacySkillRemoval,
  type LegacySkillSkip,
  pathBasename,
  pathDirname,
  stripTrailingSeparators,
} from './legacy-builtin-cleanup-policy.ts';
import {
  LEGACY_RECALL_MCP_TARGET,
  LEGACY_SKILL_TARGETS,
  lstatOrNull,
  MAX_SKILL_BYTES,
  sha256HexBytes,
} from './legacy-builtin-cleanup-support.ts';

export interface SkillCandidate {
  readonly skill: LegacyBuiltinSkillName;
  readonly root: string;
  readonly source: string;
  readonly kind: 'canonical' | 'explicit' | 'adapter';
  readonly adapterId?: string;
}

export interface AdapterMcpDetection {
  readonly adapterId: string;
  readonly status: IntegrationStatus;
}

export interface CleanupContext {
  readonly fs: FileSystem;
  readonly homeReal: string;
  readonly cwdReal: string | undefined;
  readonly allowlist: LegacySkillAllowlist;
  readonly onLog: (entry: LegacyBuiltinCleanupLogEntry) => void;
  readonly removedSkills: LegacySkillRemoval[];
  readonly skippedSkills: LegacySkillSkip[];
  readonly errors: string[];
}

interface SkipDetails {
  readonly root: string;
  readonly decision: LegacySkillCleanupDecision;
  readonly reason: string;
  readonly file?: string;
  readonly digest?: string;
}

function pushSkip(context: CleanupContext, candidate: SkillCandidate, details: SkipDetails): void {
  context.skippedSkills.push({
    skill: candidate.skill,
    source: candidate.source,
    root: details.root,
    decision: details.decision,
    reason: details.reason,
    ...(details.file !== undefined ? { file: details.file } : {}),
    ...(details.digest !== undefined ? { digest: details.digest } : {}),
    ...(candidate.adapterId !== undefined ? { adapterId: candidate.adapterId } : {}),
  });
}

function candidateFacts(
  candidate: SkillCandidate,
  allowlist: LegacySkillAllowlist,
  overrides: Partial<LegacySkillCandidateFacts>,
): LegacySkillCandidateFacts {
  return {
    name: candidate.skill,
    present: true,
    rootInsideGlobal: true,
    inWorkspace: false,
    rootSymlink: false,
    dirSymlink: false,
    fileSymlink: false,
    escapesRoot: false,
    fileRegular: true,
    digest: null,
    allowlist,
    ...overrides,
  };
}

function skipWithFacts(
  context: CleanupContext,
  candidate: SkillCandidate,
  root: string,
  overrides: Partial<LegacySkillCandidateFacts>,
  details: { readonly reason: string; readonly file?: string; readonly digest?: string },
): void {
  const decision = decideLegacySkillCleanup(candidateFacts(candidate, context.allowlist, overrides));
  pushSkip(context, candidate, {
    root,
    decision,
    reason: details.reason,
    ...(details.file !== undefined ? { file: details.file } : {}),
    ...(details.digest !== undefined ? { digest: details.digest } : {}),
  });
}

async function resolveAllowedRoot(
  context: CleanupContext,
  candidate: SkillCandidate,
): Promise<string | null> {
  const { fs, homeReal, cwdReal } = context;
  const root = stripTrailingSeparators(candidate.root);
  if (!isCleanAbsolutePath(root)) {
    pushSkip(context, candidate, { root, decision: 'skip-escape', reason: 'invalid-root-path' });
    return null;
  }
  const info = await lstatOrNull(fs, root);
  if (info === null) return null;
  if (info.isSymbolicLink()) {
    skipWithFacts(context, candidate, root, { rootSymlink: true }, { reason: 'root-symlink' });
    return null;
  }
  if (!info.isDirectory()) {
    pushSkip(context, candidate, { root, decision: 'skip-unrelated', reason: 'root-not-directory' });
    return null;
  }
  const rootReal = await fs.realpath(root).catch(() => null);
  if (rootReal === null) return null;
  const allowedByKind =
    candidate.kind === 'explicit'
      ? !isWorkspacePath(rootReal, homeReal, cwdReal)
      : isPathInside(homeReal, rootReal) && isHiddenHomeSubpath(rootReal, homeReal);
  if (!allowedByKind || isWorkspacePath(rootReal, homeReal, cwdReal)) {
    skipWithFacts(
      context,
      candidate,
      rootReal,
      { escapesRoot: true },
      { reason: 'root-outside-global-home' },
    );
    return null;
  }
  return rootReal;
}

async function resolveSkillDirectory(
  context: CleanupContext,
  candidate: SkillCandidate,
  rootReal: string,
): Promise<string | null> {
  const { fs, homeReal, cwdReal } = context;
  const skillDir = joinParts(rootReal, candidate.skill);
  const info = await lstatOrNull(fs, skillDir);
  if (info === null) return null;
  if (info.isSymbolicLink()) {
    skipWithFacts(
      context,
      candidate,
      rootReal,
      { dirSymlink: true },
      { reason: 'skill-dir-symlink', file: skillDir },
    );
    return null;
  }
  if (!info.isDirectory()) {
    skipWithFacts(
      context,
      candidate,
      rootReal,
      { fileRegular: false },
      { reason: 'skill-dir-not-directory', file: skillDir },
    );
    return null;
  }
  const dirReal = await fs.realpath(skillDir).catch(() => null);
  const validDir =
    dirReal !== null &&
    dirReal !== rootReal &&
    isPathInside(rootReal, dirReal) &&
    pathBasename(dirReal) === candidate.skill;
  if (!validDir) {
    skipWithFacts(
      context,
      candidate,
      rootReal,
      { escapesRoot: true },
      { reason: 'skill-dir-escape', file: skillDir },
    );
    return null;
  }
  if (isWorkspacePath(dirReal, homeReal, cwdReal)) {
    skipWithFacts(
      context,
      candidate,
      rootReal,
      { inWorkspace: true },
      { reason: 'skill-dir-in-workspace', file: dirReal },
    );
    return null;
  }
  return dirReal;
}

function recordSkillReadFailure(
  context: CleanupContext,
  candidate: SkillCandidate,
  rootReal: string,
  failure: {
    readonly fileReal: string;
    readonly code: 'symlink' | 'permission' | 'not_found' | 'not_file';
    readonly message: string;
  },
): void {
  if (failure.code === 'symlink') {
    skipWithFacts(
      context,
      candidate,
      rootReal,
      { fileSymlink: true },
      {
        reason: 'skill-file-symlink',
        file: failure.fileReal,
      },
    );
  } else if (failure.code === 'not_file') {
    skipWithFacts(
      context,
      candidate,
      rootReal,
      { fileRegular: false },
      {
        reason: 'skill-file-not-regular',
        file: failure.fileReal,
      },
    );
  } else if (failure.code !== 'not_found') {
    context.errors.push(`cannot read ${failure.fileReal}: ${failure.message}`);
  }
}

async function readLegacySkillFile(
  context: CleanupContext,
  candidate: SkillCandidate,
  rootReal: string,
  dirReal: string,
): Promise<{ readonly fileReal: string; readonly buffer: Uint8Array } | null> {
  const { fs } = context;
  const file = joinParts(dirReal, LEGACY_BUILTIN_SKILL_FILE);
  const info = await lstatOrNull(fs, file);
  if (info === null) return null;
  if (info.isSymbolicLink()) {
    skipWithFacts(
      context,
      candidate,
      rootReal,
      { fileSymlink: true },
      { reason: 'skill-file-symlink', file },
    );
    return null;
  }
  if (!info.isFile()) {
    skipWithFacts(
      context,
      candidate,
      rootReal,
      { fileRegular: false },
      { reason: 'skill-file-not-regular', file },
    );
    return null;
  }
  const fileReal = await fs.realpath(file).catch(() => null);
  const validFile =
    fileReal !== null &&
    fileReal !== dirReal &&
    isPathInside(dirReal, fileReal) &&
    pathBasename(fileReal) === LEGACY_BUILTIN_SKILL_FILE;
  if (!validFile) {
    skipWithFacts(context, candidate, rootReal, { escapesRoot: true }, { reason: 'skill-file-escape', file });
    return null;
  }
  const read = await readBoundedFile(fileReal, MAX_SKILL_BYTES, { probeOverflow: true }, fs);
  if (!read.ok) {
    recordSkillReadFailure(context, candidate, rootReal, {
      fileReal,
      code: read.code,
      message: read.message,
    });
    return null;
  }
  if (read.size > MAX_SKILL_BYTES) {
    skipWithFacts(
      context,
      candidate,
      rootReal,
      { digest: null },
      { reason: 'skill-file-too-large', file: fileReal },
    );
    return null;
  }
  return { fileReal, buffer: read.buffer };
}

async function removeAllowlistedSkill(
  context: CleanupContext,
  candidate: SkillCandidate,
  target: {
    readonly rootReal: string;
    readonly dirReal: string;
    readonly fileReal: string;
    readonly digest: string;
  },
): Promise<void> {
  const { rootReal, dirReal, fileReal, digest } = target;
  const entries = await context.fs.readdir(dirReal, { withFileTypes: true }).catch(() => null);
  if (entries === null) {
    context.errors.push(`cannot list ${dirReal}`);
    return;
  }
  try {
    await context.fs.unlink(fileReal);
  } catch (error) {
    context.errors.push(`cannot remove ${fileReal}: ${errorMessage(error)}`);
    return;
  }
  let directoryRemoved = false;
  const onlySkillFile = entries.length === 1 && entries[0]?.name === LEGACY_BUILTIN_SKILL_FILE;
  if (onlySkillFile) {
    const remaining = await context.fs.readdir(dirReal).catch(() => null);
    if (remaining !== null && remaining.length === 0) {
      await context.fs.rm(dirReal, { recursive: true, force: false }).catch(() => undefined);
      directoryRemoved = (await lstatOrNull(context.fs, dirReal)) === null;
    }
  }
  context.removedSkills.push({
    skill: candidate.skill,
    source: candidate.source,
    root: rootReal,
    directory: dirReal,
    file: fileReal,
    digest,
    directoryRemoved,
    ...(candidate.adapterId !== undefined ? { adapterId: candidate.adapterId } : {}),
  });
  context.onLog({
    level: 'info',
    message: `removed legacy ${candidate.skill} skill copy`,
    data: {
      skill: candidate.skill,
      root: rootReal,
      file: fileReal,
      digest,
      directoryRemoved,
      source: candidate.source,
    },
  });
}

export async function processSkillCandidate(
  context: CleanupContext,
  candidate: SkillCandidate,
): Promise<void> {
  const rootReal = await resolveAllowedRoot(context, candidate);
  if (rootReal === null) return;
  const dirReal = await resolveSkillDirectory(context, candidate, rootReal);
  if (dirReal === null) return;
  const file = await readLegacySkillFile(context, candidate, rootReal, dirReal);
  if (file === null) return;
  const digest = await sha256HexBytes(file.buffer);
  const decision = decideLegacySkillCleanup(candidateFacts(candidate, context.allowlist, { digest }));
  if (decision !== 'remove') {
    pushSkip(context, candidate, {
      root: rootReal,
      decision,
      reason: 'digest-not-allowlisted',
      file: file.fileReal,
      digest,
    });
    return;
  }
  await removeAllowlistedSkill(context, candidate, {
    rootReal,
    dirReal,
    fileReal: file.fileReal,
    digest,
  });
}

export interface SkillCollectionContext {
  readonly options: LegacyBuiltinCleanupOptions;
  readonly home: string;
  readonly cwdReal: string | undefined;
  readonly candidates: Map<string, SkillCandidate>;
  readonly skippedSkills: LegacySkillSkip[];
  readonly mcpDetections: AdapterMcpDetection[];
  readonly errors: string[];
  addCandidate(candidate: SkillCandidate): void;
}

async function resolveExplicitSkillDirs(context: SkillCollectionContext): Promise<readonly string[]> {
  const option = context.options.globalSkillDirs;
  try {
    return typeof option === 'function' ? await option() : (option ?? []);
  } catch (error) {
    context.errors.push(`cannot resolve global skill dirs: ${errorMessage(error)}`);
    return [];
  }
}

function addExplicitSkillDirs(context: SkillCollectionContext, dirs: readonly string[]): void {
  for (const rawDir of dirs) {
    const dir = rawDir.trim();
    const rejected = !isCleanAbsolutePath(dir) || isWorkspacePath(dir, context.home, context.cwdReal);
    if (rejected) {
      for (const skill of LEGACY_BUILTIN_SKILL_NAMES) {
        context.skippedSkills.push({
          skill,
          source: 'explicit',
          root: dir,
          decision: 'skip-escape',
          reason: 'global-skill-dir-rejected',
        });
      }
      continue;
    }
    for (const skill of LEGACY_BUILTIN_SKILL_NAMES) {
      context.addCandidate({ skill, root: dir, source: 'explicit', kind: 'explicit' });
    }
  }
}

interface AdapterSkillStatus {
  readonly adapterId: string;
  readonly status: IntegrationStatus;
  readonly skill: LegacyBuiltinSkillName;
}

function handleAdapterSkillStatus(
  context: SkillCollectionContext,
  { adapterId, status, skill }: AdapterSkillStatus,
): void {
  const location = status.location;
  if (
    location === undefined ||
    !isCleanAbsolutePath(location) ||
    pathBasename(location) !== LEGACY_BUILTIN_SKILL_FILE
  ) {
    context.skippedSkills.push({
      skill,
      source: `adapter:${adapterId}`,
      root: location ?? '',
      decision: 'skip-escape',
      reason: 'adapter-skill-location-rejected',
      adapterId,
    });
    return;
  }
  const skillDir = pathDirname(location);
  const root = pathDirname(skillDir);
  if (pathBasename(skillDir) !== skill) {
    context.skippedSkills.push({
      skill,
      source: `adapter:${adapterId}`,
      root,
      decision: 'skip-unrelated',
      reason: 'adapter-skill-name-mismatch',
      file: location,
      adapterId,
    });
    return;
  }
  const allowed =
    isCleanAbsolutePath(root) &&
    isPathInside(context.home, root) &&
    isHiddenHomeSubpath(root, context.home) &&
    !isWorkspacePath(root, context.home, context.cwdReal);
  if (!allowed) {
    context.skippedSkills.push({
      skill,
      source: `adapter:${adapterId}`,
      root,
      decision: 'skip-escape',
      reason: 'adapter-global-root-rejected',
      file: location,
      adapterId,
    });
    return;
  }
  context.addCandidate({
    skill,
    root,
    source: `adapter:${adapterId}`,
    kind: 'adapter',
    adapterId,
  });
}

function skillFromStatusId(id: string): LegacyBuiltinSkillName | undefined {
  return LEGACY_BUILTIN_SKILL_NAMES.find((name) => id === `legacy-${name}-skill`);
}

async function inspectAdapterStatuses(
  context: SkillCollectionContext,
  adapterId: string,
  statuses: readonly IntegrationStatus[],
): Promise<void> {
  for (const status of statuses) {
    if (status.kind === 'skill' && status.installed) {
      const skill = skillFromStatusId(status.id);
      if (skill !== undefined) handleAdapterSkillStatus(context, { adapterId, status, skill });
    } else if (status.kind === 'mcp' && status.installed) {
      context.mcpDetections.push({ adapterId, status });
    }
  }
}

async function inspectAdapters(context: SkillCollectionContext): Promise<void> {
  const adapters = context.options.adapters;
  if (adapters?.inspectIntegrations === undefined) return;
  let adapterList: readonly { readonly id: string }[];
  try {
    adapterList = await adapters.list();
  } catch (error) {
    context.errors.push(`cannot list adapters for legacy cleanup: ${errorMessage(error)}`);
    return;
  }
  const targets: readonly IntegrationTarget[] = [...LEGACY_SKILL_TARGETS, LEGACY_RECALL_MCP_TARGET];
  for (const adapter of adapterList) {
    try {
      const statuses = await adapters.inspectIntegrations(adapter.id, { targets });
      await inspectAdapterStatuses(context, adapter.id, statuses);
    } catch (error) {
      context.errors.push(`adapter '${adapter.id}' integration inspection failed: ${errorMessage(error)}`);
    }
  }
}

export async function collectSkillCandidatesAndMcp(context: SkillCollectionContext): Promise<void> {
  const canonicalRoot = joinParts(context.home, '.agents', 'skills');
  for (const skill of LEGACY_BUILTIN_SKILL_NAMES) {
    context.addCandidate({ skill, root: canonicalRoot, source: 'canonical', kind: 'canonical' });
  }
  addExplicitSkillDirs(context, await resolveExplicitSkillDirs(context));
  await inspectAdapters(context);
}
