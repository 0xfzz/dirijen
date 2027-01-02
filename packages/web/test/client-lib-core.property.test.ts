import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  AttentionOutcome,
  AttentionRequest,
  Command,
  FsFileEntry,
  GitPanelFileRow,
  Message,
  Pane,
  PromptReference,
  QuotaWindow,
  Session,
  StreamItem,
  Workspace,
} from '@dirijen/web-sdk';
import {
  type ClientPluginSdk,
  createClientPluginSdk,
  overlayPageExtensionPoint,
  registerTheme,
} from '@dirijen/web-sdk/client';
import { PluginRecoveryCard } from '@dirijen/web-sdk/ui';
import { formatFileSize } from '@dirijen/web-sdk/ui/format';
import * as fc from 'fast-check';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { renderToString } from 'react-dom/server';
import { describeAcceptance, failureMessage, isAccepted } from '../src/client/attention/acceptance.ts';
import {
  alwaysAllowLabel,
  canOffer,
  gatesFor,
  PERSISTENCE_LABEL,
  persistenceExplanation,
} from '../src/client/attention/capabilities.ts';
import {
  type AnswerIntent,
  answersBody,
  approvedBody,
  cancelledBody,
  deferredBody,
  encodeIntent,
  intentOutcome,
  outcomeSummary,
  rejectedBody,
  selectedBody,
  submittedBody,
} from '../src/client/attention/encoding.ts';
import {
  buildSessionPromptReference,
  createSessionMentionProviderLogic,
  createSlashCommandProviderLogic,
  createWorkspaceFileProviderLogic,
  findMentionMatch,
  findSessionMentionMatch,
  findSessionMentionTokens,
  findSlashMatch,
  isSessionMentionQuery,
  isSessionPromptReference,
  parentDirOf,
  parseSessionSearchHits,
  sessionMentionSessionId,
  sessionMentionToken,
  sessionReferenceOf,
  sessionSearchTerm,
} from '../src/client/composer/completion-logic.ts';
import {
  analyzeCodeText,
  clampMentionSnippet,
  computeVirtualWindow,
  findMatchingLines,
  isJsonFilename,
  LARGE_FILE_CHAR_THRESHOLD,
  MAX_JSON_FORMAT_INPUT_CHARS,
  MAX_SCROLL_HEIGHT_PX,
  scrollTopForLine,
  sliceLineForDisplay,
  splitTextLines,
  tryFormatJson,
} from '../src/client/files/code-preview-perf.ts';
import {
  createFilePreviewRegistry,
  defaultFilePreviewSpecs,
  formatMtime,
  kindLabel,
  unsupportedFilePreviewSpec,
} from '../src/client/files/previewers/registry-types.ts';
import {
  commitDateLabel,
  gitCommitMeta,
  gitFileName,
  gitPanelFileBadge,
  gitPanelPatchNote,
  gitPanelSummary,
  gitShortPath,
  gitToneBadgeVariant,
  groupGitPanelFiles,
} from '../src/client/git/git-panel-view.ts';
import { createEventHub, useEventStatus } from '../src/client/hooks/event-hub.ts';
import {
  mentionInComposer,
  subscribeMentions,
  takePendingMentions,
} from '../src/client/lib/composer-mention.ts';
import { estimateTokens, inFlightTokens, readingFromUsage } from '../src/client/lib/context-usage.ts';
import { createPapaCsvParser, parseCsvRows } from '../src/client/lib/engines/csv.ts';
import { diffEngine } from '../src/client/lib/engines/diff.ts';
import {
  createSpeedHighlightEngine,
  highlightEngine,
  tokenizeHighlightLine,
} from '../src/client/lib/engines/highlight.ts';
import { createMarkedLexer } from '../src/client/lib/engines/markdown.ts';
import {
  validateGitBranchName,
  validateJsonInput,
  validateRequiredText,
} from '../src/client/lib/form-validation.ts';
import {
  declaredDefaultMode,
  displayModelName,
  HARNESS_DEFAULT_LABEL,
  liveEffortLabel,
  liveModeLabel,
  liveModelLabel,
} from '../src/client/lib/live-values.ts';
import { clampFloatingAnchor } from '../src/client/lib/mention-anchor.ts';
import { formatMiddlePath } from '../src/client/lib/path-format.ts';
import {
  clearCachedDraft,
  loadPromptInComposer,
  readCachedDraft,
  subscribeComposerPromptLoad,
  writeCachedDraft,
} from '../src/client/lib/prompt-drafts.ts';
import {
  applyQuotaEvent,
  formatQuotaReset,
  formatUsedPercent,
  formatWindowDuration,
  isShortQuotaWindow,
  mergeQuotaWindows,
  quotaDisabled,
  quotaFillClass,
  quotaLabel,
  quotaLevel,
  quotaWindowKey,
  sortedQuota,
} from '../src/client/lib/quota.ts';
import {
  compareSessionsByNewest,
  SessionsStore,
  useSession,
  useSessionIds,
  useSessionList,
} from '../src/client/lib/sessions-store.ts';
import {
  focusSearchSignal,
  openFileSignal,
  openGitDiffSignal,
  paneSwipeModeSignal,
} from '../src/client/lib/shell-signals.ts';
import {
  canShowSidebarAndWideInspector,
  INSPECTOR_SPLIT_MIN_WIDTH,
  isDesktopViewportWidth,
  isWideViewport,
  SIDEBAR_WIDE_INSPECTOR_MIN_WIDTH,
  WIDE_VIEWPORT_WIDTH,
} from '../src/client/lib/viewport.ts';
import {
  bootstrapPlugins,
  disposeAllPluginClients,
  disposePluginClient,
  isBrowserSafeMode,
  startPluginLifecycleSync,
} from '../src/client/plugins/bootstrap.ts';
import { ensureHostGlobals } from '../src/client/plugins/host-globals.ts';
import { schemaEntriesFrom, schemaEntriesOf } from '../src/client/plugins/plugin-settings-schema.ts';
import { dispose as disposePwa, registerServiceWorker } from '../src/client/pwa/register.ts';
import {
  canonicalHref,
  isOverlayPageRoute,
  pageIdOfRoute,
  parseRoute,
  preservedSearch,
  registerPageRoute,
  routeHref,
} from '../src/client/router/route.ts';
import {
  hasDraggedSessionType,
  readDraggedSession,
  SESSION_DRAG_MIME,
  writeDraggedSession,
} from '../src/client/sidebar/session-drag.ts';
import {
  forgetSessionTitle,
  rememberSessionTitle,
  sessionIsBusy,
  sessionListTitle,
  sessionStateLabel,
  sessionTitle,
} from '../src/client/sidebar/session-title.ts';
import { useWorkspaceCollapsed } from '../src/client/sidebar/workspace-collapse.ts';
import {
  groupSessionsByWorkspace,
  groupTopLevelPanes,
  normalizeCwdKey,
} from '../src/client/sidebar/workspace-grouping.ts';
import { assignWorkspaceTones, workspaceToneByIndex } from '../src/client/sidebar/workspace-tone.ts';
import {
  activeTheme,
  applyRegisteredThemeClasses,
  applyTheme,
  initTheme,
  REGISTERED_THEME_STORAGE_KEY,
  resolveTheme,
  setRegisteredTheme,
  setThemePreference,
  storedRegisteredThemeId,
  storedThemePreference,
  subscribeTheme,
  systemTheme,
  THEME_STORAGE_KEY,
} from '../src/client/theme/index.ts';
import { fcParams } from './setup-fc.ts';

const GLOBAL_KEYS = [
  'window',
  'document',
  'navigator',
  'location',
  'history',
  'localStorage',
  'MutationObserver',
  'CustomEvent',
  'Event',
  'InputEvent',
  'FocusEvent',
  'HTMLElement',
  'HTMLInputElement',
  'HTMLTextAreaElement',
  'Element',
  'Node',
  'CSS',
  'IS_REACT_ACT_ENVIRONMENT',
] as const;

