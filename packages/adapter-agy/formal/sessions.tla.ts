/**
 * DIRECT — exercises the pure agy session/workspace normalization seam
 * `packages/adapter-agy/src/agy-sessions-pure.ts`, which
 * `packages/adapter-agy/src/agy-sessions.ts` re-exports and delegates to
 * (`conversationsFromTable`, `workspacePath`, `firstWorkspace`,
 * `workspacesFromMetadata`, `scopeByDirectory`).
 *
 * State: `scenario` selects one representative input per rule branch.
 * Bounds: literal scenario enum; one input per state.
 * No constraints or symmetry reductions.
 * Exclusions: filesystem/SQLite store reads, CLI spawning, and local-timezone
 * wall-clock precision (inputs carry an explicit UTC offset because TLA-ts cannot
 * read the host timezone; numeric ordering is still asserted).
 *
 * @covers packages/adapter-agy/src/agy-sessions.ts packages/adapter-agy/src/agy-sessions-pure.ts
 */
import {
  conversationsFromTable,
  firstWorkspace,
  scopeByDirectory,
  workspacePath,
  workspacesFromMetadata,
} from '../src/agy-sessions-pure.ts';

type Scenario =
  | 'table_empty'
  | 'table_header'
  | 'table_valid'
  | 'table_wide_title'
  | 'table_invalid_id'
  | 'table_out_of_order'
  | 'table_truncated'
  | 'workspace_blank'
  | 'workspace_absolute'
  | 'workspace_file_uri'
  | 'workspace_encoded_uri'
  | 'workspace_relative'
  | 'workspace_remote'
  | 'workspace_bad_percent'
  | 'first_list'
  | 'first_json'
  | 'first_blank'
  | 'first_non_array'
  | 'first_empty_list'
  | 'metadata_non_object'
  | 'metadata_no_summary'
  | 'metadata_invalid_workspace'
  | 'metadata_valid'
  | 'scope_unscoped'
  | 'scope_match'
  | 'scope_mismatch'
  | 'scope_unknown_cwd';

let scenario: Scenario = 'table_valid';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

const ID1 = '53aec552-8ed0-49ef-a390-8e7fc933e8aa';
const ID2 = 'f3ec594c-2c96-4113-bd2e-0d2e65c0dc4a';
const ID3 = 'd384f4f2-85ee-4ebf-b5e7-72416061536b';

export const conversationRulesHold = () => {
  if (!scenario.startsWith('table_')) return true;
  if (scenario === 'table_empty') return conversationsFromTable('').length === 0;
  if (scenario === 'table_header') {
    return (
      conversationsFromTable(
        'Saved conversations: 0 (total 0 B)\n\nID    SIZE    MODIFIED    STATUS    TITLE',
      ).length === 0
    );
  }
  if (scenario === 'table_invalid_id') {
    return conversationsFromTable('not-a-uuid  1.2 MB  2026-11-01 09:05Z  idle    Bad Row').length === 0;
  }
  if (scenario === 'table_truncated') return conversationsFromTable(ID1).length === 0;
  if (scenario === 'table_wide_title') {
    const rows = conversationsFromTable(
      '7c9e6679-7425-40de-944b-e07fc1f90ae7  1.2 MB  2026-11-01 09:05Z  idle    fix  the   build',
    );
    return (
      rows.length === 1 &&
      rows[0]?.nativeId === '7c9e6679-7425-40de-944b-e07fc1f90ae7' &&
      rows[0]?.title === 'fix  the  build' &&
      typeof rows[0]?.updatedAt === 'number'
    );
  }
  if (scenario === 'table_out_of_order') {
    const rows = conversationsFromTable(
      [
        `${ID1}  42.3 MB  2026-11-28 00:23Z  idle    Older`,
        `${ID2}  34.2 MB  2026-11-28 14:54Z  idle    Newer`,
        `${ID3}  17.8 MB  2026-09-28 22:39Z  idle    Oldest`,
      ].join('\n'),
    );
    return (
      rows.length === 3 &&
      rows[0]?.nativeId === ID2 &&
      rows[0]?.title === 'Newer' &&
      rows[1]?.nativeId === ID1 &&
      rows[2]?.nativeId === ID3 &&
      (rows[0]?.updatedAt ?? 0) >= (rows[1]?.updatedAt ?? 0) &&
      (rows[1]?.updatedAt ?? 0) >= (rows[2]?.updatedAt ?? 0)
    );
  }
  const rows = conversationsFromTable(
    `${ID1}  42.3 MB  2026-11-28 00:23Z  idle    Web Design System Coverage Plan`,
  );
  return (
    rows.length === 1 &&
    rows[0]?.nativeId === ID1 &&
    rows[0]?.title === 'Web Design System Coverage Plan' &&
    typeof rows[0]?.updatedAt === 'number'
  );
};

