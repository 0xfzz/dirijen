/**
 * Pure UI formatting and title-derivation helpers.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deriveTitleFromText, folderName, formatRelativeTime, shortPath } from '../src/client/lib/format.ts';
import { filterModels, modelDisplayName } from '../src/client/thread/controls/model-filter.ts';
import {
  cachedSessionTitle,
  forgetSessionTitle,
  rememberSessionTitle,
  sessionListTitle,
  sessionTitle,
} from '../src/client/thread/session-title.ts';
import {
  findSessionSubworkspace,
  groupSessionsByWorkspace,
} from '../src/client/thread/workspace-grouping.ts';
import type { Message, Session, Workspace } from '../src/shared/api.ts';

function makeSession(overrides: Partial<Session> = {}): Session {
  return {
    id: 'ses_test',
    adapterId: 'claude',
    workspaceId: 'ws_1',
    parentSessionId: null,
    cwd: '/home/user/projects/app',
    nativeId: null,
    forkFrom: null,
    availableModes: [],
    state: 'idle',
    archived: false,
    commands: [],
    createdAt: 1_000,
    updatedAt: 2_000,
    lastSeq: 0,
    pendingAttention: [],
    seen: true,
    generation: 1,
    preAuthorized: false,
    onNoAnswer: 'deny',
    preAuthorize: null,
    ...overrides,
  };
}

function makeMessage(role: Message['role'], text: string, seq = 1, sessionId = 'ses_test'): Message {
  return {
    id: `m_${seq}`,
    sessionId,
    seq,
    at: 2_000,
    role,
    blocks: [{ type: 'text', text }],
  };
}

test('folderName and shortPath keep deep paths readable', () => {
  assert.equal(folderName('/home/user/projects/repo'), 'repo');
  assert.equal(folderName('/'), '/');
  assert.equal(shortPath('/home/user'), '/home/user');
  assert.equal(shortPath('/home/user/projects/harness/repo', 2), '…/harness/repo');
  assert.equal(shortPath('/home/user/projects/harness/repo', 3), '…/projects/harness/repo');
});

test('formatRelativeTime formats concise relative deltas', () => {
  const now = 1_700_000_000_000;
  assert.equal(formatRelativeTime(undefined, now), '');
  assert.equal(formatRelativeTime(now - 10_000, now), 'now');
  assert.equal(formatRelativeTime(now - 5 * 60_000, now), '5m');
  assert.equal(formatRelativeTime(now - 3 * 3_600_000, now), '3h');
  assert.equal(formatRelativeTime(now - 2 * 86_400_000, now), '2d');
});

test('deriveTitleFromText picks first non-empty line and truncates cleanly', () => {
  assert.equal(deriveTitleFromText('   \n  '), null);
  assert.equal(deriveTitleFromText('\n\nFix sidebar bug\nmore details'), 'Fix sidebar bug');
  const long = 'a'.repeat(80);
  const derived = deriveTitleFromText(long, 20);
  assert.equal(derived?.length, 20);
  assert.ok(derived?.endsWith('…'));
});

test('sessionTitle derives and caches untitled conversations from the first user prompt', () => {
  const untitled = makeSession({ id: 'ses_cache_test', title: undefined });
  assert.equal(sessionListTitle(untitled), 'Untitled conversation');

  // Messages belonging to a different session must never leak into another session's title or cache.
  assert.equal(
    sessionTitle(untitled, [makeMessage('user', 'Previous session prompt', 1, 'ses_other')]),
    'Untitled conversation',
  );
  assert.equal(sessionListTitle(untitled), 'Untitled conversation');

  const derived = sessionTitle(untitled, [
    makeMessage('assistant', 'Hello!', 1, 'ses_cache_test'),
    makeMessage('user', 'Refactor the transcript viewer', 2, 'ses_cache_test'),
  ]);
  assert.equal(derived, 'Refactor the transcript viewer');
  assert.equal(sessionListTitle(untitled), 'Refactor the transcript viewer');

  rememberSessionTitle('ses_explicit_cache', 'Custom title');
  assert.equal(sessionListTitle(makeSession({ id: 'ses_explicit_cache', title: undefined })), 'Custom title');
  assert.equal(
    sessionListTitle(makeSession({ id: 'ses_explicit_cache', title: 'Server title' })),
    'Server title',
  );
  forgetSessionTitle('ses_explicit_cache');
  assert.equal(cachedSessionTitle('ses_explicit_cache'), undefined);
});

test('filterModels searches both id and display name case-insensitively', () => {
  const catalogue = [
    { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6' },
    { id: 'claude-opus-4-6', name: 'Opus 4.6' },
    { id: 'gpt-5-codex' },
  ];
  assert.equal(filterModels(catalogue, '').length, 3);
  assert.deepEqual(
    filterModels(catalogue, '  OPUS ').map((m) => m.id),
    ['claude-opus-4-6'],
  );
  assert.deepEqual(
    filterModels(catalogue, 'codex').map((m) => m.id),
    ['gpt-5-codex'],
  );
  assert.equal(modelDisplayName(catalogue, 'claude-sonnet-4-6'), 'Sonnet 4.6');
  assert.equal(modelDisplayName(catalogue, 'custom-id'), 'custom-id');
});

test('groupSessionsByWorkspace groups multi-folder workspaces and git worktrees cleanly', () => {
  const platform: Workspace = {
    id: 'ws_platform',
    name: 'Platform',
    cwd: '/repos/api',
    folders: ['/repos/api', '/repos/web'],
    subworkspaces: [
      { cwd: '/repos/api', name: 'api', kind: 'folder', branch: 'main', repoRoot: '/repos/api' },
      {
        cwd: '/repos/api-feat',
        name: 'feat/ws',
        kind: 'worktree',
        branch: 'feat/ws',
        repoRoot: '/repos/api',
      },
      { cwd: '/repos/web', name: 'web', kind: 'folder' },
    ],
    createdAt: 1_000,
  };
  const solo: Workspace = {
    id: 'ws_solo',
    name: 'Notes',
    cwd: '/notes',
    folders: ['/notes'],
    subworkspaces: [{ cwd: '/notes', name: 'notes', kind: 'folder' }],
    createdAt: 2_000,
  };

  const sApi = makeSession({ id: 'ses_api', workspaceId: 'ws_platform', cwd: '/repos/api', title: 'API' });
  const sWt = makeSession({
    id: 'ses_wt',
    workspaceId: 'ws_platform',
    cwd: '/repos/api-feat',
    title: 'Worktree task',
  });
  const sWeb = makeSession({ id: 'ses_web', workspaceId: 'ws_platform', cwd: '/repos/web', title: 'UI' });
  const sSolo = makeSession({ id: 'ses_solo', workspaceId: 'ws_solo', cwd: '/notes', title: 'Memo' });

  const grouped = groupSessionsByWorkspace([sApi, sWt, sWeb, sSolo], [platform, solo], '', true);
  assert.equal(grouped.length, 2);
  assert.equal(grouped[0]?.workspace.id, 'ws_platform');
  assert.equal(grouped[0]?.hasMultipleSubworkspaces, true);
  assert.equal(grouped[0]?.totalCount, 3);
  assert.deepEqual(
    grouped[0]?.subworkspaces.map((b) => [b.subworkspace.name, b.subworkspace.kind, b.sessions.length]),
    [
      ['api', 'folder', 1],
      ['feat/ws', 'worktree', 1],
      ['web', 'folder', 1],
    ],
  );
  assert.equal(grouped[1]?.hasMultipleSubworkspaces, false);
  assert.equal(grouped[1]?.totalCount, 1);

  const byBranchFilter = groupSessionsByWorkspace(
    [sApi, sWt, sWeb, sSolo],
    [platform, solo],
    'feat/ws',
    true,
  );
  assert.equal(byBranchFilter.length, 1);
  assert.equal(byBranchFilter[0]?.totalCount, 1);
  assert.equal(byBranchFilter[0]?.subworkspaces[0]?.sessions[0]?.id, 'ses_wt');

  const focusedOnly = groupSessionsByWorkspace(
    [sApi, sWt, sWeb, sSolo],
    [platform, solo],
    '',
    true,
    'ws_platform',
  );
  assert.equal(focusedOnly.length, 1);
  assert.equal(focusedOnly[0]?.workspace.id, 'ws_platform');
  assert.equal(focusedOnly[0]?.allSessions.length, 3);

  assert.equal(findSessionSubworkspace(sWt, platform)?.kind, 'worktree');
});