async function withDom(
  fn: (win: Window) => Promise<void> | void,
  url = 'http://example.com/',
): Promise<void> {
  const prev: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of GLOBAL_KEYS) {
    prev[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  }
  const win = new Window({ url, width: 1280, height: 800 });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    location: win.location,
    history: win.history,
    localStorage: win.localStorage,
    MutationObserver: win.MutationObserver,
    CustomEvent: win.CustomEvent,
    Event: win.Event,
    InputEvent: win.InputEvent,
    FocusEvent: win.FocusEvent,
    HTMLElement: win.HTMLElement,
    HTMLInputElement: win.HTMLInputElement,
    HTMLTextAreaElement: win.HTMLTextAreaElement,
    Element: win.Element,
    Node: win.Node,
    CSS: { escape: (s: string) => s.replace(/([^a-zA-Z0-9_-])/g, '\\$1') },
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  try {
    await fn(win);
  } finally {
    await win.close();
    for (const key of GLOBAL_KEYS) {
      const desc = prev[key];
      if (desc === undefined) delete (globalThis as Record<string, unknown>)[key];
      else Object.defineProperty(globalThis, key, desc);
    }
  }
}

type SessionOverrides = { [K in keyof Session]?: Session[K] | undefined };

function makeSession(overrides: SessionOverrides = {}): Session {
  const defined: Partial<Session> = {};
  for (const [key, value] of Object.entries(overrides)) {
    if (value !== undefined) (defined as Record<string, unknown>)[key] = value;
  }
  return {
    id: 'ses_1',
    workspaceId: 'ws_1',
    adapterId: 'demo',
    parentSessionId: null,
    nativeId: null,
    forkFrom: null,
    cwd: '/workspace',
    state: 'idle',
    seen: false,
    createdAt: 100,
    updatedAt: 200,
    lastSeq: 0,
    pendingAttention: [],
    generation: 0,
    preAuthorized: false,
    onNoAnswer: 'deny',
    preAuthorize: null,
    commands: [],
    availableModes: [{ id: 'default', name: 'Default' }],
    availableEfforts: [{ id: 'high', name: 'High' }],
    ...defined,
  };
}

