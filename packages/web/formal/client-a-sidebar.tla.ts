/**
 * DIRECT — exercises the pure sidebar logic modules
 * `packages/web/src/client/sidebar/{workspace-tone,workspace-grouping,session-drag,session-title,builtin-views}.ts`
 * (`workspaceToneByIndex`, `assignWorkspaceTones`, `normalizeCwdKey`,
 * `groupSessionsByWorkspace`, `groupTopLevelPanes`, `writeDraggedSession`,
 * `hasDraggedSessionType`, `readDraggedSession`, `rememberSessionTitle`,
 * `cachedSessionTitle`, `forgetSessionTitle`, `sessionKnownTitle`,
 * `sessionTitle`, `sessionListTitle`, `sessionStateLabel`, `sessionIsBusy`,
 * `SIDEBAR_TABS`, `ensureBuiltinSidebarViews`).
 *
 * State: `lastCase` selects one of 20 sidebar scenarios; `caseHolds` records
 * the evaluated result. `cacheFilled`/`cacheHolds` run one bounded 205-entry
 * title-cache fill to check the 200-entry LRU in `session-title.ts`.
 * Actions: `checkSidebarCase`, `fillTitleCache`.
 * Bounds: 6 workspace tone slots, 3 workspaces, 2 panes, 4 sessions, fixed
 * storage keys / malformed payload literals, unique session ids per scenario so
 * the module-level title cache cannot cross-contaminate cases, one 205-entry
 * cache fill.
 * Properties: tones wrap by 6 with stable variables; the first six workspaces
 * get distinct tones and repeated assignment is deterministic; grouping filters
 * by workspace/query/focus, excludes empty groups unless requested and query is
 * empty, counts folders across trailing-slash-equivalent cwds, skips orphaned
 * sessions; top-level panes preserve member order, skip unknown sessions,
 * synthesize a fallback workspace and match pane/member query fields; drag
 * payloads round-trip only valid string sessionId/sourceWorkspaceId and drop
 * non-string optionals/malformed JSON; state labels and busy flags cover every
 * session state; title derivation trims, caches, forgets, skips foreign/non-user
 * blocks and falls back to `Untitled conversation`; the title cache holds at
 * most 200 entries, evicting the oldest; built-in sidebar views register once
 * idempotently with matching tabs and labels.
 * Exclusions: React sidebar components/context, session drop hook DOM events,
 * workspace-collapse persistence (separate model), avatar/glyph rendering,
 * plugin-contributed sidebar views beyond the built-in two.
 */

import type { Message, Pane, Session, Workspace } from '@dirijen/web-sdk';
import { sidebarViewExtensionPoint } from '@dirijen/web-sdk/client';
import { ensureBuiltinSidebarViews, SIDEBAR_TABS } from '../src/client/sidebar/builtin-views.ts';
import {
  hasDraggedSessionType,
  readDraggedSession,
  SESSION_DRAG_MIME,
  writeDraggedSession,
} from '../src/client/sidebar/session-drag.ts';
import {
  cachedSessionTitle,
  forgetSessionTitle,
  rememberSessionTitle,
  sessionIsBusy,
  sessionKnownTitle,
  sessionListTitle,
  sessionStateLabel,
  sessionTitle,
} from '../src/client/sidebar/session-title.ts';
import {
  groupSessionsByWorkspace,
  groupTopLevelPanes,
  normalizeCwdKey,
} from '../src/client/sidebar/workspace-grouping.ts';
import { assignWorkspaceTones, workspaceToneByIndex } from '../src/client/sidebar/workspace-tone.ts';

type CaseId =
  | 'tones_wrap'
  | 'tones_distinct_six'
  | 'tones_deterministic'
  | 'normalize_cwd'
  | 'group_empty_excluded'
  | 'group_include_empty'
  | 'group_query_filters'
  | 'group_focused_workspace'
  | 'group_missing_workspace_skipped'
  | 'group_multi_folder'
  | 'group_include_empty_with_query'
  | 'panes_members_and_orphans'
  | 'panes_query_match'
  | 'panes_fallback_workspace'
  | 'drag_roundtrip'
  | 'drag_parse_invalid'
  | 'drag_type_check'
  | 'title_cache_lifecycle'
  | 'title_derive_and_fallback'
  | 'state_labels_and_builtin_views';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;
