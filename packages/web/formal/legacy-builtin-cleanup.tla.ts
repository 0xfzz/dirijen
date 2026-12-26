/**
 * DIRECT — exercises `packages/web/src/server/legacy-builtin-cleanup.ts`
 * pure decision seams (`legacySkillAllowlist`,
 * `LEGACY_BUILTIN_SKILL_HISTORICAL_SHA256`, `isAllowedLegacySkillDigest`,
 * `decideLegacySkillCleanup`, `isLegacyRecallMcpEntry`,
 * `decideLegacyMcpCleanup`) over bounded synthetic cleanup facts.
 *
 * State: `lastCase` selects one allowlist/cleanup/scenario; `caseHolds` records
 * the evaluated result.
 * Bounds: bounded fixed hashes/digests, legacy/unrelated skill names, fixed
 * symlink/escape/workspace/scope booleans, and representative legacy vs custom
 * MCP entry/status fixtures.
 * Properties: historical hashes stay allowlisted and current injected hashes
 * extend the allowlist; only present regular legacy-owned skill files whose
 * digest matches the allowlist and that stay inside global roots are removed;
 * modified/unknown, unrelated, workspace, escaped, and symlinked copies are
 * preserved; absent candidates are idempotent retries; legacy `dirijen-recall`
 * MCP shape is recognized only for `dirijen recall mcp` stdio entries; MCP
 * removal requires verified user config, safe scope/target, and a removal
 * helper, otherwise it reports for manual cleanup; unrelated entries remain
 * absent.
 * Exclusions: real filesystem stat/read/unlink I/O, O_NOFOLLOW open behavior,
 * SHA-256 hashing of file bytes (pure decisions receive digests), JSON config
 * writes, adapter inspection network/process I/O, startup logging.
 */
import {
  decideLegacyMcpCleanup,
  decideLegacySkillCleanup,
  isAllowedLegacySkillDigest,
  isLegacyRecallMcpEntry,
  LEGACY_BUILTIN_SKILL_HISTORICAL_SHA256,
  type LegacySkillCandidateFacts,
  legacySkillAllowlist,
} from '../src/server/legacy-builtin-cleanup.ts';

type CaseId =
  | 'allowlist_historical_hashes'
  | 'allowlist_current_hash'
  | 'removes_historical_agent'
  | 'removes_historical_recall'
  | 'removes_current_hash'
  | 'preserves_modified_digest'
  | 'preserves_unrelated_name'
  | 'rejects_root_symlink'
  | 'rejects_dir_symlink'
  | 'rejects_file_symlink'
  | 'rejects_path_escape'
  | 'rejects_outside_global_root'
  | 'rejects_workspace_path'
  | 'absent_is_idempotent_retry'
  | 'mcp_shape_recognized'
  | 'mcp_shape_rejects_unrelated'
  | 'mcp_removes_verified_global'
  | 'mcp_reports_without_helper'
  | 'mcp_reports_modified'
  | 'mcp_reports_workspace_scope'
  | 'mcp_absent_unrelated';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const AGENT_HASH = LEGACY_BUILTIN_SKILL_HISTORICAL_SHA256['dirijen-agent'][0] ?? '';
const RECALL_HASH = LEGACY_BUILTIN_SKILL_HISTORICAL_SHA256['dirijen-recall'][0] ?? '';
const CURRENT_HASH = 'a'.repeat(64);
const UNKNOWN_HASH = 'f'.repeat(64);

const facts = (overrides: Partial<LegacySkillCandidateFacts>): LegacySkillCandidateFacts => ({
  name: 'dirijen-agent',
  present: true,
  rootInsideGlobal: true,
  inWorkspace: false,
  rootSymlink: false,
  dirSymlink: false,
  fileSymlink: false,
  escapesRoot: false,
  fileRegular: true,
  digest: AGENT_HASH,
  allowlist: legacySkillAllowlist(),
  ...overrides,
});