test('client/lib pure helpers: context-usage, form-validation, path-format, live-values, quota, engines', async () => {
  // context-usage: inFlightTokens across block variants & readingFromUsage property
  assert.equal(estimateTokens(''), 0);
  assert.equal(estimateTokens('abcd'), 1);
  assert.equal(estimateTokens('hello world'), 3);
  const asst = (blocks: unknown[], id = 'm1'): Message =>
    ({ id, sessionId: 's1', role: 'assistant', seq: 1, at: 1, blocks }) as Message;
  assert.equal(inFlightTokens([]), 0);
  assert.equal(inFlightTokens([{ ...asst([]), role: 'user' } as Message]), 0);
  assert.equal(inFlightTokens([asst([{ type: 'text', text: 'abcd' }, { type: 'usage' }])]), 0);
  assert.equal(
    inFlightTokens([asst([{ type: 'usage' }, { type: 'text', text: 'abcd' }])]),
    1,
    'only the post-usage tail counts',
  );
  assert.equal(
    inFlightTokens([
      asst([
        { type: 'text', text: 'abcdefgh' },
        { type: 'thinking', text: 'abcd' },
        { type: 'tool_call', id: 't', name: 'read', status: 'pending' },
        { type: 'tool_call', id: 't2', name: 'read', status: 'pending', input: { a: 1 } },
        { type: 'notice' },
        { type: 'error' },
        { type: 'diff', path: 'a.ts' },
      ]),
    ]) > 3,
    true,
  );
  assert.deepEqual(readingFromUsage(undefined), {});
  await fc.assert(
    fc.property(
      fc.nat({ max: 200_000 }),
      fc.integer({ min: 1000, max: 200_000 }),
      (contextTokens, contextWindow) => {
        const r = readingFromUsage({ contextTokens, contextWindow } as never);
        assert.equal(r.tokens, contextTokens);
        assert.equal(r.contextWindow, contextWindow);
      },
    ),
    fcParams,
  );

  // form-validation
  assert.equal(validateRequiredText('   ', 'Name'), 'Name is required.');
  assert.equal(validateRequiredText('ok', 'Name'), null);
  assert.equal(validateGitBranchName('   ', { required: false }), null);
  assert.equal(validateGitBranchName('', { required: true }), 'Branch name is required.');
  assert.equal(validateGitBranchName('a b'), 'Branch name cannot contain spaces.');
  assert.equal(validateGitBranchName('-bad'), 'Branch name cannot start with "-" or start or end with "/".');
  assert.equal(validateGitBranchName('/bad'), 'Branch name cannot start with "-" or start or end with "/".');
  assert.equal(validateGitBranchName('a..b'), 'Branch name contains unsupported git reference characters.');
  assert.equal(
    validateGitBranchName('a.lock'),
    'Branch name cannot contain "//" or end with "." or ".lock".',
  );
  assert.equal(validateGitBranchName('feat/ok'), null);
  assert.equal(validateJsonInput(' ', 'object', 'Cfg'), 'Cfg is required.');
  assert.ok(validateJsonInput('{bad', 'object', 'Cfg')?.startsWith('Not valid JSON'));
  assert.equal(validateJsonInput('{}', 'array', 'Arr'), 'Arr must be a JSON array.');
  assert.equal(validateJsonInput('[]', 'object', 'Obj'), 'Obj must be a JSON object.');
  assert.equal(validateJsonInput('{"a":1}', 'object', 'Obj'), null);

  // path-format property invariant
  await fc.assert(
    fc.property(fc.string({ minLength: 1, maxLength: 80 }), fc.integer({ min: 10, max: 60 }), (p, maxLen) => {
      const out = formatMiddlePath(p, maxLen);
      assert.equal(typeof out, 'string');
      if (p.length <= maxLen) assert.equal(out, p);
    }),
    fcParams,
  );
  assert.equal(
    formatMiddlePath('a/b/very-long-directory/very-long-filename-here.ts', 24).includes('…'),
    true,
  );
  assert.equal(formatMiddlePath('short.ts', 44), 'short.ts');
  assert.equal(
    formatMiddlePath('root/only-one-extremely-long-segment-name-exceeding-limit.ts', 20).includes('…'),
    true,
  );

  // live-values: all fallbacks & adapter defaults
  assert.equal(displayModelName('provider/hy4-flash'), 'hy4-flash');
  assert.equal(displayModelName('plain-model'), 'plain-model');
  assert.equal(liveModelLabel(makeSession({ model: 'm1', activeModel: 'm2' })), 'm1');
  assert.equal(liveModelLabel(makeSession({ model: undefined, activeModel: 'm2' })), 'm2');
  assert.equal(liveModelLabel(undefined, 'Fallback'), 'Fallback');
  assert.equal(liveModelLabel(undefined), HARNESS_DEFAULT_LABEL);
  assert.equal(
    liveModeLabel(
      makeSession({
        permissionMode: 'ask',
        modeCurrent: 'code',
        availableModes: [{ id: 'ask', name: 'Ask' }],
      }),
    ),
    'Ask',
  );
  assert.equal(
    liveModeLabel(makeSession({ permissionMode: undefined, modeCurrent: 'raw', availableModes: [] })),
    'raw',
  );
  assert.equal(liveModeLabel(undefined, 'Custom'), 'Custom');
  assert.equal(liveModeLabel({ availableModes: [{ id: 'ask', name: 'Ask Now' }] }), 'Ask Now');
  assert.equal(liveModeLabel(undefined), HARNESS_DEFAULT_LABEL);
  assert.equal(
    liveEffortLabel(
      makeSession({ effort: 'high', activeEffort: 'low', availableEfforts: [{ id: 'high', name: 'High' }] }),
    ),
    'High',
  );
  assert.equal(
    liveEffortLabel(makeSession({ effort: undefined, activeEffort: 'med', availableEfforts: undefined })),
    'med',
  );
  assert.equal(liveEffortLabel(undefined), HARNESS_DEFAULT_LABEL);
  assert.equal(declaredDefaultMode(undefined), undefined);
  assert.equal(declaredDefaultMode([]), undefined);
  assert.equal(declaredDefaultMode([{ id: 'plan', name: 'Plan' }]), 'Plan');
  assert.equal(declaredDefaultMode([{ id: 'default' }]), 'default');

  // quota helpers & properties
  assert.equal(formatWindowDuration(0), '');
  assert.equal(formatWindowDuration(45), '45-second');
  assert.equal(formatWindowDuration(5400), '90-minute');
  assert.equal(formatWindowDuration(7200), '2-hour');
  assert.equal(formatWindowDuration(86_400 * 7), '7-day');
  assert.equal(quotaWindowKey({ limitType: 'req', windowSeconds: 60 } as QuotaWindow), 'req|60');
  assert.equal(applyQuotaEvent(undefined, {} as QuotaWindow), null);
  const w1: QuotaWindow = {
    limitType: 'five_hour',
    windowSeconds: 18_000,
    usedPercent: 25,
    status: 'allowed',
  };
  const merged = mergeQuotaWindows([
    w1,
    { limitType: 'five_hour', windowSeconds: 18_000, usedPercent: 80 } as QuotaWindow,
  ]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0]?.usedPercent, 80);
  assert.equal(quotaLabel({ limitType: 'five_hour' } as QuotaWindow), 'Five-hour');
  assert.equal(quotaLabel({ limitType: 'Gemini Models weekly' } as QuotaWindow), 'Gemini Models weekly');
  assert.equal(quotaLabel({ limitType: 'primary', windowSeconds: 18_000 } as QuotaWindow), '5-hour window');
  assert.equal(quotaLabel({ limitType: 'primary', windowSeconds: 0 } as QuotaWindow), 'Quota');
  assert.equal(quotaLabel({} as QuotaWindow), 'Quota');
  assert.equal(formatUsedPercent(82), '82%');
  assert.equal(formatUsedPercent(82.54), '82.5%');
  const now = 1_000_000;
  assert.equal(formatQuotaReset(undefined), '');
  assert.equal(formatQuotaReset(Number.NaN), '');
  assert.equal(formatQuotaReset(now - 1, now), 'Reset due');
  assert.equal(formatQuotaReset(now + 5_000, now), 'Resets in 5s');
  assert.equal(formatQuotaReset(now + 40 * 60_000, now), 'Resets in 40m');
  assert.equal(formatQuotaReset(now + (2 * 3600 + 5 * 60) * 1000, now), 'Resets in 2h 5m');
  assert.equal(formatQuotaReset(now + (4 * 86400 + 13 * 3600 + 15 * 60) * 1000, now), 'Resets in 4d 13h 15m');
  assert.equal(typeof formatQuotaReset(now + 1000), 'string');
  assert.equal(quotaDisabled({ disabled: true } as QuotaWindow), true);
  assert.equal(isShortQuotaWindow({ windowSeconds: 18_000 } as QuotaWindow), true);
  assert.equal(isShortQuotaWindow({ windowSeconds: 604_800 } as QuotaWindow), false);
  assert.equal(isShortQuotaWindow({} as QuotaWindow), false);
  assert.equal(quotaLevel({ disabled: true, usedPercent: 99 } as QuotaWindow), 'normal');
  assert.equal(quotaLevel({ usedPercent: 99 } as QuotaWindow), 'critical');
  assert.equal(quotaLevel({ usedPercent: 85 } as QuotaWindow), 'warning');
  assert.equal(quotaLevel({ usedPercent: 10, status: 'rejected' } as QuotaWindow), 'critical');
  assert.equal(quotaLevel({ usedPercent: 10, status: 'warning' } as QuotaWindow), 'warning');
  assert.equal(quotaLevel({} as QuotaWindow), 'normal');
  assert.equal(quotaFillClass('critical'), 'bg-destructive');
  assert.equal(quotaFillClass('warning'), 'bg-warning');
  assert.equal(quotaFillClass('normal'), 'bg-foreground/60');
  const unsorted = [
    { limitType: 'w', windowSeconds: 604_800, usedPercent: 1 },
    { limitType: 'n' },
    { limitType: 'd', windowSeconds: 300, disabled: true, usedPercent: 50 },
    { limitType: 'a', windowSeconds: 300, usedPercent: 20 },
    { limitType: 'b', windowSeconds: 300, usedPercent: 60 },
  ] as QuotaWindow[];
  assert.deepEqual(
    sortedQuota(unsorted).map((q) => q.limitType),
    ['b', 'a', 'd', 'w', 'n'],
  );

  // engines: csv (maxRows truncation line 41), diff (stripGitPrefix, \ No newline, empty add/remove), highlight (cache hit/evict, html var class), markdown (multi-section fence)
  const limitedCsv = createPapaCsvParser().parseRows('a,b\n1,2\n3,4\n', { maxRows: 1 });
  assert.equal(limitedCsv.length, 1);
  assert.equal(parseCsvRows('x,y\r\n1,2\r\n').length, 2);

  const parsedNoNl = diffEngine.parseUnifiedDiff(
    [
      '--- src/plain.ts',
      '+++ src/plain.ts',
      '@@ -1,2 +1,2 @@',
      '-old',
      '\\ No newline at end of file',
      '+new',
    ].join('\n'),
  );
  assert.equal(
    parsedNoNl.some((l) => l.kind === 'meta'),
    true,
  );
  assert.equal(
    diffEngine.computeLineDiff('', 'a\nb').every((l) => l.kind === 'add'),
    true,
  );
  assert.equal(
    diffEngine.computeLineDiff('a\nb', '').every((l) => l.kind === 'remove'),
    true,
  );

  const hl = createSpeedHighlightEngine();
  const toks1 = hl.tokenizeLine('const a = 1;', 'ts');
  const toks2 = hl.tokenizeLine('const a = 1;', 'ts');
  assert.equal(toks1, toks2);
  for (let i = 0; i < 8300; i += 1) {
    hl.tokenizeLine(`const line_${i} = ${i};`, 'ts');
  }
  assert.equal(hl.tokenizeLine('x'.repeat(600), 'ts').length > 0, true);
  assert.deepEqual(hl.tokenizeLine('', 'ts'), []);
  assert.deepEqual(hl.tokenizeLine('plain', 'plain'), [{ text: 'plain' }]);
  assert.equal(hl.classNameFor(undefined), '');
  assert.equal(hl.classNameFor('var', 'xml'), 'text-code-tag');
  assert.equal(hl.classNameFor('kwd', 'ts').length > 0, true);

  // diff engine: bounded result cache (hit + eviction), git headers, a/ b/ prefixes
  for (let i = 0; i < 40; i += 1) {
    const text = `diff --git a/f${i}.ts b/f${i}.ts\n--- a/f${i}.ts\n+++ b/f${i}.ts\n@@ -1 +1 @@\n-a${i}\n+b${i}\n`;
    assert.equal(diffEngine.parseGitPatches(text).length, 1);
  }
  const dupText = 'diff --git a/z.ts b/z.ts\n--- a/z.ts\n+++ b/z.ts\n@@ -1 +1 @@\n-a\n+b\n';
  assert.equal(diffEngine.parseGitPatches(dupText), diffEngine.parseGitPatches(dupText));
  assert.equal(diffEngine.parseGitPatches('--- x\n+++ y\n@@ -1 +1 @@\n-a\n+b\n').length, 1);
  assert.equal(diffEngine.parseGitPatches('diff --git garbage\n').length, 1);
  assert.equal(diffEngine.parseUnifiedDiff('--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b').length > 0, true);
  assert.equal(hl.classNameFor('var', 'html'), 'text-code-tag');
  assert.equal(hl.classNameFor('var', 'json'), 'text-code-attribute');
  assert.equal(hl.classNameFor('class', 'html'), 'text-code-attribute');
  assert.ok(Array.isArray(tokenizeHighlightLine('let x = 1;', 'ts')));
  assert.ok(highlightEngine.resolveLanguage('index.ts'));

  const lexer = createMarkedLexer();
  const bigMd = [
    '# Title',
    '',
    '```ts',
    'const x = 1;',
    '',
    'const y = 2;',
    '```',
    '',
    'Paragraph '.repeat(400),
    '',
    '- list 1',
    '- list 2',
  ].join('\n');
  assert.ok(lexer.lex(bigMd).length >= 3);
});

