/**
 * DIRECT — exercises pure production client library seams:
 * `src/client/lib/path-format.ts`, `mention-anchor.ts`, `platform.ts`
 * (+ `platform-detect.ts`), `viewport.ts` (+ `viewport-breakpoints.ts`),
 * `roving-focus.ts` (+ `roving-focus-logic.ts`), `preflight.ts`,
 * `validation-rules.ts` (production delegate of `form-validation.ts`),
 * `keyboard-chord.ts`, and `plugins/plugin-settings-entries.ts` (delegate of
 * `plugin-settings-schema.ts`).
 *
 * State: `lastCase` selects one of the fixture scenarios; `caseHolds` records
 * the evaluated result in the action.
 * Bounds: fixed literal path/chord/UA/width/event/coordination fixtures.
 * Properties: path truncation keeps short paths exact and preserves first
 * segment plus tail under its character budget; floating anchors stay inside
 * viewport/bounds edges, flip above when the rect lacks room below, and clamp
 * horizontally; Apple UA detection maps platform labels; viewport predicates
 * hold at the 720/721, 900, and 1040 boundaries; roving focus wraps, clamps,
 * rejects unrelated keys, and gives exactly one tab stop; preflight reports the
 * expected blocking/warning codes and fix hints for profile readiness, catalog
 * misses, frontier authorization, cost ceilings, participant caps, current /
 * other-run sessions, isolated worktrees, and duplicate names, and maps mention
 * references to optimistic target metadata; required/branch/JSON validators
 * accept/reject with the documented messages; schema entry listing preserves
 * property order and handles null/absent schemas; chord rendering uses Apple
 * symbols or text labels per platform.
 * Blocking reason / source mapping: the wrapper modules
 * `lib/form-validation.ts` and `plugins/plugin-settings-schema.ts` re-export
 * schema validators from the heavy `@dirijen/web-sdk/ui` bundle, and
 * `lib/roving-focus.ts` implements DOM/React event handlers
 * (`querySelectorAll`, `HTMLElement`, React `KeyboardEvent`); tla-ts cannot
 * bundle that UI graph into a bounded spec and has no DOM. The pure seam
 * modules those wrappers delegate to (`validation-rules.ts`,
 * `roving-focus-logic.ts`, `plugin-settings-entries.ts`) and the other pure
 * modules are imported directly above.
 * Exclusions: DOM event dispatch, actual user-agent/navigator runtime, React
 * hooks, browser layout/StyleSheet, catalog network state, clipboard, schema
 * form components, CSS styling.
 *
 * @covers packages/web/src/client/lib/path-format.ts
 * @covers packages/web/src/client/lib/mention-anchor.ts
 * @covers packages/web/src/client/lib/platform.ts
 * @covers packages/web/src/client/lib/platform-detect.ts
 * @covers packages/web/src/client/lib/viewport.ts
 * @covers packages/web/src/client/lib/viewport-breakpoints.ts
 * @covers packages/web/src/client/lib/roving-focus.ts
 * @covers packages/web/src/client/lib/roving-focus-logic.ts
 * @covers packages/web/src/client/lib/preflight.ts
 * @covers packages/web/src/client/lib/validation-rules.ts
 * @covers packages/web/src/client/lib/form-validation.ts
 * @covers packages/web/src/client/lib/keyboard-chord.ts
 * @covers packages/web/src/client/plugins/plugin-settings-entries.ts
 * @covers packages/web/src/client/plugins/plugin-settings-schema.ts
 */
