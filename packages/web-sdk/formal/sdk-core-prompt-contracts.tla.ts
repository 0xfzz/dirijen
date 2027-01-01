/**
 * DIRECT — exercises `packages/web-sdk/src/contracts/prompt-reference.ts`
 * (paths, ranges, mention headers/references, session/agent reference builders,
 * token insertion/removal/move/segmentation/ordering and prompt composition),
 * `packages/web-sdk/src/contracts/prompt-reference-kinds.ts` (kind registry
 * lifecycle, wire parsing, legacy block recovery, and context formatting) and
 * `packages/web-sdk/src/contracts/prompt-block.ts` (re-exported block
 * create/parse helpers).
 *
 * State: `lastCase` selects one of 31 fixture scenarios; `caseHolds` records
 * the evaluated result (one-time evaluation from the initial state).
 * Bounds: fixed literal references/texts and two temporary plugin kinds
 * registered then disposed within their scenario.
 * Properties: deterministic reference construction and sanitization; mention
 * fence escaping; token boundaries; non-overlapping segmentation; inline-first
 * ordering; outbound composition and title derivation; kind validation/order;
 * wire validation, kind data normalization, block-slug enforcement; legacy
 * block recovery stripping and stable ids; context group formatting/ignoring
 * unknown kinds.
 * Exclusions: locale-sensitive tie ordering across identical order/priority/seq
 * (distinct registration seq breaks ties in modeled fixtures), real skill
 * prompt consumption, external persisted prompt storage.
 */

import { createDirijenBlockPrompt, parseDirijenPromptBlock } from '../src/contracts/prompt-block.ts';
import type { PromptReference } from '../src/contracts/prompt-reference.ts';
import {
  buildAgentProfileTargetReference,
  buildAgentSessionTargetReference,
  buildPromptReference,
  composePromptTitle,
  composePromptWithReferences,
  isCoordinationTargetReference,
  mentionHeader,
  mentionRange,
  mentionReference,
  referencePath,
} from '../src/contracts/prompt-reference.ts';
import {
  formatPromptReferencesContext,
  getPromptReferenceKind,
  listPromptReferenceKinds,
  parsePromptReferenceWire,
  promptReferenceKindLabel,
  recoverPromptReferencesFromText,
  registerPromptReferenceKind,
} from '../src/contracts/prompt-reference-kinds.ts';
import {
  findReferenceTokenIndex,
  insertReferenceToken,
  moveReferenceToken,
  orderPromptReferences,
  type PromptTextSegment,
  removeReferenceToken,
  segmentPromptText,
  uniqueReference,
} from '../src/contracts/prompt-reference-text.ts';

type CaseId =
  | 'reference_path'
  | 'mention_range'
  | 'mention_header'
  | 'mention_reference_fences'
  | 'file_reference_build'
  | 'custom_reference_build'
  | 'reference_data_and_tokens'
  | 'session_reference'
  | 'session_reference_invalid'
  | 'agent_session_reference'
  | 'agent_profile_reference'
  | 'agent_reference_invalid'
  | 'unique_reference'
  | 'insert_token'
  | 'remove_token_boundaries'
  | 'find_token_index'
  | 'segment_text'
  | 'move_token'
  | 'order_references'
  | 'compose_prompt'
  | 'compose_title'
  | 'builtin_kinds'
  | 'kind_validation'
  | 'kind_registry_lifecycle'
  | 'wire_parse_valid'
  | 'wire_parse_invalid'
  | 'wire_parse_block_and_data'
  | 'recover_references'
  | 'format_context'
  | 'prompt_block_roundtrip'
  | 'coordination_kind_match';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

const textOf = (segment: PromptTextSegment | undefined): string | undefined =>
  segment !== undefined && segment.kind === 'text' ? segment.text : undefined;

const ref = (overrides: Partial<PromptReference> & Pick<PromptReference, 'token'>): PromptReference => ({
  id: 'id-1',
  kind: 'file',
  name: 'app.ts',
  detail: 'src/app.ts',
  path: 'src/app.ts',
  serialized: 'SRC',
  ...overrides,
  token: overrides.token,
});