let cacheFilled = false;
let cacheHolds = true;

const ws = (id: string, name: string): Workspace => ({ id, name, createdAt: 0 }) as unknown as Workspace;

const session = (id: string, workspaceId: string, overrides?: Partial<Session>): Session =>
  ({
    id,
    workspaceId,
    adapterId: 'a1',
    cwd: '/work',
    state: 'idle',
    updatedAt: 1,
    ...overrides,
  }) as unknown as Session;

const pane = (id: string, name: string, sessionIds: string[]): Pane =>
  ({ id, name, sessionIds, createdAt: 0, updatedAt: 0 }) as unknown as Pane;

const userMessage = (
  id: string,
  sessionId: string,
  text: string,
  role: 'user' | 'assistant' = 'user',
): Message =>
  ({
    id,
    sessionId,
    seq: 1,
    at: 1,
    role,
    blocks: [{ type: 'text', text }],
  }) as unknown as Message;

interface FakeDataTransfer {
  effectAllowed: string;
  types: string[];
  dropEffect: string;
  getData: (type: string) => string;
  setData: (type: string, value: string) => void;
}

const fakeTransfer = (initial?: Record<string, string>): FakeDataTransfer => {
  const map = new Map<string, string>(Object.entries(initial ?? {}));
  const transfer: FakeDataTransfer = {
    effectAllowed: 'none',
    types: [...map.keys()],
    dropEffect: 'none',
    getData: (type: string) => map.get(type) ?? '',
    setData: (type: string, value: string) => {
      map.set(type, value);
      if (!transfer.types.includes(type)) transfer.types.push(type);
    },
  };
  return transfer;
};

const sameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((item, index) => item === b[index]);