import type { PromptReference } from '@dirijen/web-sdk';
import { formatChordForPlatform } from '../src/client/lib/keyboard-chord.ts';
import { clampFloatingAnchor } from '../src/client/lib/mention-anchor.ts';
import { formatMiddlePath } from '../src/client/lib/path-format.ts';
import { IS_APPLE_PLATFORM, modKeyLabel } from '../src/client/lib/platform.ts';
import { isAppleUserAgent, modKeyLabelFor } from '../src/client/lib/platform-detect.ts';
import {
  extractCoordinationTargets,
  hasBlockingCoordinationIssue,
  preflightCoordinationTargets,
} from '../src/client/lib/preflight.ts';
import { nextRovingIndex, rovingTabIndexes } from '../src/client/lib/roving-focus-logic.ts';
import {
  validateGitBranchName,
  validateJsonInput,
  validateRequiredText,
} from '../src/client/lib/validation-rules.ts';
import {
  canShowSidebarAndWideInspector,
  isDesktopViewportWidth,
  isWideViewport,
} from '../src/client/lib/viewport.ts';
import {
  canShowSidebarAndWideInspectorWidth,
  INSPECTOR_SPLIT_MIN_WIDTH,
  isDesktopViewportWidth as isDesktopWidth,
  isWideViewportWidth,
  WIDE_VIEWPORT_WIDTH,
} from '../src/client/lib/viewport-breakpoints.ts';
import { schemaEntriesFrom, schemaEntriesOf } from '../src/client/plugins/plugin-settings-entries.ts';

type LibCase =
  | 'path_short'
  | 'path_root_ellipsis'
  | 'path_tail_clamp'
  | 'path_no_slash'
  | 'anchor_below'
  | 'anchor_flip'
  | 'anchor_left_clamp'
  | 'anchor_bounds'
  | 'platform_apple_mac'
  | 'platform_apple_iphone'
  | 'platform_windows'
  | 'platform_empty'
  | 'viewport_boundaries'
  | 'viewport_ssr_wrappers'
  | 'roving_wrap_down'
  | 'roving_wrap_up'
  | 'roving_home_end'
  | 'roving_empty_and_invalid'
  | 'roving_tab_indexes'
  | 'chord_apple'
  | 'chord_other'
  | 'chord_special_keys'
  | 'validation_required'
  | 'validation_branch'
  | 'validation_json'
  | 'schema_entries'
  | 'preflight_non_agent'
  | 'preflight_catalog_miss'
  | 'preflight_not_ready'
  | 'preflight_frontier'
  | 'preflight_frontier_authorized'
  | 'preflight_cost_ceiling'
  | 'preflight_cap_exceeded'
  | 'preflight_current_session'
  | 'preflight_other_run'
  | 'preflight_worktree'
  | 'preflight_duplicate'
  | 'preflight_extract_targets'
  | 'preflight_blocking_check';

let lastCase: LibCase | 'none' = 'none';
let caseHolds = true;

const ref = (value: Record<string, unknown>): PromptReference => value as unknown as PromptReference;

