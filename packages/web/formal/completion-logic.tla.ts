/**
 * DIRECT — exercises `packages/web/src/client/composer/completion-logic.ts`
 * (mention/slash matching, session tokens/references, search-hit parsing,
 * session mention tokens, and the slash/file/session provider contracts).
 *
 * State: `lastCase` selects one of 31 completion scenarios; `caseHolds` records
 * the async-evaluated result in the action.
 * Bounds: fixed literal prompts, cursors, commands, files, sessions, search
 * results, and malformed search responses.
 * Properties: `@` matches require a word boundary and reject `@session:` /
 * `@ses_` queries in the file matcher while session matching accepts only those
 * triggers; slash matching requires a leading `/`, no whitespace/newline, and
 * commands present; token/reference builders trim labels, preserve excerpts,
 * reject empty ids, and shape native-session details; search-hit parsing
 * accepts arrays and `{hits}` wrappers while dropping invalid rows/snippets;
 * rendered-prose token scanning strips sentence-final periods and exposes id
 * labels; slash/file/session providers filter, apply edits/caret placement,
 * preserve active-session pinning, and degrade search failures to empty results.
 * Exclusions: React autocomplete UI, debounce scheduling, network transport,
 * filesystem indexing, clipboard/DOM selection.
 */
import type { Command, FsFileEntry, PromptReference, Session } from '@dirijen/web-sdk';
import {
  buildSessionPromptReference,
  buildSessionPromptReferenceFromSession,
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
  sessionToSessionSearchHit,
} from '../src/client/composer/completion-logic.ts';

type CaseId =
  | 'mention_basic'
  | 'mention_boundary_paren'
  | 'mention_no_boundary'
  | 'mention_after_space'
  | 'mention_session_rejected_for_files'
  | 'mention_ses_rejected_for_files'
  | 'session_match_basic'
  | 'session_match_case'
  | 'session_search_term'
  | 'slash_valid'
  | 'slash_disabled'
  | 'slash_space'
  | 'slash_newline'
  | 'slash_not_start'
  | 'parent_dir'
  | 'session_token_label'
  | 'session_token_empty'
  | 'session_reference'
  | 'session_reference_native'
  | 'session_reference_empty'
  | 'parse_hits_array'
  | 'parse_hits_wrapper'
  | 'parse_hits_invalid'
  | 'reference_helpers'
  | 'mention_tokens'
  | 'provider_slash'
  | 'provider_files'
  | 'provider_files_no_session'
  | 'provider_sessions_active_empty_query'
  | 'provider_sessions_search_and_pin'
  | 'provider_sessions_search_failure';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const commands: readonly Command[] = [
  { name: 'help', description: 'Show help', input: { hint: '<query>' } },
  { name: 'clear', description: 'Clear transcript' },
];

