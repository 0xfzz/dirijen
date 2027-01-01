/**
 * Pure UI formatting and title-derivation helpers.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Message, Session, Workspace } from '@dirijen/web-sdk';
import { deriveTitleFromText, folderName, formatRelativeTime, shortPath } from '@dirijen/web-sdk/ui/format';
import {
  shouldShowFieldError,
  validateGitBranchName,
  validateJsonInput,
  validateRequiredText,
  validateSchemaValue,
} from '../src/client/lib/form-validation.ts';
import { modelLabel } from '../src/client/lib/live-values.ts';
import {
  cachedSessionTitle,
  forgetSessionTitle,
  rememberSessionTitle,
  sessionListTitle,
  sessionTitle,
} from '../src/client/sidebar/session-title.ts';
import { groupSessionsByWorkspace } from '../src/client/sidebar/workspace-grouping.ts';
import { effortLevelsOf } from '../src/client/thread/controls/effort-control.tsx';
import { filterModels, matchesModelQuery } from '../src/client/thread/controls/model-filter.ts';
import {
  effortSelectionLabel,
  onboardingEffortSupport,
} from '../src/client/thread/new-session/effort-pill.tsx';

type SessionOverrides = { [K in keyof Session]?: Session[K] | undefined };

function makeSession(overrides: SessionOverrides = {}): Session {
  const defined: Partial<Session> = {};
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) (defined as Record<string, unknown>)[key] = value;
  }
  return {
    id: 'ses_test',
    adapterId: 'claude',
    workspaceId: 'ws_1',
    parentSessionId: null,
    cwd: '/home/user/projects/app',
    nativeId: null,
    forkFrom: null,
    availableModes: [],
    availableEfforts: [],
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
    ...defined,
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
  assert.equal(modelLabel(catalogue, 'claude-sonnet-4-6'), 'Sonnet 4.6');
  assert.equal(modelLabel(catalogue, 'custom-id'), 'custom-id');
  // A declared name is shown exactly as sent, slashes included.
  assert.equal(modelLabel([{ id: 'a/b', name: 'Vendor/Model B' }], 'a/b'), 'Vendor/Model B');
  assert.equal(modelLabel(undefined, 'vendor/model-b'), 'model-b');
  assert.equal(modelLabel([{ id: 'a/model-c', name: 'a/model-c' }], 'a/model-c'), 'model-c');
});

test('filterModels indexes multi-word queries across id segments', () => {
  const catalogue = [
    { id: 'opencode-go/deepseek-v4.1-flash', name: 'DeepSeek V4.1 Flash' },
    { id: 'opencode-go/qwen3.8-flash', name: 'Qwen 3.8 Flash' },
    { id: 'openai-codex/gpt-5.6-luna', name: 'GPT-5.6 Luna' },
    { id: 'claude-sonnet-4-6', name: 'Sonnet 4.6' },
  ];

  assert.deepEqual(
    filterModels(catalogue, 'deep open').map((m) => m.id),
    ['opencode-go/deepseek-v4.1-flash'],
    'provider and family tokens match even when separated in the id',
  );
  assert.deepEqual(
    filterModels(catalogue, 'OPEN DEEP').map((m) => m.id),
    ['opencode-go/deepseek-v4.1-flash'],
    'query order and case do not matter',
  );
  assert.deepEqual(
    filterModels(catalogue, 'codex luna').map((m) => m.id),
    ['openai-codex/gpt-5.6-luna'],
  );
  assert.deepEqual(
    filterModels(catalogue, '4.6 sonnet').map((m) => m.id),
    ['claude-sonnet-4-6'],
  );
  assert.deepEqual(
    filterModels(catalogue, 'deep qwen').map((m) => m.id),
    [],
    'every query term must match the same model',
  );
  assert.deepEqual(
    filterModels(catalogue, 'gpt5').map((m) => m.id),
    ['openai-codex/gpt-5.6-luna'],
    'joined id tokens stay searchable',
  );
  assert.equal(matchesModelQuery('harness default', 'default harness'), true);
  assert.equal(matchesModelQuery('harness default', 'custom model'), false);
});

test('groupSessionsByWorkspace groups sessions strictly under folderless workspaces', () => {
  const platform: Workspace = {
    id: 'ws_platform',
    name: 'Platform',
    createdAt: 1_000,
  };
  const solo: Workspace = {
    id: 'ws_solo',
    name: 'Notes',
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
  const sOrphan = makeSession({
    id: 'ses_orphan',
    workspaceId: 'ws_missing',
    cwd: '/orphan',
    title: 'Orphan',
  });

  const grouped = groupSessionsByWorkspace([sApi, sWt, sWeb, sSolo, sOrphan], [platform, solo], '', true);
  assert.equal(grouped.length, 2, 'orphan sessions without an existing workspace are never auto-grouped');
  assert.equal(grouped[0]?.workspace.id, 'ws_platform');
  assert.equal(grouped[0]?.hasMultipleFolders, true);
  assert.equal(grouped[0]?.totalCount, 3);
  assert.equal(grouped[1]?.hasMultipleFolders, false);
  assert.equal(grouped[1]?.totalCount, 1);

  const byCwdFilter = groupSessionsByWorkspace([sApi, sWt, sWeb, sSolo], [platform, solo], 'api-feat', true);
  assert.equal(byCwdFilter.length, 1);
  assert.equal(byCwdFilter[0]?.totalCount, 1);
  assert.equal(byCwdFilter[0]?.allSessions[0]?.id, 'ses_wt');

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
});

test('form-validation helpers validate required text, git branch names, JSON, and schema constraints', () => {
  assert.equal(shouldShowFieldError(false, false, 'Field is required.'), null);
  assert.equal(shouldShowFieldError(true, false, 'Field is required.'), 'Field is required.');
  assert.equal(shouldShowFieldError(false, true, 'Field is required.'), 'Field is required.');

  assert.equal(validateRequiredText('   ', 'Workspace name'), 'Workspace name is required.');
  assert.equal(validateRequiredText('Platform', 'Workspace name'), null);

  assert.equal(validateGitBranchName(''), 'Branch name is required.');
  assert.equal(validateGitBranchName('', { required: false }), null);
  assert.equal(validateGitBranchName('feat/auth flow'), 'Branch name cannot contain spaces.');
  assert.equal(
    validateGitBranchName('feat..main'),
    'Branch name contains unsupported git reference characters.',
  );
  assert.equal(
    validateGitBranchName('feat/branch.lock'),
    'Branch name cannot contain "//" or end with "." or ".lock".',
  );
  assert.equal(validateGitBranchName('feat/auth-flow'), null);

  assert.equal(validateJsonInput('', 'array', 'Rules'), 'Rules is required.');
  assert.match(validateJsonInput('{bad', 'object', 'Form values') ?? '', /^Not valid JSON/);
  assert.equal(validateJsonInput('{}', 'array', 'Rules'), 'Rules must be a JSON array.');
  assert.equal(validateJsonInput('[]', 'object', 'Form values'), 'Form values must be a JSON object.');
  assert.equal(validateJsonInput('[1]', 'array', 'Rules'), null);
  assert.equal(validateJsonInput('{"ok":true}', 'object', 'Form values'), null);

  assert.equal(
    validateSchemaValue({ kind: 'boolean', required: true, requireTrueBoolean: true }, false),
    'This field is required.',
  );
  assert.equal(validateSchemaValue({ kind: 'boolean', required: true }, false), null);
  assert.equal(
    validateSchemaValue({ kind: 'integer', minimum: 1, maximum: 5 }, '2.5'),
    'Enter a whole number.',
  );
  assert.equal(validateSchemaValue({ kind: 'number', minimum: 10 }, '4'), 'Must be at least 10.');
  assert.equal(
    validateSchemaValue({ kind: 'string', format: 'email' }, 'not-an-email'),
    'Enter a valid email address (e.g. user@example.com).',
  );
  assert.equal(validateSchemaValue({ kind: 'string', format: 'email' }, 'dev@example.com'), null);
  assert.equal(validateSchemaValue({ kind: 'string', format: 'url' }, 'https://example.com'), null);
  assert.equal(
    validateSchemaValue({ kind: 'multi-enum', required: true }, []),
    'Select at least one option.',
  );
  assert.equal(validateSchemaValue({ kind: 'multi-enum', required: true }, ['read']), null);
});

test('effortLevelsOf prefers the thought option, then learned, then declared — and tolerates legacy adapters', () => {
  const adapter = {
    effort: { levels: [{ id: 'declared' }] },
  } as unknown as Parameters<typeof effortLevelsOf>[1];

  const thoughtSession = makeSession({
    availableEfforts: [{ id: 'learned' }],
    configOptions: [
      {
        id: 'thinkingLevel',
        name: 'Thinking level',
        category: 'thought',
        type: 'select',
        current: 'high',
        choices: [{ value: 'high', name: 'High' }],
      },
    ],
  });
  assert.deepEqual(effortLevelsOf(thoughtSession, adapter), [{ id: 'high', name: 'High' }]);
  assert.deepEqual(effortLevelsOf(makeSession({ availableEfforts: [{ id: 'learned' }] }), adapter), [
    { id: 'learned' },
  ]);
  assert.deepEqual(effortLevelsOf(makeSession(), adapter), [{ id: 'declared' }]);

  // Legacy/plugin adapter payloads predating the effort field — and no
  // adapter at all — must read as "no levels", never throw: this is the
  // composer render path (`adapter?.effort.levels` used to TypeError).
  const legacy = { id: 'legacy-host' } as unknown as Parameters<typeof effortLevelsOf>[1];
  assert.deepEqual(effortLevelsOf(makeSession(), legacy), []);
  assert.deepEqual(effortLevelsOf(makeSession(), undefined), []);
});

test('onboarding effort support shows the pill for every effort-capable harness', () => {
  assert.deepEqual(onboardingEffortSupport(undefined), { supportsEffort: false, levels: [] });
  const incapable = {
    capabilities: { effort: false },
    effort: { levels: [] },
  } as unknown as Parameters<typeof onboardingEffortSupport>[0];
  assert.equal(onboardingEffortSupport(incapable).supportsEffort, false);
  const declared = {
    capabilities: { effort: true },
    effort: { levels: [{ id: 'high', name: 'High' }] },
  } as unknown as Parameters<typeof onboardingEffortSupport>[0];
  assert.deepEqual(onboardingEffortSupport(declared), {
    supportsEffort: true,
    levels: [{ id: 'high', name: 'High' }],
  });
  const dynamicHarness = {
    capabilities: { effort: true },
    effort: { levels: [] },
  } as unknown as Parameters<typeof onboardingEffortSupport>[0];
  assert.deepEqual(onboardingEffortSupport(dynamicHarness), { supportsEffort: true, levels: [] });

  assert.equal(effortSelectionLabel('', []), 'Harness default');
  assert.equal(effortSelectionLabel('high', [{ id: 'high', name: 'High' }]), 'High');
  assert.equal(effortSelectionLabel('max', []), 'max');
});