test('client/attention, composer, files, git, sidebar, router pure logic & properties', async () => {
  // attention acceptance & capabilities & encoding
  assert.equal(isAccepted('accepted'), true);
  assert.equal(isAccepted('already_answered'), false);
  assert.equal(describeAcceptance('expired').ok, false);
  assert.equal(failureMessage('net err').headline, 'Could not send');
  assert.equal(alwaysAllowLabel('session'), 'Allow for this session');
  assert.equal(alwaysAllowLabel('project'), 'Allow for this project');
  assert.equal(alwaysAllowLabel('global'), 'Always allow');
  assert.equal(alwaysAllowLabel('none'), 'Always allow');
  for (const p of ['none', 'session', 'project', 'global'] as const) {
    assert.ok(persistenceExplanation(p).length > 5);
    assert.ok(PERSISTENCE_LABEL[p].length > 0);
  }
  const gUnknown = gatesFor(undefined);
  assert.equal(gUnknown.known, false);
  assert.equal(canOffer(gUnknown, 'approved'), true);
  const gUnstructured = gatesFor({
    structured: false,
    kinds: ['permission'],
    outcomes: ['approved'],
    persistence: 'session',
    policyBinding: false,
    policyIntercept: false,
  });
  assert.equal(gUnstructured.supportsKind('permission'), true);
  assert.equal(gUnstructured.supportsOutcome('approved'), true);
  assert.equal(gUnstructured.supportsOutcome('rejected'), false);
  assert.equal(gUnknown.supportsKind('plan'), true);
  assert.equal(canOffer(gUnstructured, 'approved'), false);

  const req: AttentionRequest = {
    id: 'att_1',
    sessionId: 'ses_9',
    kind: 'question',
    behaviour: 'turn-ending',
    canDefer: false,
    generation: 7,
    title: 'Q',
    createdAt: 1,
    options: [{ id: 'opt1', label: 'Allow once', kind: 'other' }],
    questions: [{ id: 'q1', prompt: 'Pick', options: [{ id: 'a', label: 'Alpha' }] }],
  };
  const intents: AnswerIntent[] = [
    { kind: 'option', optionId: 'opt1' },
    { kind: 'answers', values: { q1: ['a', 'extra'.repeat(20)] } },
    { kind: 'submitted', values: { ok: true } },
    { kind: 'approved' },
    { kind: 'rejected' },
    { kind: 'cancelled' },
    { kind: 'deferred' },
  ];
  for (const intent of intents) {
    const body = encodeIntent(req, intent);
    assert.equal(body.generation, 7);
    assert.equal(body.sessionId, 'ses_9');
    assert.ok(intentOutcome(intent).length > 0);
  }
  assert.equal(selectedBody(req, 'opt1').type, 'selected');
  assert.equal(answersBody(req, { q1: 'a' }).type, 'answers');
  assert.equal(submittedBody(req, { x: 1 }).type, 'submitted');
  assert.equal(approvedBody(req).type, 'approved');
  assert.equal(rejectedBody(req).type, 'rejected');
  assert.equal(cancelledBody(req).type, 'cancelled');
  assert.equal(deferredBody(req).type, 'deferred');

  const outcomes: AttentionOutcome[] = [
    { type: 'selected', optionId: 'opt1' },
    { type: 'answers', values: { q1: ['a'] } },
    { type: 'answers', values: {} },
    { type: 'submitted', values: { ok: 1 } },
    { type: 'approved' },
    { type: 'rejected' },
    { type: 'cancelled' },
    { type: 'timed_out' },
    { type: 'deferred' },
  ];
  for (const o of outcomes) {
    assert.ok(outcomeSummary(o, req).length > 0);
  }

  // composer completion logic arrows & token parsing
  assert.equal(isSessionMentionQuery('session:abc'), true);
  assert.equal(isSessionMentionQuery('ses_123'), true);
  assert.equal(sessionSearchTerm('session:foo'), 'foo');
  assert.equal(sessionSearchTerm('ses_1'), 'ses_1');
  assert.equal(findMentionMatch('hi @src/a', 9)?.query, 'src/a');
  assert.equal(findMentionMatch('hi @session:x', 13), null);
  assert.equal(findSessionMentionMatch('hi @session:x', 13)?.query, 'session:x');
  assert.equal(findSlashMatch('/help', true)?.query, 'help');
  assert.equal(parentDirOf('a/b/c.ts'), 'a/b');
  assert.equal(parentDirOf('c.ts'), '');

  const cmdProvider = createSlashCommandProviderLogic([
    { name: 'help', description: 'Show help', input: { hint: 'topic' } } as Command,
  ]);
  assert.equal(cmdProvider.keyOf({ name: 'help', description: '' } as Command), 'help');
  assert.equal(cmdProvider.emptyMessage(false), '');
  assert.equal(
    cmdProvider.shouldAcceptTabOrEnter?.({ name: 'help', description: '' } as Command, '/he'),
    true,
  );
  assert.equal(findSlashMatch('/help', false), null);
  assert.equal(findSlashMatch('/he lp', true), null);
  const slashMatch = { start: 0, end: 3, query: 'he' };
  assert.equal((await cmdProvider.loadItems(slashMatch)).length, 1);
  assert.equal((await cmdProvider.loadItems({ ...slashMatch, query: 'nomatch' })).length, 0);
  assert.equal(cmdProvider.apply({ name: 'x', description: '' } as Command, slashMatch, '/x').text, '/x');
  assert.equal(
    cmdProvider.apply(
      { name: 'help', description: '', input: { hint: 't' } } as Command,
      { start: 0, end: 3, query: 'he' },
      '/he',
    ).text,
    '/help ',
  );

  const fileProvider = createWorkspaceFileProviderLogic(
    { fsFiles: async () => ({ root: '/workspace', query: 'a', files: [], truncated: false }) },
    { cwd: '/workspace', workspaceId: 'ws_1' },
  );
  assert.equal(fileProvider.emptyMessage(true).includes('Searching'), true);
  assert.equal(fileProvider.emptyMessage(false).includes('No matching'), true);
  const fEntry = { name: 'a.ts', fullPath: '/workspace/a.ts', mentionPath: 'a.ts' } as FsFileEntry;
  assert.equal(fileProvider.keyOf(fEntry), '/workspace/a.ts');
  assert.equal(fileProvider.apply(fEntry, { start: 0, end: 2, query: 'a' }, '@a').text, '@a.ts ');
  const queries: string[] = [];
  const fileProvider2 = createWorkspaceFileProviderLogic(
    { fsFiles: async (p) => ({ root: '/workspace', query: p.q ?? '', files: [fEntry], truncated: false }) },
    { cwd: '/workspace', workspaceId: 'ws_1' },
    (q) => queries.push(q),
  );
  assert.equal((await fileProvider2.loadItems({ start: 0, end: 2, query: 'a' })).length, 1);
  assert.equal((await fileProvider2.loadItems({ start: 0, end: 1, query: '' })).length, 1);
  assert.deepEqual(queries, ['a', '']);
  assert.equal(fileProvider2.match('@a', 2)?.query, 'a');
  const noCwdProvider = createWorkspaceFileProviderLogic(
    { fsFiles: async () => ({ root: '/workspace', query: '', files: [], truncated: false }) },
    undefined,
  );
  assert.equal(noCwdProvider.match('@a', 2), null);
  assert.deepEqual(await noCwdProvider.loadItems({ start: 0, end: 2, query: 'a' }), []);
  assert.equal(fileProvider2.apply(fEntry, { start: 0, end: 2, query: 'a' }, '@a rest').text, '@a.ts rest');

  let selectedHitId = '';
  const sessProvider = createSessionMentionProviderLogic(
    async () => [{ sessionId: 'ses_1', adapterId: 'demo', title: 'Fix' }],
    {
      onSelect: (hit) => {
        selectedHitId = hit.sessionId;
      },
    },
  );
  assert.equal(sessProvider.emptyMessage(true).includes('Searching'), true);
  assert.equal(sessProvider.emptyMessage(false).includes('No matching'), true);
  sessProvider.onAccept?.({ sessionId: 'ses_1', adapterId: 'demo' }, { start: 0, end: 5, query: 'ses_1' });
  assert.equal(selectedHitId, 'ses_1');
  assert.equal(sessionMentionToken('   '), '@session:session');
  const builtRef = buildSessionPromptReference({
    sessionId: 'ses_1',
    adapterId: 'demo',
    snippets: [{ excerpt: 'code' }],
  });
  assert.ok(
    builtRef && isSessionPromptReference(builtRef) && sessionReferenceOf(builtRef)?.sessionId === 'ses_1',
  );
  assert.equal(sessionMentionSessionId('ses_42'), 'ses_42');
  assert.equal(findSessionMentionTokens('see @session:ses_42. and @ses_99')[1]?.sessionId, 'ses_99');
  assert.equal(
    parseSessionSearchHits({
      hits: [null, { sessionId: 'ses_1', snippets: [{ seq: 1, role: 'user', excerpt: 'hi' }, {}] }],
    }).length,
    1,
  );

  // files preview perf & registry-types
  assert.equal(splitTextLines('a\r\nb\n').length, 2);
  assert.equal(analyzeCodeText('x'.repeat(LARGE_FILE_CHAR_THRESHOLD + 1), ['x']).isLargeText, true);
  assert.equal(computeVirtualWindow({ totalLines: 0, scrollTop: 0, viewportHeight: 400 }).endIndex, 0);
  const scaled = computeVirtualWindow({
    totalLines: 1_000_000,
    scrollTop: MAX_SCROLL_HEIGHT_PX / 2,
    viewportHeight: 600,
  });
  assert.ok(scaled.scale < 1 && scaled.endIndex > scaled.startIndex);
  assert.ok(scrollTopForLine(10, { totalLines: 100, viewportHeight: 500 }) >= 0);
  assert.equal(sliceLineForDisplay('abcdef', false, 3).truncated, true);
  assert.equal(findMatchingLines(['a', 'a', 'a'], 'a', 2).capped, true);
  assert.equal(isJsonFilename('a.JSON'), true);
  assert.equal(tryFormatJson('x'.repeat(MAX_JSON_FORMAT_INPUT_CHARS + 1)).ok, false);
  assert.equal(tryFormatJson('bad').ok, false);
  assert.equal(tryFormatJson(`[${'[1],'.repeat(370_000)}[1]]`).ok, false);
  assert.equal(findMatchingLines(['a', 'b'], 'zzz').lineNumbers.length, 0);
  assert.equal(tryFormatJson('["a"]').ok, true);
  assert.equal(clampMentionSnippet('abcdef', 3).includes('truncated'), true);

  const reg = createFilePreviewRegistry(Object.values(defaultFilePreviewSpecs), unsupportedFilePreviewSpec);
  assert.equal(reg.resolve({ path: 'a.pdf', name: 'a.pdf', fileKind: 'pdf' }).id, 'pdf');
  for (const [kind, id] of [
    ['image', 'image'],
    ['text', 'text'],
    ['csv', 'csv'],
    ['markdown', 'markdown'],
    ['audio', 'media'],
  ] as const) {
    assert.equal(reg.resolve({ path: `a.${kind}`, name: `a.${kind}`, fileKind: kind }).id, id);
  }
  assert.equal(reg.resolve({ path: 'a.mp4', name: 'a.mp4', fileKind: 'video' }).id, 'media');
  assert.equal(reg.resolve({ path: 'a.bin', name: 'a.bin', fileKind: 'binary' }).id, 'unsupported');
  assert.equal(formatFileSize(undefined, { empty: '—', preciseKb: true }) ?? '—', '—');
  assert.equal(formatMtime(undefined), '');
  assert.ok(formatMtime(1_700_000_000_000).length > 0);
  assert.equal(kindLabel('binary'), 'Binary');

  // git-panel-view
  const rows: GitPanelFileRow[] = [
    { path: 'src/a.ts', status: 'A', additions: 5, deletions: 0, binary: false, untracked: false },
    { path: 'b.ts', status: 'M', additions: 1, deletions: 2, binary: true, untracked: false },
    { path: 'c.ts', status: 'M', additions: 0, deletions: 0, binary: false, untracked: true },
    { path: 'd.ts', status: 'D', additions: 0, deletions: 1, binary: false, untracked: false },
    { path: 'e.ts', status: 'R', additions: 0, deletions: 0, binary: false, untracked: false },
    { path: 'f.ts', status: 'C', additions: 0, deletions: 0, binary: false, untracked: false },
    { path: 'g.ts', status: 'U', additions: 0, deletions: 0, binary: false, untracked: false },
    {
      path: 'h.ts',
      status: 'M',
      additions: 0,
      deletions: 0,
      binary: false,
      untracked: false,
      hiddenBy: '.gitignore',
    },
    { path: 'plain.ts', status: 'M', additions: 0, deletions: 0, binary: false, untracked: false },
    { path: 'i.ts', status: 'X' as never, additions: 0, deletions: 0, binary: false, untracked: false },
  ];
  assert.equal(gitPanelSummary(rows).files, rows.length);
  for (const r of rows) {
    const b = gitPanelFileBadge(r);
    assert.ok(gitToneBadgeVariant(b.tone).length > 0);
  }
  assert.equal(groupGitPanelFiles(rows).length > 0, true);
  assert.equal(gitFileName('a/b.ts'), 'b.ts');
  assert.equal(gitShortPath('a/b/c/d.ts'), 'c/d.ts');
  assert.equal(commitDateLabel('2026-01-02T00:00:00Z'), '2026-01-02');
  assert.equal(
    gitCommitMeta({ sha: '1', shortSha: '1', subject: 's', author: 'A', date: '2026-01-02T00:00:00Z' }),
    'A · 2026-01-02',
  );
  for (const st of ['binary', 'vetoed', 'over-cap', 'empty', 'error', 'ok', 'other'] as const) {
    assert.equal(
      typeof gitPanelPatchNote({ path: 'a.ts', state: st as never, reason: 'oops' } as never),
      'string',
    );
  }

  // sidebar: workspace-grouping, workspace-tone, session-drag
  assert.equal(normalizeCwdKey('/workspace/'), '/workspace');
  const ws: Workspace = { id: 'ws_1', name: 'Main', createdAt: 1 };
  const s1 = makeSession({ id: 'ses_1', title: 'Alpha', cwd: '/workspace/a' });
  const s2 = makeSession({ id: 'ses_2', title: 'Beta', cwd: '/workspace/b' });
  assert.equal(groupSessionsByWorkspace([s1, s2], [ws], '', false)[0]?.hasMultipleFolders, true);
  const pane: Pane = { id: 'p1', name: 'Split', sessionIds: ['ses_1', 'missing'], createdAt: 1 };
  assert.equal(groupTopLevelPanes([pane], [s1], [ws], 'alpha').length, 1);
  assert.equal(groupTopLevelPanes([pane], [s1], [ws], 'zzz').length, 0);
  const tones = assignWorkspaceTones(
    Array.from({ length: 8 }, (_, i) => ({ id: `w_${i}`, name: `W${i}`, createdAt: i })),
  );
  assert.equal(tones.size, 8);
  assert.equal(workspaceToneByIndex(-1).index, 5);

  const dtMap = new Map<string, string>();
  const dtDouble: {
    effectAllowed: string;
    types: string[];
    setData(k: string, v: string): void;
    getData(k: string): string;
  } = {
    effectAllowed: '',
    types: [] as string[],
    setData(k: string, v: string) {
      dtMap.set(k, v);
      this.types = [...dtMap.keys()];
    },
    getData(k: string) {
      return dtMap.get(k) ?? '';
    },
  };
  const dt = dtDouble as unknown as DataTransfer;
  writeDraggedSession(dt, { sessionId: 'ses_1', sourceWorkspaceId: 'ws_1' });
  assert.equal(hasDraggedSessionType(dt), true);
  assert.equal(hasDraggedSessionType(null), false);
  assert.equal(readDraggedSession(dt)?.sessionId, 'ses_1');
  assert.equal(readDraggedSession(null), null);
  dtMap.set(SESSION_DRAG_MIME, '{bad');
  assert.equal(readDraggedSession(dt), null);
  dtMap.set(SESSION_DRAG_MIME, '{"x":1}');
  assert.equal(readDraggedSession(dt), null);

  // route.ts: plugin overlay pages, bad percent encoding, legacy query, canonicalHref
  const regStop = overlayPageExtensionPoint.contribute({
    pluginId: 'plug-r',
    priority: 1,
    spec: {
      id: 'plug-view',
      path: '/plug-view',
      aliases: ['/pv'],
      title: 'Plug',
      nav: { label: 'Plug', icon: 'info' },
    } as never,
  });
  registerPageRoute({ id: 'custom-p', path: '/custom-p', aliases: ['/cp'] });
  const parsedPlug = parseRoute('/pv');
  assert.deepEqual(parsedPlug, { kind: 'page', pageId: 'plug-view' });
  assert.equal(isOverlayPageRoute(parsedPlug), true);
  assert.equal(isOverlayPageRoute({ kind: 'home' }), false);
  assert.equal(pageIdOfRoute({ kind: 'gallery' }), 'gallery');
  assert.equal(routeHref({ kind: 'page', pageId: 'custom-p' }), '/custom-p');
  assert.equal(routeHref({ kind: 'session', sessionId: 's1' }), '/session/s1');
  assert.equal(routeHref({ kind: 'pane', paneId: 'p1' }), '/pane/p1');
  assert.equal(routeHref({ kind: 'home' }), '/');
  assert.equal(parseRoute('/%E0%A4%A').kind, 'home');
  assert.equal(preservedSearch('?session=s1&safeMode=1'), '?safeMode=1');
  assert.equal(canonicalHref('/session/s1', '', ''), null);
  assert.equal(canonicalHref('/', '?session=s1&safeMode=1', '#h'), '/session/s1?safeMode=1#h');
  assert.equal(canonicalHref('/unknown-plugin', '', ''), null);
  regStop();

  // plugin-settings-schema & sessionStateLabel
  assert.equal(
    schemaEntriesOf({ settingsSchema: { properties: { k: { type: 'string' } } } } as never).length,
    1,
  );
  assert.equal(schemaEntriesFrom(null).length, 0);
  for (const st of [
    'starting',
    'idle',
    'working',
    'blocked',
    'done',
    'cancelled',
    'exited',
    'errored',
    'unknown',
  ] as const) {
    assert.ok(sessionStateLabel(st).length > 0);
  }
  assert.equal(sessionIsBusy('starting'), true);
  assert.equal(sessionIsBusy('idle'), false);

  // shell-signals & composer-mention & mention-anchor SSR
  let gotSearch = 0;
  const unSig = focusSearchSignal.subscribe(() => {
    gotSearch += 1;
  });
  focusSearchSignal.emit();
  unSig();
  paneSwipeModeSignal.emit();
  assert.equal(gotSearch, 1);
  for (const sig of [openFileSignal, openGitDiffSignal]) {
    assert.equal(sig.consumePending('s1'), null);
    sig.request({ sessionId: 's1', path: 'a.ts' });
    assert.equal(sig.consumePending('other'), null);
    assert.equal(sig.consumePending('s1')?.path, 'a.ts');
    assert.equal(sig.consumePending('s1'), null);
  }

  const queuedRef: PromptReference = {
    id: 'f1',
    kind: 'file',
    name: 'queued.ts',
    detail: 'queued.ts',
    path: 'queued.ts',
    token: '@queued.ts',
    serialized: '@queued.ts',
  };
  mentionInComposer(queuedRef);
  mentionInComposer('plain text');
  mentionInComposer({ ...queuedRef, name: '  ' });
  assert.equal(takePendingMentions().length, 2);
  assert.equal(takePendingMentions().length, 0);
  let mentioned = 0;
  const unMention = subscribeMentions(() => {
    mentioned += 1;
  });
  mentionInComposer(queuedRef);
  unMention();
  assert.equal(mentioned, 1);
  assert.equal(takePendingMentions().length, 1);

  assert.ok(clampFloatingAnchor({ top: 10, bottom: 20, left: 30 }).left >= 0);

  // schema check: compareSessionsByNewest property
  await fc.assert(
    fc.property(fc.nat(), fc.nat(), (a, b) => {
      const cmp = compareSessionsByNewest(makeSession({ updatedAt: a }), makeSession({ updatedAt: b }));
      assert.equal(Math.sign(cmp), Math.sign(b - a));
    }),
    fcParams,
  );
});