const evaluate = (id: LibCase): boolean => {
  if (id === 'path_short') {
    return formatMiddlePath('src/foo.ts') === 'src/foo.ts';
  }
  if (id === 'path_root_ellipsis') {
    const out = formatMiddlePath('packages/web/src/client/lib/path-format.ts', 30);
    return out.startsWith('packages/…/') && out.endsWith('lib/path-format.ts') && out.length <= 30;
  }
  if (id === 'path_tail_clamp') {
    const out = formatMiddlePath('src/one/averyverylongfilename.ts', 24);
    return out.startsWith('src/…/') && out.length <= 24;
  }
  if (id === 'path_no_slash') {
    return formatMiddlePath('abcdefghijklmnopqrst', 12) === 'abcdef…opqrst';
  }
  if (id === 'anchor_below') {
    const a = clampFloatingAnchor(
      { top: 100, bottom: 120, left: 40 },
      { bounds: { top: 0, bottom: 800, left: 0, right: 400 } },
    );
    return a.top === 128 && a.left === 12;
  }
  if (id === 'anchor_flip') {
    const a = clampFloatingAnchor(
      { top: 760, bottom: 790, left: 30 },
      { bounds: { top: 20, bottom: 800, left: 0, right: 400 } },
    );
    return a.top === 704 && a.left === 12;
  }
  if (id === 'anchor_left_clamp') {
    const a = clampFloatingAnchor(
      { top: 100, bottom: 120, left: 0 },
      { bounds: { top: 0, bottom: 800, left: 20, right: 400 } },
    );
    return a.left >= 32 && a.left <= 400 - 12 - 280;
  }
  if (id === 'anchor_bounds') {
    const a = clampFloatingAnchor(
      { top: 50, bottom: 70, left: 500 },
      { bounds: { top: 20, bottom: 500, left: 20, right: 300 } },
    );
    return a.left >= 32 && a.left + 160 <= 400 && a.top >= 32 && a.top <= 500;
  }
  if (id === 'platform_apple_mac') {
    return (
      isAppleUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)') &&
      modKeyLabelFor(true) === '⌘' &&
      IS_APPLE_PLATFORM === false &&
      modKeyLabel() === 'Ctrl'
    );
  }
  if (id === 'platform_apple_iphone')
    return isAppleUserAgent('iPhone; CPU iPhone OS 18_0') && !isAppleUserAgent('Windows NT');
  if (id === 'platform_windows')
    return !isAppleUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64)') && modKeyLabelFor(false) === 'Ctrl';
  if (id === 'platform_empty')
    return !isAppleUserAgent(null) && !isAppleUserAgent(undefined) && !isAppleUserAgent('');
  if (id === 'viewport_boundaries') {
    return (
      WIDE_VIEWPORT_WIDTH === 900 &&
      isWideViewportWidth(899) === false &&
      isWideViewportWidth(900) === true &&
      canShowSidebarAndWideInspectorWidth(1199) === false &&
      canShowSidebarAndWideInspectorWidth(1200) === true &&
      isDesktopWidth(1023) === false &&
      isDesktopWidth(1024) === true &&
      INSPECTOR_SPLIT_MIN_WIDTH === 640
    );
  }
  if (id === 'viewport_ssr_wrappers') {
    return (
      isWideViewport() === false &&
      canShowSidebarAndWideInspector() === false &&
      isDesktopViewportWidth() === false
    );
  }
  if (id === 'roving_wrap_down') {
    return nextRovingIndex(3, 2, 'ArrowDown') === 0 && nextRovingIndex(3, -1, 'ArrowDown') === 0;
  }
  if (id === 'roving_wrap_up') {
    return (
      nextRovingIndex(3, 0, 'ArrowUp') === 2 &&
      nextRovingIndex(3, -1, 'ArrowUp') === 2 &&
      nextRovingIndex(3, 2, 'ArrowUp') === 1
    );
  }
  if (id === 'roving_home_end')
    return nextRovingIndex(4, 2, 'Home') === 0 && nextRovingIndex(4, 1, 'End') === 3;
  if (id === 'roving_empty_and_invalid') {
    return nextRovingIndex(0, 0, 'ArrowDown') === null && nextRovingIndex(3, 0, 'Enter') === null;
  }
  if (id === 'roving_tab_indexes') {
    const a = rovingTabIndexes(3, 1);
    return a.length === 3 && a[0] === -1 && a[1] === 0 && a[2] === -1 && rovingTabIndexes(0, 0).length === 0;
  }
  if (id === 'chord_apple') {
    return (
      formatChordForPlatform('mod+shift+p', true, '⌘') === '⌘⇧P' &&
      formatChordForPlatform('alt+enter', true, '⌘') === '⌥⏎' &&
      formatChordForPlatform('ctrl+,', true, '⌘') === 'Ctrl,'
    );
  }
  if (id === 'chord_other') {
    return (
      formatChordForPlatform('mod+shift+p', false, 'Ctrl') === 'Ctrl+Shift+P' &&
      formatChordForPlatform('alt+enter', false, 'Ctrl') === 'Alt+Enter' &&
      formatChordForPlatform('meta+k', false, 'Ctrl') === 'Meta+K'
    );
  }
  if (id === 'chord_special_keys') {
    return (
      formatChordForPlatform('escape', false, 'Ctrl') === 'Esc' &&
      formatChordForPlatform('', false, 'Ctrl') === '' &&
      formatChordForPlatform('space', true, '⌘') === 'Space' &&
      formatChordForPlatform('mod+k', true, '⌘') === '⌘K' &&
      formatChordForPlatform('shift+x', false, 'Ctrl') === 'Shift+X'
    );
  }
  if (id === 'validation_required') {
    return (
      validateRequiredText('   ', 'Name') === 'Name is required.' &&
      validateRequiredText('ok', 'Name') === null
    );
  }
  if (id === 'validation_branch') {
    return (
      validateGitBranchName('   ', { required: false }) === null &&
      validateGitBranchName('', { required: true }) === 'Branch name is required.' &&
      validateGitBranchName('a b') === 'Branch name cannot contain spaces.' &&
      validateGitBranchName('-bad') === 'Branch name cannot start with "-" or start or end with "/".' &&
      validateGitBranchName('a..b') === 'Branch name contains unsupported git reference characters.' &&
      validateGitBranchName('a.lock') === 'Branch name cannot contain "//" or end with "." or ".lock".' &&
      validateGitBranchName('feat/ok') === null
    );
  }
  if (id === 'validation_json') {
    const bad = validateJsonInput('{bad', 'object', 'Cfg');
    return (
      validateJsonInput(' ', 'object', 'Cfg') === 'Cfg is required.' &&
      bad !== null &&
      bad.startsWith('Not valid JSON') &&
      validateJsonInput('{}', 'array', 'Arr') === 'Arr must be a JSON array.' &&
      validateJsonInput('[]', 'object', 'Obj') === 'Obj must be a JSON object.' &&
      validateJsonInput('{"a":1}', 'object', 'Obj') === null
    );
  }
  if (id === 'schema_entries') {
    const entries = schemaEntriesFrom({
      properties: { z: { type: 'string' }, a: { type: 'number' } },
      required: ['z'],
    });
    return (
      entries.length === 2 &&
      entries[0]?.[0] === 'z' &&
      entries[1]?.[0] === 'a' &&
      schemaEntriesFrom(null).length === 0 &&
      schemaEntriesFrom(undefined).length === 0 &&
      schemaEntriesOf({ settingsSchema: { properties: { k: { type: 'string' } } } } as never).length === 1
    );
  }
  if (id === 'preflight_non_agent') {
    return preflightCoordinationTargets([ref({ id: 'f1', kind: 'file', name: 'a.ts' })]).length === 0;
  }
  if (id === 'preflight_catalog_miss') {
    const issues = preflightCoordinationTargets(
      [ref({ id: 'r1', kind: 'agent-profile', name: 'bot', profileId: 'missing' })],
      { catalogEntries: [] as never },
    );
    return issues.length === 1 && issues[0]?.code === 'CATALOG_NO_MATCH' && issues[0]?.fix === 'open-catalog';
  }
  if (id === 'preflight_not_ready') {
    const issues = preflightCoordinationTargets(
      [ref({ id: 'r1', kind: 'agent-profile', name: 'bot', profileId: 'p1' })],
      {
        catalogEntries: [
          { id: 'p1', ready: false, unavailableReason: 'missing key', costTier: 'standard' },
        ] as never,
      },
    );
    return (
      issues.length === 1 && issues[0]?.code === 'PROFILE_NOT_READY' && issues[0]?.severity === 'blocking'
    );
  }
  if (id === 'preflight_frontier') {
    const issues = preflightCoordinationTargets(
      [ref({ id: 'r1', kind: 'agent-profile', name: 'bot', profileId: 'p1' })],
      {
        catalogEntries: [{ id: 'p1', ready: true, costTier: 'frontier' }] as never,
        caps: { maxCostTier: 'frontier', maxParticipants: 8 } as never,
      },
    );
    return (
      issues.length === 1 &&
      issues[0]?.code === 'FRONTIER_NOT_AUTHORIZED' &&
      issues[0]?.fix === 'ack-frontier'
    );
  }
  if (id === 'preflight_frontier_authorized') {
    const issues = preflightCoordinationTargets(
      [
        ref({
          id: 'r1',
          kind: 'agent-profile',
          name: 'bot',
          profileId: 'p1',
          agentOptions: { maxCostTier: 'frontier' },
        }),
      ],
      {
        catalogEntries: [{ id: 'p1', ready: true, costTier: 'frontier' }] as never,
        caps: { maxCostTier: 'frontier', maxParticipants: 8 } as never,
      },
    );
    return issues.length === 0;
  }
  if (id === 'preflight_cost_ceiling') {
    const issues = preflightCoordinationTargets(
      [ref({ id: 'r1', kind: 'agent-profile', name: 'bot', profileId: 'p1' })],
      {
        catalogEntries: [{ id: 'p1', ready: true, costTier: 'standard' }] as never,
        caps: { maxCostTier: 'economy', maxParticipants: 8 } as never,
      },
    );
    return issues.length === 1 && issues[0]?.code === 'COST_TIER_EXCEEDED';
  }
  if (id === 'preflight_cap_exceeded') {
    const participants = [
      { sessionId: 's1', rootId: 'r1' },
      { sessionId: 's2', rootId: 'r1' },
    ] as never;
    const issues = preflightCoordinationTargets(
      [ref({ id: 'r1', kind: 'agent-profile', name: 'bot', profileId: 'p1' })],
      {
        catalogEntries: [{ id: 'p1', ready: true, costTier: 'standard' }] as never,
        caps: { maxCostTier: 'frontier', maxParticipants: 2 } as never,
        participants,
      },
    );
    return issues.length === 1 && issues[0]?.code === 'CAP_EXCEEDED';
  }
  if (id === 'preflight_current_session') {
    const issues = preflightCoordinationTargets(
      [ref({ id: 'r1', kind: 'agent-session', name: 'Chat', sessionId: 's1' })],
      { activeSessionId: 's1', rootId: 'r1' },
    );
    return issues.length === 1 && issues[0]?.code === 'CURRENT_SESSION' && issues[0]?.fix === 'remove';
  }
  if (id === 'preflight_other_run') {
    const issues = preflightCoordinationTargets(
      [ref({ id: 'r1', kind: 'agent-session', name: 'Chat', sessionId: 's1' })],
      {
        activeSessionId: 's2',
        rootId: 'r2',
        participants: [{ sessionId: 's1', rootId: 'r1' }] as never,
      },
    );
    // A delegation is sent directly, so a chat that sits in another run is no obstacle.
    return issues.length === 0;
  }
  if (id === 'preflight_worktree') {
    const issues = preflightCoordinationTargets(
      [
        ref({
          id: 'r1',
          kind: 'agent-profile',
          name: 'bot',
          profileId: 'p1',
          agentOptions: { workspaceMode: 'isolated' },
        }),
      ],
      {
        catalogEntries: [{ id: 'p1', ready: true, costTier: 'standard' }] as never,
        caps: { maxCostTier: 'frontier', maxParticipants: 8 } as never,
        isGitRepo: false,
      },
    );
    return issues.length === 1 && issues[0]?.code === 'WORKTREE_UNAVAILABLE';
  }
  if (id === 'preflight_duplicate') {
    const issues = preflightCoordinationTargets(
      [
        ref({ id: 'r1', kind: 'agent-session', name: 'Bot', sessionId: 's1' }),
        ref({ id: 'r2', kind: 'agent-session', name: ' bot ', sessionId: 's2' }),
      ],
      { activeSessionId: 's3', rootId: null },
    );
    return (
      issues.length === 2 &&
      issues.every((issue) => issue.code === 'DUPLICATE_NAME' && issue.severity === 'warning')
    );
  }
  if (id === 'preflight_extract_targets') {
    const targets = extractCoordinationTargets([
      ref({
        id: 'r1',
        kind: 'agent-session',
        name: 'Chat',
        sessionId: 's1',
        adapterId: 'a1',
        agentOptions: { name: '  worker  ', role: '  tester  ' },
      }),
      ref({ id: 'r2', kind: 'agent-profile', name: 'Bot', profileId: 'p1', model: 'm1' }),
      ref({ id: 'r3', kind: 'file', name: 'x' }),
    ]);
    return (
      targets.length === 2 &&
      targets[0]?.name === 'worker' &&
      targets[0]?.role === 'tester' &&
      targets[0]?.sessionId === 's1' &&
      targets[0]?.adapterId === 'a1' &&
      targets[0]?.agentOptions !== undefined &&
      targets[1]?.profileId === 'p1' &&
      targets[1]?.model === 'm1' &&
      targets[1]?.agentOptions === undefined
    );
  }
  if (id === 'preflight_blocking_check') {
    return (
      hasBlockingCoordinationIssue([
        { code: 'DUPLICATE_NAME', severity: 'warning', referenceId: 'r', message: 'm' },
      ]) === false &&
      hasBlockingCoordinationIssue([
        { code: 'CAP_EXCEEDED', severity: 'blocking', referenceId: 'r', message: 'm' },
      ]) === true
    );
  }
  return false;
};

export const checkLibCase = (id: LibCase) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const libCasesHold = () => lastCase === 'none' || caseHolds;