const evaluate = (id: CaseId): boolean => {
  if (id === 'tones_wrap') {
    return (
      workspaceToneByIndex(0).index === 0 &&
      workspaceToneByIndex(5).index === 5 &&
      workspaceToneByIndex(6).index === 0 &&
      workspaceToneByIndex(-1).index === 5 &&
      workspaceToneByIndex(13).index === 1 &&
      workspaceToneByIndex(2).accent === 'var(--ws-2-accent)' &&
      workspaceToneByIndex(6).bg === workspaceToneByIndex(0).bg &&
      workspaceToneByIndex(3).border === 'var(--ws-3-border)' &&
      workspaceToneByIndex(4).active === 'var(--ws-4-active)'
    );
  }
  if (id === 'tones_distinct_six') {
    const toneIds = ['w0', 'w1', 'w2', 'w3', 'w4', 'w5'];
    const tones = assignWorkspaceTones(toneIds.map((toneId) => ws(toneId, toneId)));
    const slots = toneIds.map((toneId) => tones.get(toneId)?.index);
    return (
      tones.size === 6 &&
      new Set(slots).size === 6 &&
      slots.every((slot) => typeof slot === 'number' && slot >= 0 && slot < 6)
    );
  }
  if (id === 'tones_deterministic') {
    const workspaces = [ws('alpha', 'A'), ws('beta', 'B'), ws('gamma', 'C')];
    const first = assignWorkspaceTones(workspaces);
    const second = assignWorkspaceTones(workspaces);
    return workspaces.every(
      (workspace) => first.get(workspace.id)?.index === second.get(workspace.id)?.index,
    );
  }
  if (id === 'normalize_cwd') {
    return (
      normalizeCwdKey('/a/') === '/a' &&
      normalizeCwdKey('/a') === '/a' &&
      normalizeCwdKey('/') === '/' &&
      normalizeCwdKey('') === '' &&
      normalizeCwdKey('/a/b//') === '/a/b/'
    );
  }
  if (id === 'group_empty_excluded') {
    const workspaces = [ws('w1', 'One'), ws('w2', 'Two')];
    const groups = groupSessionsByWorkspace([], workspaces, '', false);
    return groups.length === 0;
  }
  if (id === 'group_include_empty') {
    const workspaces = [ws('w1', 'One'), ws('w2', 'Two')];
    const groups = groupSessionsByWorkspace([], workspaces, '', true);
    return (
      sameList(
        groups.map((group) => group.workspace.id),
        ['w1', 'w2'],
      ) && groups.every((group) => group.allSessions.length === 0 && group.totalCount === 0)
    );
  }
  if (id === 'group_query_filters') {
    const workspaces = [ws('w1', 'Alpha'), ws('w2', 'Beta')];
    const sessions = [
      session('s1', 'w1', { title: 'Fix login', titleSource: 'user' }),
      session('s2', 'w2', { adapterId: 'codex', cwd: '/repo/backend' }),
      session('s3', 'w1', { title: 'Unrelated', titleSource: 'user' }),
    ];
    const byTitle = groupSessionsByWorkspace(sessions, workspaces, ' LOGIN ', false);
    const byAdapter = groupSessionsByWorkspace(sessions, workspaces, 'CODEX', false);
    const byCwd = groupSessionsByWorkspace(sessions, workspaces, 'backend', false);
    const byWorkspaceName = groupSessionsByWorkspace(sessions, workspaces, 'beta', false);
    return (
      byTitle.length === 1 &&
      sameList(byTitle[0]?.allSessions.map((item) => item.id) ?? [], ['s1']) &&
      byAdapter.length === 1 &&
      sameList(byAdapter[0]?.allSessions.map((item) => item.id) ?? [], ['s2']) &&
      byCwd.length === 1 &&
      sameList(byCwd[0]?.allSessions.map((item) => item.id) ?? [], ['s2']) &&
      byWorkspaceName.length === 1 &&
      byWorkspaceName[0]?.workspace.id === 'w2'
    );
  }
  if (id === 'group_focused_workspace') {
    const workspaces = [ws('w1', 'One'), ws('w2', 'Two')];
    const sessions = [session('s1', 'w1'), session('s2', 'w2')];
    const focused = groupSessionsByWorkspace(sessions, workspaces, '', true, 'w2');
    return (
      focused.length === 1 &&
      focused[0]?.workspace.id === 'w2' &&
      sameList(focused[0]?.allSessions.map((item) => item.id) ?? [], ['s2'])
    );
  }
  if (id === 'group_missing_workspace_skipped') {
    const workspaces = [ws('w1', 'One')];
    const sessions = [session('s1', 'w1'), session('s2', 'missing')];
    const groups = groupSessionsByWorkspace(sessions, workspaces, '', true);
    return groups.length === 1 && sameList(groups[0]?.allSessions.map((item) => item.id) ?? [], ['s1']);
  }
  if (id === 'group_multi_folder') {
    const workspaces = [ws('w1', 'One')];
    const sameFolder = groupSessionsByWorkspace(
      [session('s1', 'w1', { cwd: '/a' }), session('s2', 'w1', { cwd: '/a/' })],
      workspaces,
      '',
      true,
    );
    const twoFolders = groupSessionsByWorkspace(
      [session('s1', 'w1', { cwd: '/a' }), session('s2', 'w1', { cwd: '/b' })],
      workspaces,
      '',
      true,
    );
    const blankCwd = groupSessionsByWorkspace([session('s1', 'w1', { cwd: '   ' })], workspaces, '', true);
    return (
      sameFolder[0]?.hasMultipleFolders === false &&
      twoFolders[0]?.hasMultipleFolders === true &&
      blankCwd[0]?.hasMultipleFolders === false
    );
  }
  if (id === 'group_include_empty_with_query') {
    const workspaces = [ws('w1', 'One'), ws('w2', 'Two')];
    const groups = groupSessionsByWorkspace(
      [session('s1', 'w1', { title: 'match' })],
      workspaces,
      'match',
      true,
    );
    return groups.length === 1 && groups[0]?.workspace.id === 'w1';
  }
  if (id === 'panes_members_and_orphans') {
    const workspaces = [ws('w1', 'One')];
    const sessions = [session('s1', 'w1'), session('s2', 'w1')];
    const panes = [pane('p1', 'Two up', ['s2', 'missing', 's1'])];
    const entries = groupTopLevelPanes(panes, sessions, workspaces, '');
    return (
      entries.length === 1 &&
      sameList(entries[0]?.sessions.map((entry) => entry.session.id) ?? [], ['s2', 's1']) &&
      entries[0]?.sessions.every((entry) => entry.workspaceName === 'One') === true
    );
  }
  if (id === 'panes_query_match') {
    const workspaces = [ws('w1', 'One')];
    const sessions = [session('s1', 'w1', { title: 'Alpha chat', titleSource: 'user' })];
    const panes = [pane('p1', 'Side', ['s1']), pane('p2', 'Other', [])];
    const byPane = groupTopLevelPanes(panes, sessions, workspaces, 'side');
    const byMemberTitle = groupTopLevelPanes(panes, sessions, workspaces, 'alpha');
    const byWorkspace = groupTopLevelPanes(panes, sessions, workspaces, 'one');
    const noMatch = groupTopLevelPanes(panes, sessions, workspaces, 'zzz');
    return (
      byPane.length === 1 &&
      byPane[0]?.pane.id === 'p1' &&
      byMemberTitle.length === 1 &&
      byMemberTitle[0]?.pane.id === 'p1' &&
      byWorkspace.length === 1 &&
      byWorkspace[0]?.pane.id === 'p1' &&
      noMatch.length === 0
    );
  }
  if (id === 'panes_fallback_workspace') {
    const panes = [pane('p1', 'Solo', ['s1'])];
    const entries = groupTopLevelPanes(panes, [session('s1', 'gone')], [], '');
    return (
      entries.length === 1 &&
      entries[0]?.sessions[0]?.workspaceName === 'Workspace' &&
      entries[0]?.sessions[0]?.workspace.id === 'gone'
    );
  }
  if (id === 'drag_roundtrip') {
    const transfer = fakeTransfer();
    writeDraggedSession(transfer as unknown as DataTransfer, {
      sessionId: 's1',
      sourceWorkspaceId: 'w1',
      adapterId: 'a1',
      title: 'Fix',
    });
    const parsed = readDraggedSession(transfer as unknown as DataTransfer);
    return (
      transfer.effectAllowed === 'copyMove' &&
      hasDraggedSessionType(transfer as unknown as DataTransfer) &&
      parsed !== null &&
      parsed.sessionId === 's1' &&
      parsed.sourceWorkspaceId === 'w1' &&
      parsed.adapterId === 'a1' &&
      parsed.title === 'Fix'
    );
  }
  if (id === 'drag_parse_invalid') {
    const minimal = readDraggedSession(
      fakeTransfer({
        [SESSION_DRAG_MIME]: JSON.stringify({ sessionId: 's1', sourceWorkspaceId: 'w1' }),
      }) as unknown as DataTransfer,
    );
    const missing = readDraggedSession(
      fakeTransfer({ [SESSION_DRAG_MIME]: JSON.stringify({ sessionId: 's1' }) }) as unknown as DataTransfer,
    );
    const malformed = readDraggedSession(
      fakeTransfer({ [SESSION_DRAG_MIME]: '{bad' }) as unknown as DataTransfer,
    );
    const nonStringOptionals = readDraggedSession(
      fakeTransfer({
        [SESSION_DRAG_MIME]: JSON.stringify({
          sessionId: 's1',
          sourceWorkspaceId: 'w1',
          adapterId: 3,
          title: false,
        }),
      }) as unknown as DataTransfer,
    );
    return (
      minimal !== null &&
      !('adapterId' in minimal) &&
      !('title' in minimal) &&
      missing === null &&
      malformed === null &&
      readDraggedSession(null) === null &&
      nonStringOptionals !== null &&
      !('adapterId' in nonStringOptionals) &&
      !('title' in nonStringOptionals)
    );
  }
  if (id === 'drag_type_check') {
    return (
      hasDraggedSessionType(null) === false &&
      hasDraggedSessionType(undefined) === false &&
      hasDraggedSessionType(fakeTransfer() as unknown as DataTransfer) === false &&
      hasDraggedSessionType(fakeTransfer({ [SESSION_DRAG_MIME]: '{}' }) as unknown as DataTransfer) ===
        true &&
      SESSION_DRAG_MIME === 'application/x-dirijen-session'
    );
  }
  if (id === 'title_cache_lifecycle') {
    rememberSessionTitle('case_cached_a', '  Fix login  ');
    const hit = cachedSessionTitle('case_cached_a');
    rememberSessionTitle('case_cached_a', 'Updated');
    const updated = cachedSessionTitle('case_cached_a');
    rememberSessionTitle('case_cached_b', '   ');
    forgetSessionTitle('case_cached_a');
    return (
      hit === 'Fix login' &&
      updated === 'Updated' &&
      cachedSessionTitle('case_cached_a') === undefined &&
      cachedSessionTitle('case_never_written') === undefined &&
      rememberSessionTitle('case_cached_b', '   ') === undefined
    );
  }
  if (id === 'title_derive_and_fallback') {
    const titled = session('derive_title_1', 'w1', { title: '  Wire label  ' });
    const derivedSession = session('derive_title_2', 'w1');
    const messages = [
      userMessage('m0', 'other', 'Wrong session'),
      userMessage('m1', 'derive_title_2', 'Assistant text', 'assistant'),
      userMessage('m2', 'derive_title_2', '  Fix the login bug  '),
    ];
    const derived = sessionTitle(derivedSession, messages);
    const cached = cachedSessionTitle('derive_title_2');
    const empty = sessionTitle(session('derive_title_3', 'w1'), []);
    const listFallback = sessionListTitle(session('derive_title_4', 'w1'));
    return (
      sessionKnownTitle(titled) === 'Wire label' &&
      sessionListTitle(titled) === 'Wire label' &&
      derived !== 'Untitled conversation' &&
      derived.trim() === derived &&
      cached === derived &&
      empty === 'Untitled conversation' &&
      listFallback === 'Untitled conversation'
    );
  }
  if (id === 'state_labels_and_builtin_views') {
    const expected: ReadonlyArray<[Session['state'], string, boolean]> = [
      ['starting', 'starting', true],
      ['idle', 'idle', false],
      ['working', 'working', true],
      ['blocked', 'needs you', false],
      ['done', 'done', false],
      ['cancelled', 'cancelled', false],
      ['exited', 'exited', false],
      ['errored', 'error', false],
      ['unknown', 'unknown', false],
    ];
    for (const [state, label, busy] of expected) {
      if (sessionStateLabel(state) !== label || sessionIsBusy(state) !== busy) return false;
    }
    ensureBuiltinSidebarViews();
    ensureBuiltinSidebarViews();
    const contributions = sidebarViewExtensionPoint.list();
    const ids = contributions.map((entry) => entry.id);
    const specs = contributions.map((entry) => entry.spec);
    return (
      SIDEBAR_TABS.length === 2 &&
      SIDEBAR_TABS[0]?.id === 'workspaces' &&
      SIDEBAR_TABS[1]?.id === 'panes' &&
      SIDEBAR_TABS[0]?.dataUi === 'sidebar-view-workspaces' &&
      SIDEBAR_TABS[0]?.label({ workspaces: 3, panes: 1, sessions: 7 }) === 'Chats (7)' &&
      SIDEBAR_TABS[1]?.label({ workspaces: 3, panes: 2, sessions: 7 }) === 'Panes (2)' &&
      sameList(ids, ['workspaces', 'panes']) &&
      specs[0]?.dataUi === 'sidebar-view-workspaces' &&
      specs[0]?.label({ workspaces: 2, panes: 0, sessions: 0 }) === 'Chats (0)' &&
      specs[1]?.label({ workspaces: 0, panes: 4, sessions: 0 }) === 'Panes (4)' &&
      contributions.every((entry) => entry.layer === 'builtin' && entry.pluginId === 'host')
    );
  }
  return false;
};

export const checkSidebarCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluate(id);
};

export const fillTitleCache = () => {
  if (lastCase !== 'none' || cacheFilled) return;
  for (let index = 0; index < 205; index += 1) {
    rememberSessionTitle(`evict_${index}`, `Title ${index}`);
  }
  cacheFilled = true;
  cacheHolds =
    cachedSessionTitle('evict_0') === undefined &&
    cachedSessionTitle('evict_4') === undefined &&
    cachedSessionTitle('evict_5') === 'Title 5' &&
    cachedSessionTitle('evict_204') === 'Title 204';
};

export const sidebarCasesHold = () => lastCase === 'none' || caseHolds;

export const sidebarCacheBounded = () => !cacheFilled || cacheHolds;