const evaluate = (id: CaseId): boolean => {
  if (id === 'reference_path') {
    return (
      referencePath('/workspace', 'src/a.ts') === '/workspace/src/a.ts' &&
      referencePath('/workspace/', './src/a.ts') === '/workspace/src/a.ts' &&
      referencePath('/workspace', '/abs/a.ts') === '/abs/a.ts' &&
      referencePath('/workspace', 'C:\\a.ts') === 'C:\\a.ts' &&
      referencePath('', 'src/a.ts') === 'src/a.ts' &&
      referencePath('/workspace', '   ') === ''
    );
  }
  if (id === 'mention_range') {
    const reversed = mentionRange(5, 2);
    const fractional = mentionRange(2.9, 1.2);
    return (
      reversed !== null &&
      reversed.start === 2 &&
      reversed.end === 5 &&
      fractional !== null &&
      fractional.start === 1 &&
      fractional.end === 2 &&
      mentionRange(1, 1) !== null &&
      mentionRange(0, 2) === null &&
      mentionRange(-2, -1) === null &&
      mentionRange(Number.NaN, 2) === null
    );
  }
  if (id === 'mention_header') {
    return (
      mentionHeader({ label: '  app.ts  ', range: { start: 3, end: 3 }, context: ' main ' }) ===
        'app.ts:3 in main' &&
      mentionHeader({ label: 'app.ts', range: { start: 2, end: 4 }, context: '  ' }) === 'app.ts:2-4' &&
      mentionHeader({ label: '   ' }) === '' &&
      mentionHeader({ label: 'dir/' }) === 'dir/'
    );
  }
  if (id === 'mention_reference_fences') {
    const plain = mentionReference({ label: 'a.ts' });
    const code = mentionReference({
      label: 'a.ts',
      range: { start: 1, end: 2 },
      text: 'const x = "`";',
    });
    const triple = mentionReference({ label: 'a.ts', text: '```js\n1\n```' });
    return (
      plain === 'a.ts' &&
      code === 'a.ts:1-2\n```\nconst x = "`";\n```' &&
      triple.startsWith('a.ts\n````\n') &&
      triple.endsWith('\n````') &&
      mentionReference({ label: 'a.ts', text: '' }) === 'a.ts'
    );
  }
  if (id === 'file_reference_build') {
    const built = buildPromptReference({
      kind: 'file',
      label: 'src/app.ts',
      range: { start: 1, end: 3 },
      context: ' main ',
      text: 'line',
    });
    const again = buildPromptReference({
      kind: 'file',
      label: 'src/app.ts',
      range: { start: 1, end: 3 },
      context: ' main ',
      text: 'line',
    });
    return (
      built !== null &&
      built.kind === 'file' &&
      built.name === 'app.ts:1-3' &&
      built.token === '@app.ts:1-3' &&
      built.path === 'src/app.ts' &&
      built.detail === 'src/app.ts:1-3 in main' &&
      built.serialized === 'src/app.ts:1-3 in main\n```\nline\n```' &&
      built.snippet === 'line' &&
      built.id === again?.id
    );
  }
  if (id === 'custom_reference_build') {
    const built = buildPromptReference({
      kind: 'annotation',
      label: 'Note x',
      serialized: ' <dirijen_annotation /> ',
      detail: ' Custom ',
      data: { label: 'x' },
    });
    return (
      built !== null &&
      built.kind === 'annotation' &&
      built.name === 'Note x' &&
      built.token === '@annotation:Note-x' &&
      built.path === 'Note x' &&
      built.detail === 'Custom' &&
      built.serialized === '<dirijen_annotation />' &&
      JSON.stringify(built.data) === JSON.stringify({ label: 'x' })
    );
  }
  if (id === 'reference_data_and_tokens') {
    const built = buildPromptReference({
      kind: 'file',
      label: 'dir/',
      path: ' dir/ ',
      token: 'custom',
      data: {},
    });
    const emptyKind = buildPromptReference({ kind: ' ', label: 'x' });
    const emptyLabel = buildPromptReference({ kind: 'file', label: '   ' });
    return (
      built !== null &&
      built.name === 'dir/' &&
      built.token === '@custom' &&
      built.path === 'dir/' &&
      built.data === undefined &&
      emptyKind === null &&
      emptyLabel === null
    );
  }
  if (id === 'session_reference') {
    const built = buildPromptReference({
      kind: 'session',
      label: 'prev',
      sessionId: ' s1 ',
      adapterId: ' a1 ',
      excerpt: 'hello',
    });
    const plain = buildPromptReference({ kind: 'session', label: 'prev', sessionId: 's1' });
    return (
      built !== null &&
      built.kind === 'session' &&
      built.token === '@session:prev' &&
      built.path === 'prev' &&
      built.sessionId === 's1' &&
      built.adapterId === 'a1' &&
      built.detail === 'prev (session s1, a1)' &&
      built.serialized === 'prev (session s1, a1)\n```\nhello\n```' &&
      built.excerpt === 'hello' &&
      built.snippet === 'hello' &&
      plain !== null &&
      plain.serialized === 'prev (session s1)' &&
      plain.excerpt === undefined
    );
  }
  if (id === 'session_reference_invalid') {
    return (
      buildPromptReference({ kind: 'session', label: 'prev' }) === null &&
      buildPromptReference({ kind: 'session', label: 'prev', sessionId: '  ' }) === null
    );
  }
  if (id === 'agent_session_reference') {
    const built = buildAgentSessionTargetReference({
      kind: 'agent-session',
      label: 'worker 1',
      sessionId: ' s1 ',
      adapterId: ' a1 ',
      agentOptions: { role: ' coder ', name: '  ', autoSettle: 'on_turn_end' },
    });
    const bare = buildAgentSessionTargetReference({
      kind: 'agent-session',
      label: 'worker 1',
      sessionId: 's1',
      token: 'custom',
      agentOptions: { role: '  ', name: ' ' },
    });
    return (
      built !== null &&
      built.kind === 'agent-session' &&
      built.token === '@agent:worker-1' &&
      built.path === 's1' &&
      built.name === 'worker 1' &&
      built.detail === 'worker 1 (session s1, a1)' &&
      built.serialized === built.detail &&
      built.agentOptions?.role === 'coder' &&
      built.agentOptions?.name === undefined &&
      built.agentOptions?.autoSettle === 'on_turn_end' &&
      bare !== null &&
      bare.token === '@custom' &&
      bare.agentOptions === undefined &&
      isCoordinationTargetReference({ kind: 'agent-session' })
    );
  }
  if (id === 'agent_profile_reference') {
    const built = buildAgentProfileTargetReference({
      kind: 'agent-profile',
      label: '',
      profileId: ' prof ',
      adapterId: ' a1 ',
      model: 'm1',
      costTier: 'frontier',
      agentOptions: {
        role: ' coder ',
        name: ' Coder ',
        workspaceMode: 'isolated',
        baseRef: ' main ',
        fromParticipantId: ' p0 ',
        dependsOn: [' p1 ', 'p1', '  ', 'p2'],
        includeDirty: false,
        effort: ' high ',
        permissionMode: ' plan ',
        maxCostTier: 'standard',
        autoSettle: 'explicit_only',
      },
    });
    return (
      built !== null &&
      built.kind === 'agent-profile' &&
      built.name === 'prof' &&
      built.token === '@spawn:prof' &&
      built.path === 'prof' &&
      built.profileId === 'prof' &&
      built.detail === 'prof (profile prof, a1:m1, frontier)' &&
      built.costTier === 'frontier' &&
      built.model === 'm1' &&
      built.agentOptions?.dependsOn?.join(',') === 'p1,p2' &&
      built.agentOptions?.includeDirty === false &&
      built.agentOptions?.workspaceMode === 'isolated' &&
      built.agentOptions?.effort === 'high' &&
      built.agentOptions?.permissionMode === 'plan' &&
      built.agentOptions?.maxCostTier === 'standard' &&
      built.agentOptions?.autoSettle === 'explicit_only' &&
      isCoordinationTargetReference({ kind: 'agent-profile' })
    );
  }
  if (id === 'agent_reference_invalid') {
    return (
      buildAgentSessionTargetReference({ kind: 'agent-session', label: '  ', sessionId: 's1' }) === null &&
      buildAgentSessionTargetReference({ kind: 'agent-session', label: 'a', sessionId: '' }) === null &&
      buildAgentProfileTargetReference({ kind: 'agent-profile', label: 'a', profileId: ' ' }) === null &&
      !isCoordinationTargetReference({ kind: 'file' })
    );
  }
  if (id === 'unique_reference') {
    const first = ref({ token: '@a' });
    const same = uniqueReference([], first);
    const duplicate = uniqueReference([first], ref({ id: 'id-1', token: '@a' }));
    const triple = uniqueReference([first, duplicate], ref({ id: 'id-1', token: '@a' }));
    return (
      same === first &&
      duplicate.token === '@a#2' &&
      duplicate.id === 'id-1-2' &&
      triple.token === '@a#3' &&
      triple.id === 'id-1-3'
    );
  }
  if (id === 'insert_token') {
    const middle = insertReferenceToken('hello world', ref({ token: '@a' }), 5);
    const leading = insertReferenceToken(' world', ref({ token: '@a' }), 1);
    const clamped = insertReferenceToken('hi', ref({ token: '@a' }), 99);
    return (
      middle.text === 'hello @a world' &&
      middle.caret === 8 &&
      leading.text === ' @a world' &&
      leading.caret === 4 &&
      clamped.text === 'hi @a ' &&
      clamped.caret === 6 &&
      insertReferenceToken('', ref({ token: '@a' }), -5).text === '@a '
    );
  }
  if (id === 'remove_token_boundaries') {
    const tokenRef = ref({ token: '@f:app.ts' });
    return (
      removeReferenceToken('check @f:app.ts  here', tokenRef) === 'check here' &&
      removeReferenceToken('x@f:app.ts y', tokenRef) === 'x@f:app.ts y' &&
      removeReferenceToken('@f:app.ts:1 y', tokenRef) === '@f:app.ts:1 y' &&
      removeReferenceToken('starts @f:app.ts', tokenRef) === 'starts '
    );
  }
  if (id === 'find_token_index') {
    return (
      findReferenceTokenIndex('a @b c', '@b') === 2 &&
      findReferenceTokenIndex('a @b c', '@z') === -1 &&
      findReferenceTokenIndex('a @b c', '') === -1 &&
      findReferenceTokenIndex('@b x', '@b') === 0 &&
      findReferenceTokenIndex('x@b', '@b') === -1
    );
  }
  if (id === 'segment_text') {
    const a = ref({ id: 'a', token: '@a' });
    const b = ref({ id: 'b', token: '@b' });
    const emptySeg = segmentPromptText('', [a]);
    const noRefs = segmentPromptText('hello', []);
    const mixed = segmentPromptText('x @a y @b z', [b, a]);
    const kinds = mixed.map((seg) => seg.kind).join(',');
    return (
      emptySeg.length === 0 &&
      noRefs.length === 1 &&
      noRefs[0]?.kind === 'text' &&
      kinds === 'text,reference,text,reference,text' &&
      mixed.length === 5 &&
      textOf(mixed[0]) === 'x ' &&
      mixed[1]?.kind === 'reference' &&
      mixed[1]?.rawToken === '@a' &&
      mixed[1]?.reference === a &&
      textOf(mixed[2]) === ' y ' &&
      mixed[3]?.kind === 'reference' &&
      textOf(mixed[4]) === ' z' &&
      segmentPromptText('x @a y', [ref({ token: '  ' })]).length === 1
    );
  }
  if (id === 'move_token') {
    const tokenRef = ref({ token: '@a' });
    const inserted = moveReferenceToken('hello world', tokenRef, 5);
    const moved = moveReferenceToken('hello @a world', tokenRef, 14);
    return (
      inserted.text === 'hello @a world' &&
      moved.text === 'hello world @a ' &&
      moved.caret === 15 &&
      moveReferenceToken('@a', tokenRef, 2).text === '@a ' &&
      moveReferenceToken('x @a  y', tokenRef, 1).text === 'x @a  y'
    );
  }
  if (id === 'order_references') {
    const tray = ref({ id: 't', token: '', name: 'tray' });
    const second = ref({ id: '2', token: '@two' });
    const first = ref({ id: '1', token: '@one' });
    const ordered = orderPromptReferences('x @two y @one', [tray, second, first]);
    const single = orderPromptReferences('x', [tray]);
    return (
      ordered.map((entry) => entry.id).join(',') === '2,1,t' &&
      single.length === 1 &&
      single[0] === tray &&
      orderPromptReferences('', [tray, second, first])
        .map((entry) => entry.id)
        .join(',') === 't,2,1'
    );
  }
  if (id === 'compose_prompt') {
    const file = ref({
      id: 'f',
      token: '@file:app.ts',
      name: 'app.ts',
      serialized: '[[FILE app.ts]]',
    });
    const tray = ref({ id: 't', token: '@tray', name: 'Tray', serialized: '[[TRAY]]' });
    const target = ref({
      id: 'agent',
      kind: 'agent-profile',
      token: '@agent',
      name: 'Agent',
      serialized: '[[AGENT]]',
    });
    const blankSerialized = ref({ id: 'b', token: '@blank', name: 'Blank', serialized: '   ' });
    const composed = composePromptWithReferences('check @file:app.ts  please', [
      file,
      tray,
      target,
      blankSerialized,
    ]);
    const single = composePromptWithReferences('@file:app.ts', [file]);
    return (
      composed === 'check app.ts please\n\n[[FILE app.ts]]\n\n[[TRAY]]' &&
      single === '[[FILE app.ts]]' &&
      composePromptWithReferences('', []) === ''
    );
  }
  if (id === 'compose_title') {
    const file = ref({ token: '@file:app.ts', name: 'app.ts' });
    const tray = ref({ id: 't', token: '@tray', name: 'Tray note' });
    return (
      composePromptTitle('check @file:app.ts  now', [file]) === 'check app.ts now' &&
      composePromptTitle('@file:app.ts', [file]) === 'app.ts' &&
      composePromptTitle('   ', [tray, file]) === 'Tray note, app.ts' &&
      composePromptTitle('', []) === ''
    );
  }
  if (id === 'builtin_kinds') {
    const kinds = listPromptReferenceKinds()
      .map((spec) => spec.kind)
      .join(',');
    return (
      kinds ===
        'file,directory,selection,git-diff,session,agent-session,agent-profile,plugin,recipe,review' &&
      getPromptReferenceKind('file')?.label === 'File' &&
      getPromptReferenceKind('git-diff')?.label === 'Git diff' &&
      getPromptReferenceKind('session')?.label === 'Session' &&
      getPromptReferenceKind('agent-session')?.label === 'Agent session' &&
      getPromptReferenceKind('agent-profile')?.label === 'Agent profile' &&
      getPromptReferenceKind('plugin')?.label === 'Plugin' &&
      getPromptReferenceKind('recipe')?.label === 'Recipe' &&
      getPromptReferenceKind('session')?.context === undefined &&
      getPromptReferenceKind('missing-kind') === undefined &&
      promptReferenceKindLabel('file') === 'File' &&
      promptReferenceKindLabel('custom_kind') === 'Custom Kind'
    );
  }
  if (id === 'kind_validation') {
    const throws = (fn: () => void): boolean => {
      try {
        fn();
        return false;
      } catch (error) {
        return error instanceof Error;
      }
    };
    return (
      throws(() => registerPromptReferenceKind({ kind: 'Bad', label: 'x' })) &&
      throws(() => registerPromptReferenceKind({ kind: 'ok', label: '   ' })) &&
      throws(() => registerPromptReferenceKind({ kind: 'ok', label: 'OK', blockSlug: 'Bad-Slug' })) &&
      throws(() =>
        registerPromptReferenceKind({
          kind: 'ok',
          label: 'OK',
          context: { group: '  ', format: () => undefined },
        }),
      )
    );
  }
  if (id === 'kind_registry_lifecycle') {
    let disposedTwice = false;
    const dispose = registerPromptReferenceKind(
      { kind: 'annotation', label: ' Annotation ', blockSlug: 'annotation_block' },
      { pluginId: 'test-plugin', layer: 'user', priority: 5, order: 10 },
    );
    const afterRegister = getPromptReferenceKind('annotation');
    const listContainsOnce = listPromptReferenceKinds().filter((spec) => spec.kind === 'annotation').length;
    dispose();
    const afterDispose = getPromptReferenceKind('annotation');
    dispose();
    disposedTwice = afterDispose === undefined;
    return (
      afterRegister !== undefined &&
      afterRegister.label === 'Annotation' &&
      listContainsOnce === 1 &&
      disposedTwice
    );
  }
  if (id === 'wire_parse_valid') {
    const parsed = parsePromptReferenceWire({
      kind: 'file',
      id: 'ref-1',
      name: ' app.ts ',
      path: ' src/app.ts ',
      detail: ' detail ',
      token: '@app.ts',
      serialized: 'SERIAL',
      context: ' main ',
      snippet: 'body',
      excerpt: 'ignored-excerpt',
      range: { start: 1.9, end: 3.2 },
    });
    const minimal = parsePromptReferenceWire({
      kind: 'file',
      id: 'ref-2',
      name: 'app.ts',
      path: 'src/app.ts',
    });
    const sessionBuilt = buildPromptReference({
      kind: 'session',
      label: 'Prior',
      sessionId: 'ses_1',
      adapterId: 'a1',
      excerpt: 'recall',
    });
    const sessionParsed = sessionBuilt === null ? null : parsePromptReferenceWire({ ...sessionBuilt });
    const profileBuilt = buildPromptReference({
      kind: 'agent-profile',
      label: 'Planner',
      profileId: 'prof',
      adapterId: 'a1',
      model: 'm1',
      costTier: 'frontier',
    });
    const profileParsed = profileBuilt === null ? null : parsePromptReferenceWire({ ...profileBuilt });
    return (
      parsed !== null &&
      parsed.kind === 'file' &&
      parsed.id === 'ref-1' &&
      parsed.name === 'app.ts' &&
      parsed.path === 'src/app.ts' &&
      parsed.detail === 'detail' &&
      parsed.token === '@app.ts' &&
      parsed.serialized === 'SERIAL' &&
      parsed.context === 'main' &&
      parsed.snippet === 'body' &&
      parsed.range?.start === 1 &&
      parsed.range?.end === 3 &&
      minimal !== null &&
      minimal.detail === 'src/app.ts' &&
      minimal.token === '' &&
      minimal.serialized === 'src/app.ts' &&
      minimal.range === undefined &&
      sessionParsed !== null &&
      sessionParsed.sessionId === 'ses_1' &&
      sessionParsed.adapterId === 'a1' &&
      sessionParsed.excerpt === 'recall' &&
      profileParsed !== null &&
      profileParsed.profileId === 'prof' &&
      profileParsed.model === 'm1' &&
      profileParsed.costTier === 'frontier'
    );
  }
  if (id === 'wire_parse_invalid') {
    return (
      parsePromptReferenceWire({ kind: 'file', id: 'x', name: 'x' }) === null &&
      parsePromptReferenceWire({ kind: 'unknown-kind', id: 'x', name: 'x', path: 'p' }) === null &&
      parsePromptReferenceWire({ kind: 'file', id: '', name: 'x', path: 'p' }) === null &&
      parsePromptReferenceWire({ kind: 'file', id: 'x', name: 'x', path: '   ' }) === null
    );
  }
  if (id === 'wire_parse_block_and_data') {
    const dispose = registerPromptReferenceKind({
      kind: 'annotation',
      label: 'Annotation',
      blockSlug: 'annotation_block',
      parseData: (raw) => {
        if (typeof raw !== 'object' || raw === null) return undefined;
        const value = (raw as Record<string, unknown>)['label'];
        return typeof value === 'string' && value.trim() !== '' ? { label: value.trim() } : undefined;
      },
      normalizePath: (path) => (path.startsWith('notes/') ? path : null),
    });
    try {
      const goodBlock = createDirijenBlockPrompt('annotation_block').render();
      const parsed = parsePromptReferenceWire({
        kind: 'annotation',
        id: 'a1',
        name: 'note',
        path: 'notes/a.md',
        serialized: goodBlock,
        data: { label: ' ok ' },
      });
      const wrongBlock = parsePromptReferenceWire({
        kind: 'annotation',
        id: 'a2',
        name: 'note',
        path: 'notes/a.md',
        serialized: createDirijenBlockPrompt('other_block').render(),
      });
      const badPath = parsePromptReferenceWire({
        kind: 'annotation',
        id: 'a3',
        name: 'note',
        path: 'elsewhere/a.md',
        serialized: goodBlock,
        data: { label: 'ok' },
      });
      const badData = parsePromptReferenceWire({
        kind: 'annotation',
        id: 'a4',
        name: 'note',
        path: 'notes/a.md',
        serialized: goodBlock,
        data: { label: '   ' },
      });
      return (
        parsed !== null &&
        parsed.path === 'notes/a.md' &&
        parsed.data?.['label'] === 'ok' &&
        wrongBlock === null &&
        badPath === null &&
        badData === null
      );
    } finally {
      dispose();
    }
  }
  if (id === 'recover_references') {
    const dispose = registerPromptReferenceKind({
      kind: 'annotation',
      label: 'Annotation',
      blockSlug: 'before_after',
      recoverFromBlock: (block) => {
        const name = block.children[0] ? block.children[0].attributes['name'] : undefined;
        return name ? { name, path: `notes/${name}` } : null;
      },
    });
    try {
      const block = createDirijenBlockPrompt('before_after');
      block.custom('mention', { attributes: { name: 'a.md' } });
      const raw = `hello ${block.render()} world`;
      const recovered = recoverPromptReferencesFromText(raw);
      const untouched = recoverPromptReferencesFromText('no blocks here');
      const unknown = recoverPromptReferencesFromText('x <dirijen_unknown /> y');
      return (
        recovered.references.length === 1 &&
        recovered.references[0]?.kind === 'annotation' &&
        recovered.references[0]?.name === 'a.md' &&
        recovered.references[0]?.path === 'notes/a.md' &&
        recovered.references[0]?.id.startsWith('serialized-annotation-') === true &&
        recovered.text === 'hello  world' &&
        untouched.text === 'no blocks here' &&
        untouched.references.length === 0 &&
        unknown.text === 'x <dirijen_unknown /> y' &&
        unknown.references.length === 0
      );
    } finally {
      dispose();
    }
  }
  if (id === 'format_context') {
    const file: PromptReference = {
      id: 'f',
      kind: 'file',
      name: 'app.ts',
      detail: '/workspace/src/app.ts:1-2',
      token: '@app.ts:1-2',
      path: '/workspace/src/app.ts',
      range: { start: 1, end: 2 },
      serialized: 'SRC',
    };
    const formatted = formatPromptReferencesContext([file], { cwd: '/workspace' });
    const missing = formatPromptReferencesContext([{ ...file, kind: 'unregistered-kind' }], {
      cwd: '/workspace',
    });
    const dispose = registerPromptReferenceKind({
      kind: 'annotation',
      label: 'Annotation',
      context: {
        group: 'custom_group',
        format: (references) => `custom:${references.map((entry) => entry.name).join(',')}`,
      },
    });
    try {
      const custom = formatPromptReferencesContext([{ ...file, kind: 'annotation', name: 'ann1' }], {
        cwd: '/workspace',
      });
      if (formatted === undefined) return false;
      return (
        formatted.startsWith('<dirijen_referenced_context') &&
        formatted.includes('[1] File: src/app.ts:1-2') &&
        formatted.includes('path: /workspace/src/app.ts') &&
        missing === undefined &&
        formatPromptReferencesContext([], { cwd: '/workspace' }) === undefined &&
        custom === 'custom:ann1'
      );
    } finally {
      dispose();
    }
  }
  if (id === 'prompt_block_roundtrip') {
    const block = createDirijenBlockPrompt('sample_block', { note: ' hi ' });
    block.custom('item', { attributes: { id: '1', flag: true }, body: 'body' });
    const rendered = block.render();
    const parsed = parseDirijenPromptBlock(rendered);
    return (
      rendered.includes('<dirijen_sample_block note="hi">') &&
      rendered.includes('<item id="1" flag="true">') &&
      parsed !== null &&
      parsed.slug === 'sample_block' &&
      parsed.children.length === 1 &&
      parseDirijenPromptBlock('not a block') === null
    );
  }
  return (
    isCoordinationTargetReference({ kind: 'agent-session' }) &&
    !isCoordinationTargetReference({ kind: 'session' }) &&
    !isCoordinationTargetReference({ kind: 'annotation' }) &&
    asRecord(formatPromptReferencesContext([], {})).toString !== undefined
  );
};

export const checkPromptContractCase = (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = evaluate(id);
};

export const promptContractCasesHold = () => lastCase === 'none' || caseHolds;