const session = (id: string, title?: string): Session =>
  ({
    id,
    adapterId: 'a1',
    cwd: '/w',
    title,
    updatedAt: 1,
  }) as unknown as Session;

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'mention_basic') {
    const match = findMentionMatch('hello @fi', 9);
    return match !== null && match.start === 6 && match.end === 9 && match.query === 'fi';
  }
  if (id === 'mention_boundary_paren') {
    const match = findMentionMatch('(@fi', 4);
    return match !== null && match.start === 1 && match.end === 4 && match.query === 'fi';
  }
  if (id === 'mention_no_boundary') {
    return findMentionMatch('a@fi', 4) === null;
  }
  if (id === 'mention_after_space') {
    const match = findMentionMatch('hello @fi there', 9);
    return match !== null && match.start === 6 && match.end === 9 && match.query === 'fi';
  }
  if (id === 'mention_session_rejected_for_files') {
    return findMentionMatch('@session:fix', 12) === null && isSessionMentionQuery('session:fix');
  }
  if (id === 'mention_ses_rejected_for_files') {
    return findMentionMatch('@ses_abc', 8) === null && isSessionMentionQuery('ses_abc');
  }
  if (id === 'session_match_basic') {
    const match = findSessionMentionMatch('@session:fix', 12);
    return match !== null && match.start === 0 && match.end === 12 && match.query === 'session:fix';
  }
  if (id === 'session_match_case') {
    const match = findSessionMentionMatch('@SESSION:Fix', 12);
    return match !== null && match.query === 'SESSION:Fix' && sessionSearchTerm('SESSION:Fix') === 'Fix';
  }
  if (id === 'session_search_term') {
    return sessionSearchTerm('ses_42') === 'ses_42' && sessionSearchTerm('session:abc') === 'abc';
  }
  if (id === 'slash_valid') {
    const match = findSlashMatch('/mo', true);
    return match !== null && match.start === 0 && match.end === 3 && match.query === 'mo';
  }
  if (id === 'slash_disabled') return findSlashMatch('/mo', false) === null;
  if (id === 'slash_space') return findSlashMatch('/mo x', true) === null;
  if (id === 'slash_newline') return findSlashMatch('/mo\nx', true) === null;
  if (id === 'slash_not_start') return findSlashMatch('x /mo', true) === null;
  if (id === 'parent_dir') {
    return parentDirOf('a/b/c.ts') === 'a/b' && parentDirOf('c.ts') === '' && parentDirOf('/c.ts') === '';
  }
  if (id === 'session_token_label') return sessionMentionToken('  Fix auth!  ') === '@session:Fix-auth';
  if (id === 'session_token_empty') return sessionMentionToken('!!!') === '@session:session';
  if (id === 'session_reference') {
    const ref = buildSessionPromptReference({
      sessionId: 's1',
      adapterId: 'a1',
      title: 'My Session',
      cwd: '/w',
      updatedAt: 1,
      nativeId: 'n1',
      snippets: [{ excerpt: 'hi' }],
    });
    return (
      ref !== null &&
      ref.id === 'session:s1' &&
      ref.kind === 'session' &&
      ref.name === 'My Session' &&
      ref.detail === 's1' &&
      ref.token === '@session:My-Session' &&
      ref.serialized === '@session:My-Session' &&
      ref.sessionId === 's1' &&
      ref.adapterId === 'a1' &&
      ref.excerpt === 'hi' &&
      ref.snippet === 'hi'
    );
  }
  if (id === 'session_reference_native') {
    const ref = buildSessionPromptReference({
      sessionId: 'native:abc',
      adapterId: 'a1',
      cwd: '/w',
      nativeId: 'n1',
    });
    return (
      ref !== null &&
      ref.id === 'session:native:abc' &&
      ref.name === 'n1' &&
      ref.detail === 'n1' &&
      ref.token === '@session:n1' &&
      ref.nativeId === 'n1' &&
      ref.cwd === '/w'
    );
  }
  if (id === 'session_reference_empty') {
    return buildSessionPromptReference({ sessionId: '   ', adapterId: 'a1' }) === null;
  }
  if (id === 'parse_hits_array') {
    const hits = parseSessionSearchHits([
      null,
      { sessionId: ' ', adapterId: 'a1' },
      {
        sessionId: 's1',
        adapterId: 'a1',
        title: 'T',
        snippets: [{ excerpt: 'ok', seq: 2, role: 'assistant' }, { bad: true }, { excerpt: 3 }],
      },
    ]);
    const hit = hits[0];
    const snippet = hit?.snippets?.[0];
    return (
      hits.length === 1 &&
      hit !== undefined &&
      hit.sessionId === 's1' &&
      hit.adapterId === 'a1' &&
      hit.snippets?.length === 1 &&
      snippet?.seq === 2 &&
      snippet?.excerpt === 'ok'
    );
  }
  if (id === 'parse_hits_wrapper') {
    const hits = parseSessionSearchHits({ hits: [{ sessionId: 's2', adapterId: 'a2' }] });
    const hit = hits[0];
    return hits.length === 1 && hit !== undefined && hit.sessionId === 's2' && hit.snippets?.length === 0;
  }
  if (id === 'parse_hits_invalid') {
    return (
      parseSessionSearchHits(null).length === 0 &&
      parseSessionSearchHits({}).length === 0 &&
      parseSessionSearchHits('x').length === 0
    );
  }
  if (id === 'reference_helpers') {
    const ref = {
      id: 'session:s1',
      kind: 'session',
      name: 'S',
      detail: 's1',
      token: '@session:S',
      path: 's1',
      sessionId: 's1',
      adapterId: 'a1',
      excerpt: 'ex',
      serialized: '@session:S',
    } as unknown as PromptReference;
    const badKind = { ...ref, kind: 'file' } as unknown as PromptReference;
    const badId = { ...ref, sessionId: '  ' } as unknown as PromptReference;
    const parsed = sessionReferenceOf(ref);
    return (
      parsed !== null &&
      parsed.sessionId === 's1' &&
      parsed.adapterId === 'a1' &&
      parsed.excerpt === 'ex' &&
      isSessionPromptReference(ref) &&
      !isSessionPromptReference(badKind) &&
      sessionReferenceOf(badId) === null
    );
  }
  if (id === 'mention_tokens') {
    const tokens = findSessionMentionTokens('@session:ses_42. hi @ses_99');
    return (
      tokens.length === 2 &&
      tokens[0]?.label === 'ses_42' &&
      tokens[0].sessionId === 'ses_42' &&
      tokens[0].start === 0 &&
      tokens[0].end === 15 &&
      tokens[1]?.label === 'ses_99' &&
      tokens[1].start === 20 &&
      tokens[1].end === 27 &&
      sessionMentionSessionId('ses_99') === 'ses_99' &&
      sessionMentionSessionId('other') === null
    );
  }
  if (id === 'provider_slash') {
    const provider = createSlashCommandProviderLogic(commands);
    const match = provider.match('/he', 3);
    if (match === null) return false;
    const items = await provider.loadItems(match);
    const applied = provider.apply(commands[0] as Command, match, '/he');
    const clearApplied = provider.apply(commands[1] as Command, match, '/he');
    return (
      items.length === 1 &&
      items[0]?.name === 'help' &&
      applied.text === '/help ' &&
      applied.caret === 6 &&
      clearApplied.text === '/clear' &&
      clearApplied.caret === 6 &&
      provider.shouldAcceptTabOrEnter?.(commands[0] as Command, '/help') === false &&
      provider.shouldAcceptTabOrEnter?.(commands[0] as Command, '/he') === true
    );
  }
  if (id === 'provider_files') {
    let resolved = '';
    const client = {
      fsFiles: async () => ({
        root: '/w',
        query: 'a.ts',
        files: [{ name: 'a.ts', relPath: 'a.ts', mentionPath: 'a.ts', fullPath: '/w/a.ts' }],
        truncated: false,
      }),
    };
    const provider = createWorkspaceFileProviderLogic(
      client as never,
      { cwd: '/w', workspaceId: 'w1' },
      (query) => {
        resolved = query;
      },
    );
    const match = provider.match('@fi', 3);
    if (match === null) return false;
    const items = await provider.loadItems(match);
    const applied = provider.apply(items[0] as FsFileEntry, match, '@fi');
    const appliedAfterSpace = provider.apply(items[0] as FsFileEntry, match, '@fi x');
    return (
      items.length === 1 &&
      items[0]?.mentionPath === 'a.ts' &&
      resolved === 'a.ts' &&
      applied.text === '@a.ts ' &&
      applied.caret === 6 &&
      appliedAfterSpace.text === '@a.ts x' &&
      appliedAfterSpace.caret === 5
    );
  }
  if (id === 'provider_files_no_session') {
    const provider = createWorkspaceFileProviderLogic(
      { fsFiles: async () => ({ files: [] }) } as never,
      undefined,
    );
    return (
      provider.match('@fi', 3) === null &&
      (await provider.loadItems({ start: 0, end: 3, query: 'fi' })).length === 0
    );
  }
  if (id === 'provider_sessions_active_empty_query') {
    let called = 0;
    const active = { sessionId: 's1', adapterId: 'a1', title: 'Active' };
    const provider = createSessionMentionProviderLogic(
      async () => {
        called += 1;
        return [];
      },
      { activeSession: active },
    );
    const match = provider.match('@session:', 9);
    if (match === null) return false;
    const items = await provider.loadItems(match);
    return called === 0 && items.length === 1 && items[0]?.sessionId === 's1';
  }
  if (id === 'provider_sessions_search_and_pin') {
    const active = { sessionId: 's1', adapterId: 'a1', title: 'Active' };
    const hits = [
      { sessionId: 's2', adapterId: 'a1', title: 'Fix two' },
      { sessionId: 's1', adapterId: 'a1', title: 'Active', snippets: [{ excerpt: 'snip' }] },
      { sessionId: 's3', adapterId: 'a1', title: 'Fix three' },
    ];
    let seenQuery = '';
    const provider = createSessionMentionProviderLogic(
      async (query) => {
        seenQuery = query;
        return hits;
      },
      { activeSession: active },
    );
    const match = provider.match('@session:fix', 12);
    if (match === null) return false;
    const items = await provider.loadItems(match);
    const applied = provider.apply(hits[0] as never, match, '@session:fix');
    return (
      seenQuery === 'fix' &&
      items.length === 3 &&
      items[0]?.sessionId === 's1' &&
      items[0]?.snippets?.[0]?.excerpt === 'snip' &&
      items[1]?.sessionId === 's2' &&
      applied.text === '@session:Fix-two ' &&
      applied.caret === 17
    );
  }
  if (id === 'provider_sessions_search_failure') {
    const provider = createSessionMentionProviderLogic(async () => {
      throw new Error('offline');
    });
    const match = provider.match('@session:fix', 12);
    if (match === null) return false;
    const items = await provider.loadItems(match);
    const noMatch = provider.match('@fi', 3);
    return items.length === 0 && noMatch === null;
  }
  return (
    sessionToSessionSearchHit(session('s1', 'T')).sessionId === 's1' &&
    buildSessionPromptReferenceFromSession(session('s1', 'T')) !== null
  );
};

export const checkCompletionCase = async (id: CaseId) => {
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const completionCasesHold = () => lastCase === 'none' || caseHolds;