const evaluate = (id: CaseId): boolean => {
  if (id === 'allowlist_historical_hashes') {
    const allowlist = legacySkillAllowlist();
    return (
      AGENT_HASH.length === 64 &&
      RECALL_HASH.length === 64 &&
      allowlist['dirijen-agent'].includes(AGENT_HASH) &&
      allowlist['dirijen-recall'].includes(RECALL_HASH) &&
      isAllowedLegacySkillDigest('dirijen-agent', AGENT_HASH, allowlist) &&
      isAllowedLegacySkillDigest('dirijen-recall', RECALL_HASH, allowlist) &&
      !isAllowedLegacySkillDigest('dirijen-agent', UNKNOWN_HASH, allowlist)
    );
  }
  if (id === 'allowlist_current_hash') {
    const allowlist = legacySkillAllowlist({
      currentSkillHashes: { 'dirijen-agent': [CURRENT_HASH.toUpperCase()] },
    });
    return (
      isAllowedLegacySkillDigest('dirijen-agent', CURRENT_HASH, allowlist) &&
      !isAllowedLegacySkillDigest('dirijen-recall', CURRENT_HASH, allowlist) &&
      isAllowedLegacySkillDigest('dirijen-agent', AGENT_HASH, allowlist)
    );
  }
  if (id === 'removes_historical_agent') {
    return decideLegacySkillCleanup(facts({ name: 'dirijen-agent', digest: AGENT_HASH })) === 'remove';
  }
  if (id === 'removes_historical_recall') {
    return decideLegacySkillCleanup(facts({ name: 'dirijen-recall', digest: RECALL_HASH })) === 'remove';
  }
  if (id === 'removes_current_hash') {
    const allowlist = legacySkillAllowlist({
      currentSkillHashes: { 'dirijen-agent': [CURRENT_HASH] },
    });
    return (
      decideLegacySkillCleanup(facts({ name: 'dirijen-agent', digest: CURRENT_HASH, allowlist })) === 'remove'
    );
  }
  if (id === 'preserves_modified_digest') {
    return (
      decideLegacySkillCleanup(facts({ name: 'dirijen-agent', digest: UNKNOWN_HASH })) === 'skip-modified' &&
      decideLegacySkillCleanup(facts({ name: 'dirijen-recall', digest: AGENT_HASH })) === 'skip-modified'
    );
  }
  if (id === 'preserves_unrelated_name') {
    return decideLegacySkillCleanup(facts({ name: 'user-skill', digest: AGENT_HASH })) === 'skip-unrelated';
  }
  if (id === 'rejects_root_symlink') {
    return decideLegacySkillCleanup(facts({ rootSymlink: true })) === 'skip-symlink';
  }
  if (id === 'rejects_dir_symlink') {
    return decideLegacySkillCleanup(facts({ dirSymlink: true })) === 'skip-symlink';
  }
  if (id === 'rejects_file_symlink') {
    return decideLegacySkillCleanup(facts({ fileSymlink: true })) === 'skip-symlink';
  }
  if (id === 'rejects_path_escape') {
    return decideLegacySkillCleanup(facts({ escapesRoot: true })) === 'skip-escape';
  }
  if (id === 'rejects_outside_global_root') {
    return decideLegacySkillCleanup(facts({ rootInsideGlobal: false })) === 'skip-escape';
  }
  if (id === 'rejects_workspace_path') {
    return decideLegacySkillCleanup(facts({ inWorkspace: true })) === 'skip-workspace';
  }
  if (id === 'absent_is_idempotent_retry') {
    const first = decideLegacySkillCleanup(facts({}));
    const retry = decideLegacySkillCleanup(facts({ present: false }));
    const retryAgain = decideLegacySkillCleanup(facts({ present: false }));
    return first === 'remove' && retry === 'absent' && retryAgain === 'absent';
  }
  if (id === 'mcp_shape_recognized') {
    return (
      isLegacyRecallMcpEntry({ command: 'dirijen', args: ['recall', 'mcp'] }) &&
      isLegacyRecallMcpEntry({ command: '/usr/local/bin/dirijen', args: ['recall', 'mcp'] }) &&
      isLegacyRecallMcpEntry({ type: 'local', command: ['dirijen', 'recall', 'mcp'] }) &&
      isLegacyRecallMcpEntry({
        command: 'bun',
        args: ['/opt/dirijen/cli.ts', 'recall', 'mcp'],
      }) === true
    );
  }
  if (id === 'mcp_shape_rejects_unrelated') {
    return (
      !isLegacyRecallMcpEntry({ command: 'node', args: ['server.js'] }) &&
      !isLegacyRecallMcpEntry({ command: 'dirijen', args: ['mcp'] }) &&
      !isLegacyRecallMcpEntry({ type: 'remote', url: 'https://example.com/mcp' }) &&
      !isLegacyRecallMcpEntry({ command: 'other', args: ['recall', 'mcp'] }) &&
      !isLegacyRecallMcpEntry(null)
    );
  }
  if (id === 'mcp_removes_verified_global') {
    return (
      decideLegacyMcpCleanup({
        serverName: 'dirijen-recall',
        installed: true,
        supported: true,
        upToDate: true,
        source: 'config',
        scope: 'user',
        target: 'dirijen recall',
        canRemove: true,
      }) === 'remove'
    );
  }
  if (id === 'mcp_reports_without_helper') {
    return (
      decideLegacyMcpCleanup({
        serverName: 'dirijen-recall',
        installed: true,
        supported: true,
        upToDate: true,
        source: 'config',
        scope: 'user',
        target: 'dirijen recall',
        canRemove: false,
      }) === 'report'
    );
  }
  if (id === 'mcp_reports_modified') {
    return (
      decideLegacyMcpCleanup({
        serverName: 'dirijen-recall',
        installed: true,
        supported: true,
        upToDate: false,
        source: 'config',
        scope: 'user',
        target: 'dirijen recall',
        canRemove: true,
      }) === 'report' &&
      decideLegacyMcpCleanup({
        serverName: 'dirijen-recall',
        installed: true,
        supported: true,
        upToDate: true,
        source: 'config',
        scope: 'user',
        target: 'node server.js',
        canRemove: true,
      }) === 'report'
    );
  }
  if (id === 'mcp_reports_workspace_scope') {
    return (
      decideLegacyMcpCleanup({
        serverName: 'dirijen-recall',
        installed: true,
        supported: true,
        upToDate: true,
        source: 'config',
        scope: 'project',
        target: 'dirijen recall',
        canRemove: true,
      }) === 'report' &&
      decideLegacyMcpCleanup({
        serverName: 'dirijen-recall',
        installed: true,
        supported: true,
        upToDate: true,
        source: 'runtime',
        scope: 'user',
        target: 'dirijen recall',
        canRemove: true,
      }) === 'report'
    );
  }
  return (
    decideLegacyMcpCleanup({
      serverName: 'other-server',
      installed: true,
      supported: true,
      upToDate: true,
      canRemove: true,
    }) === 'absent' &&
    decideLegacyMcpCleanup({
      serverName: 'dirijen-recall',
      installed: false,
      supported: false,
      canRemove: true,
    }) === 'absent'
  );
};

export const checkLegacyCleanupCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const legacyCleanupCasesHold = () => lastCase === 'none' || caseHolds;
