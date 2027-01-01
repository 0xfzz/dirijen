/**
 * DIRECT — exercises the pure composer modules
 * `packages/web/src/client/composer/{mention-sources,reference-chip}.ts`
 * (`findMentionPaletteMatch`, `buildAgentProfileReference`,
 * `buildSessionAttachReference`, `recallReferenceForSessionItem`,
 * `BUILTIN_MENTION_SOURCES`, `referenceChipVariants`).
 *
 * State: `lastCase` selects one of 9 composer scenarios; `caseHolds` records
 * the evaluated result.
 * Actions: `checkComposerCase`.
 * Bounds: fixed literal palette texts/cursors, catalog profile fixtures,
 * session fixtures, three fake fs entries (file/dir/root), one fake fsFiles call
 * per source-load case.
 * Properties: `composerCasesHold` — the `@` palette match requires a word
 * boundary and valid cursor, reports the exact span/query with `plain` prefix
 * and term, and accepts `@session:` text as a plain file query (unlike the
 * session mention matcher in `completion-logic.tla.ts`); profile references
 * stamp kind/profile/adapter/model/costTier and sanitized agent options while
 * rejecting blank profile ids; session attach references trim title/fallback
 * to id, slugify the agent name and preserve session/adapter ids; recall
 * references only build for session rows; the files source matches only plain
 * queries, requests with cwd/workspaceId/limit (20 for path-like, 16
 * otherwise), returns empty without cwd/fsFiles, maps directories with trailing
 * slash labels/tokens and non-file items to null references; reference chip
 * variants produce the base classes plus default tone/layout and each declared
 * tone/layout class set.
 * Exclusions: React autocomplete/popover rendering, debounce/caret DOM code
 * (`completion-logic.tla.ts` covers matching/apply logic), plugin completion
 * providers, CVA class-merging internals beyond declared variants.
 */
import type { FsFileEntry, Session } from '@dirijen/web-sdk';
import {
  BUILTIN_MENTION_SOURCES,
  buildAgentProfileReference,
  buildSessionAttachReference,
  findMentionPaletteMatch,
  recallReferenceForSessionItem,
} from '../src/client/composer/mention-sources.ts';
import { referenceChipVariants } from '../src/client/composer/reference-chip.ts';