test('client/lib DOM-dependent modules: theme, pwa, sidebar persistence, prompt-drafts, event-hub, store & plugin bootstrap', async () => {
  await withDom(async (win) => {
    const { createRoot } = await import('react-dom/client');

    // Viewport helpers inside happy-dom
    assert.equal(typeof WIDE_VIEWPORT_WIDTH, 'number');
    assert.equal(typeof SIDEBAR_WIDE_INSPECTOR_MIN_WIDTH, 'number');
    assert.equal(typeof INSPECTOR_SPLIT_MIN_WIDTH, 'number');
    assert.equal(isWideViewport(), true);
    assert.equal(canShowSidebarAndWideInspector(), true);
    assert.equal(isDesktopViewportWidth(), true);

    // Mention anchor with visualViewport & bounds clamping
    Object.defineProperty(win, 'visualViewport', {
      configurable: true,
      value: { offsetLeft: 10, offsetTop: 5, width: 320, height: 480 },
    });
    const flipped = clampFloatingAnchor(
      { top: 440, bottom: 470, left: 500 },
      { bounds: { top: 20, bottom: 460, left: 20, right: 300 } },
    );
    assert.ok(flipped.top < 440 && flipped.left <= 300);

    // Theme helpers + registered theme + media query change
    const unRegTheme = registerTheme({ id: 'sepia', name: 'Sepia', className: 'theme-sepia' });
    const mediaListeners: Array<() => void> = [];
    Object.defineProperty(win, 'matchMedia', {
      configurable: true,
      value: () => ({
        matches: false,
        addEventListener: (_t: string, fn: () => void) => mediaListeners.push(fn),
      }),
    });
    win.localStorage.removeItem(THEME_STORAGE_KEY);
    initTheme();
    for (const fn of mediaListeners) fn(); // follows the OS while no explicit choice
    win.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    for (const fn of mediaListeners) fn(); // explicit choice wins
    win.localStorage.setItem(THEME_STORAGE_KEY, 'light');
    win.localStorage.setItem(REGISTERED_THEME_STORAGE_KEY, 'sepia');
    let themeChanges = 0;
    const unSubTheme = subscribeTheme(() => {
      themeChanges += 1;
    });
    initTheme();
    assert.equal(storedThemePreference(), 'light');
    assert.equal(storedRegisteredThemeId(), 'sepia');
    assert.equal(activeTheme(), 'light');
    setThemePreference('dark');
    assert.equal(resolveTheme(null, systemTheme()), systemTheme());
    setThemePreference('system');
    setRegisteredTheme(null);
    applyTheme('dark');
    applyRegisteredThemeClasses('sepia');
    win.dispatchEvent(new win.Event('change'));
    await Promise.resolve();
    unSubTheme();
    assert.ok(themeChanges >= 0);
    unRegTheme();

    // Prompt drafts + session titles persistence & truncation
    win.localStorage.setItem(
      'dirijen:session-drafts',
      JSON.stringify({
        bad_arr: [],
        bad_empty: { text: '', references: [] },
        ok_1: { text: 'hello', references: [{ id: 'r1' }], updatedAt: 5 },
      }),
    );
    assert.equal(readCachedDraft('ok_1').text, 'hello');
    assert.equal(readCachedDraft('missing').text, '');
    for (let i = 0; i < 105; i += 1) {
      writeCachedDraft(`s_${i}`, `text ${i}`, [], i + 1);
    }
    writeCachedDraft('s_1', '', []);
    clearCachedDraft('s_2');
    let loadedPrompt = '';
    const unLoad = subscribeComposerPromptLoad((t) => {
      loadedPrompt = t;
    });
    loadPromptInComposer('   ');
    loadPromptInComposer('run tests');
    unLoad();
    assert.equal(loadedPrompt, 'run tests');

    win.localStorage.setItem(
      'dirijen:session-titles:v1',
      JSON.stringify({ s_cached: 'Cached Title', bad: 123 }),
    );
    // Fresh module instance so its lazy storage hydration runs against this DOM.
    const freshTitleSpec: string = '../src/client/sidebar/session-title.ts?fresh-storage';
    const T = (await import(freshTitleSpec)) as typeof import('../src/client/sidebar/session-title.ts');
    assert.equal(T.cachedSessionTitle('s_cached'), 'Cached Title');
    assert.equal(T.cachedSessionTitle('bad'), undefined);
    T.rememberSessionTitle('s_99', 'Ninety Nine');
    T.rememberSessionTitle('s_99', 'Ninety Nine');
    T.rememberSessionTitle('s_99', '   ');
    T.forgetSessionTitle('s_missing');
    const userMsg = (text: string, sessionId = 's_derived'): Message =>
      ({ id: 'm1', sessionId, role: 'user', seq: 1, at: 1, blocks: [{ type: 'text', text }] }) as Message;
    assert.equal(T.sessionTitle(makeSession({ id: 's_t', title: ' Named ' }), []), 'Named');
    assert.equal(
      T.sessionTitle(makeSession({ id: 's_derived', title: undefined }), [userMsg('Inspect auth flow')]),
      'Inspect auth flow',
    );
    assert.equal(
      T.sessionTitle(makeSession({ id: 's_derived2', title: undefined }), [
        userMsg('skip other session', 'other'),
        { ...userMsg('assistant text', 's_derived2'), role: 'assistant' } as Message,
        {
          ...userMsg('', 's_derived2'),
          blocks: [
            { type: 'thinking', text: 'x' },
            { type: 'text', text: '   ' },
          ],
        } as Message,
      ]),
      'Untitled conversation',
    );
    assert.equal(T.sessionListTitle(makeSession({ id: 's_derived', title: undefined })), 'Inspect auth flow');
    assert.equal(
      T.sessionListTitle(makeSession({ id: 'unknown_s', title: undefined })),
      'Untitled conversation',
    );
    assert.equal(T.sessionListTitle(makeSession({ title: ' Hello ' })), 'Hello');
    for (const st of [
      'starting',
      'idle',
      'working',
      'blocked',
      'done',
      'cancelled',
      'exited',
      'errored',
      'unknown',
    ] as const) {
      assert.ok(T.sessionStateLabel(st).length > 0);
    }
    assert.equal(T.sessionIsBusy('working'), true);
    assert.equal(T.sessionIsBusy('idle'), false);
    T.forgetSessionTitle('s_99');
    rememberSessionTitle('s_99', 'Ninety Nine');
    assert.equal(
      sessionTitle(makeSession({ id: 's_derived', title: undefined }), [
        {
          id: 'm1',
          sessionId: 's_derived',
          role: 'user',
          seq: 1,
          at: 1,
          blocks: [{ type: 'text', text: 'Inspect auth flow' }],
        } as Message,
      ]),
      'Inspect auth flow',
    );
    assert.equal(sessionListTitle(makeSession({ id: 's_derived', title: undefined })), 'Inspect auth flow');
    assert.equal(sessionTitle(makeSession({ id: 's_none', title: undefined }), []), 'Untitled conversation');
    forgetSessionTitle('s_99');

    // React components using SessionsStore hooks + useEventStatus + useWorkspaceCollapsed
    win.localStorage.setItem('dirijen:collapsed-workspaces:v1', JSON.stringify(['ws_seed', '', 7]));
    const store = new SessionsStore();
    store.setAll([makeSession({ id: 's_a', updatedAt: 10 }), makeSession({ id: 's_b', updatedAt: 5 })]);
    assert.equal(store.getListSnapshot().length, 2);
    const unSubList = store.subscribe(() => {});
    const unSubAny = store.subscribeAnySession(() => {});
    const listeners: Array<(item: StreamItem) => void> = [];
    let openCb: (() => void) | undefined;
    let errCb: ((err: unknown, attempt: number) => void) | undefined;
    const hub = createEventHub({
      events(opts) {
        const handlers = opts ?? {};
        if (handlers.onItem) listeners.push(handlers.onItem);
        openCb = handlers.onOpen;
        errCb = handlers.onError;
        return { close() {}, lastSeq: 0, closed: false };
      },
    });
    const hostDiv = win.document.createElement('div');
    win.document.body.appendChild(hostDiv);
    let setWsCollapsed: ((v: boolean) => void) | undefined;
    // biome-ignore lint/correctness/noComponentHookFactories: single-use test component closing over fixtures
    function Harness() {
      const one = useSession(store, 's_a');
      const none = useSession(store, undefined);
      const list = useSessionList(store);
      const ids = useSessionIds(store);
      const ev = useEventStatus(hub);
      const [collapsed, setCollapsed] = useWorkspaceCollapsed('ws_test');
      setWsCollapsed = setCollapsed;
      return React.createElement(
        'div',
        null,
        `${one?.id}:${none?.id ?? 'none'}:${list.length}:${ids.length}:${ev.connected}:${ev.lastSeq}:${collapsed}`,
      );
    }
    const root = createRoot(hostDiv as unknown as Element);
    act(() => {
      root.render(React.createElement(Harness));
    });
    assert.ok(hostDiv.textContent?.includes('s_a:none:2:2:false:0:false'));
    act(() => {
      openCb?.();
      for (let i = 1; i <= 305; i += 1) {
        listeners[0]?.({ stream: 'runtime', seq: i, event: { type: 'heartbeat' } } as never);
      }
      errCb?.(new Error('dropped'), 1);
      setWsCollapsed?.(true);
    });
    assert.equal(hub.recent().length, 300);
    assert.equal(hub.status().error, 'dropped');
    act(() => {
      setWsCollapsed?.(false);
    });
    unSubList();
    unSubAny();
    const hubUnsub = hub.subscribe(() => {});
    hubUnsub();
    const hubStatusUnsub = hub.observeStatus(() => {});
    hubStatusUnsub();
    hub.close();
    // Server snapshots of the external-store hooks render without a DOM subscription
    // biome-ignore lint/correctness/noComponentHookFactories: single-use test component closing over fixtures
    function Ssr() {
      const hub2 = createEventHub({ events: () => ({ close() {}, lastSeq: 0, closed: false }) });
      const s = useSession(store, 's_a');
      const n = useSession(store, undefined);
      const l = useSessionList(store);
      const i = useSessionIds(store);
      const e = useEventStatus(hub2);
      const [c] = useWorkspaceCollapsed('ws_seed');
      return React.createElement(
        'i',
        null,
        `${s?.id ?? 'ssr-none'}:${n}:${l.length}:${i.length}:${e.connected}:${c}`,
      );
    }
    assert.ok(renderToString(React.createElement(Ssr)).includes('ssr-none:undefined:2:2:false:true'));
    act(() => {
      root.unmount();
    });

    // PWA registration lifecycle: non-production skip, then production with fake serviceWorker
    registerServiceWorker();
    const swListeners = new Map<string, Set<() => void>>();
    let updates = 0;
    Object.defineProperty(win.navigator, 'serviceWorker', {
      configurable: true,
      value: {
        controller: null,
        addEventListener(type: string, fn: () => void) {
          let set = swListeners.get(type);
          if (!set) {
            set = new Set();
            swListeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener(type: string, fn: () => void) {
          swListeners.get(type)?.delete(fn);
        },
        async register() {
          return {
            async update() {
              updates += 1;
            },
          };
        },
      },
    });
    const prevEnv = process.env['NODE_ENV'];
    process.env['NODE_ENV'] = 'production';
    Object.defineProperty(win.location, 'reload', { configurable: true, value: () => {} });
    Object.defineProperty(win.document, 'readyState', { configurable: true, value: 'complete' });
    try {
      registerServiceWorker();
      await Promise.resolve();
      await Promise.resolve();
      const guard = win.document.createElement('textarea');
      guard.value = 'unsaved draft';
      win.document.body.appendChild(guard);
      guard.focus();
      for (const fn of swListeners.get('controllerchange') ?? []) {
        fn(); // initial adopt
        fn(); // blocked by unsaved input
        guard.value = '';
        fn(); // reload
        fn(); // already reloading
      }
      win.dispatchEvent(new win.Event('focus'));
      win.document.dispatchEvent(new win.Event('visibilitychange'));
      assert.ok(updates >= 1);
      disposePwa();
      disposePwa();
      // Registration before `load` waits for the load event and is torn down by dispose
      Object.defineProperty(win.document, 'readyState', { configurable: true, value: 'loading' });
      registerServiceWorker();
      registerServiceWorker();
      disposePwa();
    } finally {
      if (prevEnv === undefined) delete process.env['NODE_ENV'];
      else process.env['NODE_ENV'] = prevEnv;
    }

    // Plugins host globals + bootstrap + lifecycle sync
    ensureHostGlobals();
    const hostGlobal = (win as unknown as { __DIRIJEN_HOST__: { resolve: (s: string) => unknown } })
      .__DIRIJEN_HOST__;
    assert.ok(hostGlobal.resolve('react'));
    assert.equal(hostGlobal.resolve('nonexistent'), null);
    const devRuntime = hostGlobal.resolve('react/jsx-dev-runtime') as {
      jsxDEV: (t: string, p: unknown, k: unknown, s?: boolean) => unknown;
    };
    assert.ok(devRuntime.jsxDEV('b', { children: 'x' }, undefined));
    assert.ok(devRuntime.jsxDEV('b', { children: ['x', 'y'] }, undefined, true));
    ensureHostGlobals();

    // Create a temp blob data-URL module or inline data: module URL to exercise clientUrl activation + cleanup
    const plugHandlers = new Set<(item: StreamItem) => void>();
    let failBootstrap = false;
    const mockClient = {
      async pluginBootstrap() {
        if (failBootstrap) throw new Error('boot fail');
        return {
          safeMode: false,
          plugins: [
            {
              id: 'p_live',
              layer: 'user',
              rev: '1',
              stylesUrl: 'http://example.com/p.css',
              clientUrl: 'data:text/javascript,export function activate(){ return () => {}; }',
              capabilities: ['ui:slots'],
              grantedCaps: ['ui:slots'],
              settings: { a: 1 },
            },
          ],
        };
      },
      async list() {
        return { plugins: [] };
      },
      async disable() {},
    } as never;
    const sdkFactory = (id: string): ClientPluginSdk =>
      createClientPluginSdk({ pluginId: id, displayAdapter: {} as never });
    assert.equal(isBrowserSafeMode(), false);
    const stopSync = startPluginLifecycleSync({
      client: mockClient,
      sdkFactory,
      events: {
        subscribe(fn) {
          plugHandlers.add(fn);
          return () => plugHandlers.delete(fn);
        },
      },
    });
    const res1 = await bootstrapPlugins({ client: mockClient, sdkFactory });
    assert.equal(res1[0]?.ok, true);
    disposeAllPluginClients();
    await bootstrapPlugins({ client: mockClient, sdkFactory });
    for (const fn of plugHandlers) {
      fn({
        stream: 'plugin',
        pluginId: 'p_live',
        seq: 1,
        event: { type: 'plugin.lifecycle', data: { action: 'reloaded', pluginId: 'p_live' } },
      } as never);
      fn({
        stream: 'plugin',
        pluginId: 'p_live',
        seq: 2,
        event: { type: 'plugin.lifecycle', data: { action: 'disabled', pluginId: 'p_live' } },
      } as never);
    }
    await new Promise((r) => setTimeout(r, 20));
    failBootstrap = true;
    const errRes = await bootstrapPlugins({ client: mockClient, sdkFactory });
    assert.equal(errRes[0]?.ok, false);
    disposeAllPluginClients();
    disposePluginClient('p_live');
    stopSync();

    // Failing activations (Error and non-Error rejections) and the global disable handler
    const badClient = {
      async pluginBootstrap() {
        return {
          safeMode: false,
          plugins: [
            { id: 'p_err', layer: 'user', clientUrl: 'data:text/javascript,throw new Error("boom")' },
            { id: 'p_str', layer: 'user', clientUrl: 'data:text/javascript,throw "plain"' },
            {
              id: 'p_none',
              layer: 'user',
              clientUrl: 'data:text/javascript,export const x = 1;',
              capabilities: [],
            },
          ],
        };
      },
      async list() {
        return {
          plugins: [
            { id: 'p_err', capabilities: ['ui:slots'] },
            { id: 'p_none', grantedCaps: [] },
          ],
        };
      },
      async disable(id: string) {
        disabledIds.push(id);
      },
    } as never;
    const disabledIds: string[] = [];
    const badRes = await bootstrapPlugins({ client: badClient, sdkFactory, safeMode: true });
    assert.equal(badRes.length, 0);
    const badRes2 = await bootstrapPlugins({ client: badClient, sdkFactory });
    assert.equal(badRes2.filter((r) => !r.ok).length, 2);
    assert.equal(typeof badRes2.find((r) => r.id === 'p_str')?.error, 'string');
    const recoveryHost = win.document.createElement('div');
    win.document.body.appendChild(recoveryHost);
    const recoveryRoot = createRoot(recoveryHost as unknown as Element);
    act(() => {
      recoveryRoot.render(React.createElement(PluginRecoveryCard, { pluginId: 'p_err', errorMessage: 'x' }));
    });
    const disableBtn = recoveryHost.querySelector('button');
    assert.ok(disableBtn);
    await act(async () => {
      disableBtn.click();
    });
    assert.deepEqual(disabledIds, ['p_err']);
    act(() => {
      recoveryRoot.unmount();
    });
    disposeAllPluginClients();
  });
});