export const workspaceRulesHold = () => {
  if (!scenario.startsWith('workspace_')) return true;
  if (scenario === 'workspace_absolute') return workspacePath('/workspace/app') === '/workspace/app';
  if (scenario === 'workspace_file_uri') return workspacePath('file:///workspace/app') === '/workspace/app';
  if (scenario === 'workspace_encoded_uri') {
    return workspacePath('file:///workspace/Sample%20API') === '/workspace/Sample API';
  }
  if (scenario === 'workspace_bad_percent')
    return workspacePath('file:///workspace/bad%') === '/workspace/bad%';
  if (scenario === 'workspace_blank') return workspacePath('   ') === undefined;
  if (scenario === 'workspace_relative') return workspacePath('workspace/app') === undefined;
  return workspacePath('vscode-remote://ssh-remote/workspace/app') === undefined;
};

export const firstWorkspaceRulesHold = () => {
  if (!scenario.startsWith('first_')) return true;
  if (scenario === 'first_list') {
    return (
      firstWorkspace(['remote://x', 7, 'file:///workspace/first', '/workspace/second']) === '/workspace/first'
    );
  }
  if (scenario === 'first_json') {
    return (
      firstWorkspace(JSON.stringify(['file:///workspace/first', '/workspace/second'])) === '/workspace/first'
    );
  }
  if (scenario === 'first_blank') return firstWorkspace('   ') === undefined;
  if (scenario === 'first_non_array') return firstWorkspace({ path: '/workspace/first' }) === undefined;
  return firstWorkspace([]) === undefined;
};

export const firstWorkspaceJsonMatchesList = () => {
  const list = firstWorkspace(['remote://x', 7, 'file:///workspace/first', '/workspace/second']);
  const json = firstWorkspace(
    JSON.stringify(['remote://x', 7, 'file:///workspace/first', '/workspace/second']),
  );
  return list === json;
};

export const metadataRulesHold = () => {
  if (!scenario.startsWith('metadata_')) return true;
  if (scenario === 'metadata_non_object') return workspacesFromMetadata('not-an-object').size === 0;
  if (scenario === 'metadata_no_summary') {
    return workspacesFromMetadata({ conversations: { c1: { title: 'x' } } }).size === 0;
  }
  if (scenario === 'metadata_invalid_workspace') {
    return (
      workspacesFromMetadata({
        conversations: { c1: { summary: { WorkspaceURIs: ['remote://x'] } } },
      }).size === 0
    );
  }
  const found = workspacesFromMetadata({
    conversations: {
      c1: { summary: { WorkspaceURIs: JSON.stringify(['/workspace/one', '/workspace/two']) } },
      c2: { summary: { WorkspaceURIs: ['/workspace/three'] } },
      c3: { summary: { WorkspaceURIs: ['remote://x'] } },
    },
  });
  return found.size === 2 && found.get('c1') === '/workspace/one' && found.get('c2') === '/workspace/three';
};

export const scopeRulesHold = () => {
  if (!scenario.startsWith('scope_')) return true;
  const sessions = [
    { nativeId: 'a', cwd: '/workspace', title: 'In' },
    { nativeId: 'b', cwd: '/other', title: 'Out' },
    { nativeId: 'c', title: 'Unknown' },
  ];
  const kept = scopeByDirectory(sessions, scenario === 'scope_unscoped' ? undefined : '/workspace').map(
    (session) => session.nativeId,
  );
  if (scenario === 'scope_unscoped') {
    return kept.length === 3 && kept[0] === 'a' && kept[1] === 'b' && kept[2] === 'c';
  }
  return kept.length === 2 && kept.includes('a') && kept.includes('c') && !kept.includes('b');
};

export const unknownCwdAlwaysKept = () => {
  if (!scenario.startsWith('scope_')) return true;
  const kept = scopeByDirectory([{ nativeId: 'x', cwd: '/other' }, { nativeId: 'y' }], '/workspace');
  return kept.length === 1 && kept[0]?.nativeId === 'y';
};