type CaseId =
  | 'palette_boundaries'
  | 'palette_rejects'
  | 'palette_empty_query'
  | 'profile_reference'
  | 'profile_reference_minimal'
  | 'session_attach_reference'
  | 'recall_reference'
  | 'files_source_load'
  | 'files_source_references'
  | 'chip_variants';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const session = (id: string, title?: string): Session =>
  ({
    id,
    adapterId: 'a1',
    cwd: '/work',
    state: 'idle',
    updatedAt: 1,
    ...(title !== undefined ? { title } : {}),
  }) as unknown as Session;

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'palette_boundaries') {
    const basic = findMentionPaletteMatch('hello @fi', 9);
    const paren = findMentionPaletteMatch('(@fi', 4);
    const quote = findMentionPaletteMatch('"@fi', 4);
    const comma = findMentionPaletteMatch(',@fi', 4);
    const afterTerm = findMentionPaletteMatch('hello @fi there', 9);
    const sessionQuery = findMentionPaletteMatch('@session:fix', 12);
    const sesQuery = findMentionPaletteMatch('@ses_abc', 8);
    return (
      basic !== null &&
      basic.start === 6 &&
      basic.end === 9 &&
      basic.query === 'fi' &&
      basic.prefix === 'plain' &&
      basic.term === 'fi' &&
      paren !== null &&
      paren.start === 1 &&
      quote !== null &&
      quote.start === 1 &&
      comma !== null &&
      comma.start === 1 &&
      afterTerm !== null &&
      afterTerm.start === 6 &&
      afterTerm.end === 9 &&
      sessionQuery !== null &&
      sessionQuery.prefix === 'plain' &&
      sessionQuery.term === 'session:fix' &&
      sesQuery !== null &&
      sesQuery.term === 'ses_abc'
    );
  }
  if (id === 'palette_rejects') {
    return (
      findMentionPaletteMatch('a@fi', 4) === null &&
      findMentionPaletteMatch('hello', 5) === null &&
      findMentionPaletteMatch('', 0) === null &&
      findMentionPaletteMatch('@fi', 0) === null &&
      findMentionPaletteMatch('@fi', 3) !== null &&
      findMentionPaletteMatch('@fi', 4) === null
    );
  }
  if (id === 'palette_empty_query') {
    const empty = findMentionPaletteMatch('hello @', 7);
    const leading = findMentionPaletteMatch('@', 1);
    return (
      empty !== null &&
      empty.start === 6 &&
      empty.end === 7 &&
      empty.query === '' &&
      empty.term === '' &&
      leading !== null &&
      leading.start === 0 &&
      leading.query === ''
    );
  }
  if (id === 'profile_reference') {
    const ref = buildAgentProfileReference({
      id: 'prof-1',
      adapterId: 'a1',
      title: 'Reviewer',
      model: 'model-x',
      costTier: 'economy',
      effort: 'high',
      permissionMode: 'auto',
    } as never);
    const opts = ref?.agentOptions as
      | { role?: string; name?: string; workspaceMode?: string; effort?: string; permissionMode?: string }
      | undefined;
    return (
      ref !== null &&
      ref.kind === 'agent-profile' &&
      ref.name === 'prof-1' &&
      ref.token === '@spawn:prof-1' &&
      ref.path === 'prof-1' &&
      ref.profileId === 'prof-1' &&
      ref.adapterId === 'a1' &&
      ref.model === 'model-x' &&
      ref.costTier === 'economy' &&
      opts?.role === 'Reviewer' &&
      opts?.name === 'prof-1' &&
      opts?.workspaceMode === 'shared' &&
      opts?.effort === 'high' &&
      opts?.permissionMode === 'auto' &&
      typeof ref.detail === 'string' &&
      ref.detail.includes('prof-1') &&
      ref.detail.includes('a1:model-x') &&
      ref.detail.includes('economy')
    );
  }
  if (id === 'profile_reference_minimal') {
    const minimal = buildAgentProfileReference({
      id: 'bare',
      adapterId: 'a1',
      title: '',
      model: null,
      costTier: 'standard',
    } as never);
    const blank = buildAgentProfileReference({ id: '   ', adapterId: 'a1' } as never);
    const minOpts = minimal?.agentOptions as { role?: string; workspaceMode?: string } | undefined;
    return (
      minimal !== null &&
      minimal.name === 'bare' &&
      minOpts?.role === 'bare' &&
      minOpts?.workspaceMode === 'shared' &&
      minimal.detail.includes('a1:fixed') &&
      minimal.detail.includes('standard') &&
      !('effort' in (minimal.agentOptions ?? {})) &&
      !('permissionMode' in (minimal.agentOptions ?? {})) &&
      blank === null
    );
  }
  if (id === 'session_attach_reference') {
    const titled = buildSessionAttachReference({ id: 's1', adapterId: 'a1', title: 'Fix Login!' });
    const untitled = buildSessionAttachReference({ id: 's2', adapterId: 'a1' });
    return (
      titled !== null &&
      titled.kind === 'agent-session' &&
      titled.name === 'Fix Login!' &&
      titled.token === '@agent:Fix-Login' &&
      titled.path === 's1' &&
      titled.sessionId === 's1' &&
      titled.adapterId === 'a1' &&
      titled.agentOptions?.role === 'peer' &&
      titled.agentOptions?.name === 'fix-login' &&
      untitled !== null &&
      untitled.name === 's2' &&
      untitled.token === '@agent:s2' &&
      untitled.agentOptions?.name === 's2'
    );
  }
  if (id === 'recall_reference') {
    const withTitle = recallReferenceForSessionItem({
      kind: 'agent-session',
      session: session('s1', '  Recall me  '),
      title: 'Recall me',
      attached: false,
      otherRun: false,
      current: false,
      disabled: false,
    });
    const noTitle = recallReferenceForSessionItem({
      kind: 'agent-session',
      session: session('s2'),
      title: 's2',
      attached: false,
      otherRun: false,
      current: false,
      disabled: false,
    });
    return (
      withTitle !== null &&
      withTitle.kind === 'session' &&
      withTitle.sessionId === 's1' &&
      withTitle.name === 'Recall me' &&
      noTitle !== null &&
      noTitle.sessionId === 's2' &&
      noTitle.name === 's2'
    );
  }
  if (id === 'files_source_load') {
    const source = BUILTIN_MENTION_SOURCES[0];
    if (source === undefined) return false;
    const calls: Array<Record<string, unknown>> = [];
    const files: FsFileEntry[] = [
      { kind: 'file', name: 'a.ts', relPath: 'src/a.ts', fullPath: '/w/src/a.ts', mentionPath: 'src/a.ts' },
      { kind: 'directory', name: 'dir', relPath: 'dir', fullPath: '/w/dir', mentionPath: 'dir' },
    ];
    const ctx = {
      client: {
        fsFiles: async (input: Record<string, unknown>) => {
          calls.push(input);
          return { files };
        },
      },
      session: session('s1', 'One'),
      search: async () => [],
    };
    const plain = await source.load({ start: 0, end: 0, query: '', prefix: 'plain', term: '' }, ctx as never);
    await source.load({ start: 0, end: 5, query: 'src/', prefix: 'plain', term: 'src/' }, ctx as never);
    const noSession = await source.load({ start: 0, end: 1, query: 'a', prefix: 'plain', term: 'a' }, {
      client: { fsFiles: async () => ({ files }) },
      search: async () => [],
    } as never);
    const noClient = await source.load({ start: 0, end: 1, query: 'a', prefix: 'plain', term: 'a' }, {
      client: {},
      session: session('s1'),
      search: async () => [],
    } as never);
    return (
      plain.length === 2 &&
      calls.length === 2 &&
      calls[0]?.['cwd'] === '/work' &&
      calls[0]?.['limit'] === 16 &&
      !('q' in (calls[0] ?? {})) &&
      calls[1]?.['limit'] === 20 &&
      calls[1]?.['q'] === 'src/' &&
      calls[1]?.['workspaceId'] === undefined &&
      noSession.length === 0 &&
      noClient.length === 0 &&
      !source.match({ start: 0, end: 1, query: 'x', prefix: 'session', term: 'x' })
    );
  }
  if (id === 'files_source_references') {
    const source = BUILTIN_MENTION_SOURCES[0];
    if (source === undefined || source.itemToReference === undefined) return false;
    const directoryRef = source.itemToReference(
      {
        kind: 'file',
        file: { kind: 'directory', name: 'dir', relPath: 'dir', fullPath: '/w/dir/', mentionPath: 'dir/' },
      },
      { start: 0, end: 1, query: '', prefix: 'plain', term: '' },
    );
    const fileRef = source.itemToReference(
      {
        kind: 'file',
        file: {
          kind: 'file',
          name: 'a.ts',
          relPath: 'src/a.ts',
          fullPath: '/w/src/a.ts',
          mentionPath: 'src/a.ts',
        },
      },
      { start: 0, end: 1, query: '', prefix: 'plain', term: '' },
    );
    const invalid = source.itemToReference(
      { kind: 'agent-profile', profile: {} as never, disabled: false },
      { start: 0, end: 1, query: '', prefix: 'plain', term: '' },
    );
    return (
      directoryRef !== null &&
      directoryRef.kind === 'directory' &&
      directoryRef.name === 'dir/' &&
      directoryRef.detail === '/w/dir/' &&
      directoryRef.path === '/w/dir/' &&
      directoryRef.token === '@dir/' &&
      fileRef !== null &&
      fileRef.kind === 'file' &&
      fileRef.name === 'a.ts' &&
      fileRef.detail === '/w/src/a.ts' &&
      fileRef.path === '/w/src/a.ts' &&
      fileRef.token === '@src/a.ts' &&
      invalid === null
    );
  }
  if (id === 'chip_variants') {
    const base = referenceChipVariants();
    const agent = referenceChipVariants({ tone: 'agent', layout: 'inline' });
    const warning = referenceChipVariants({ tone: 'warning', layout: 'bar' });
    return (
      base.includes('inline-flex') &&
      base.includes('rounded-md') &&
      base.includes('hover:bg-muted/80') &&
      base.includes('max-w-full') &&
      agent.includes('bg-muted') &&
      agent.includes('hover:bg-muted/80') &&
      agent.includes('max-w-60') &&
      warning.includes('border-warning-border') &&
      warning.includes('max-w-full') &&
      warning !== base &&
      agent !== warning
    );
  }
  return false;
};

export const checkComposerCase = async (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const composerCasesHold = () => lastCase === 'none' || caseHolds;
