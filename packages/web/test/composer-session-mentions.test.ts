/**
 * `@session:` composer mentions and transcript session pills.
 *
 * Covers the frozen wire spec the parallel server/web-sdk workers implement:
 * search hits, the `session`-kind PromptReference shape, and the `@session:<label>`
 * token.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { composePromptWithReferences, type PromptReference } from '@dirijen/web-sdk';
import {
  buildSessionPromptReference,
  createSessionMentionProviderLogic,
  findMentionMatch,
  findSessionMentionMatch,
  findSessionMentionTokens,
  isSessionPromptReference,
  parseSessionSearchHits,
  type SessionSearchHit,
  sessionMentionSessionId,
  sessionMentionToken,
  sessionReferenceOf,
  sessionSearchTerm,
} from '../src/client/composer/completion-logic.ts';
import { createCallSessionSearch } from '../src/client/composer/session-mention-provider.tsx';
import { adapterStatusText } from '../src/client/thread/controls/adapter-info.ts';

/** A `WireClient.call`-shaped fake transport returning a fixed payload. */
function fakeCall(impl: (method: string, path: string, body?: unknown) => unknown) {
  return async <T>(method: string, path: string, body?: unknown): Promise<T> => impl(method, path, body) as T;
}

const HIT: SessionSearchHit = {
  sessionId: 'ses_42',
  adapterId: 'beta',
  title: 'Fix the auth bug',
  cwd: '/workspace/example',
  updatedAt: 1_700_000_000_000,
  nativeId: null,
  score: 2.5,
  snippets: [{ seq: 3, role: 'user', excerpt: 'auth fails on refresh' }],
};

test('session mention triggers on @session: and @ses_ only', () => {
  assert.deepEqual(findSessionMentionMatch('ask @session:', 13), { start: 4, end: 13, query: 'session:' });
  assert.deepEqual(findSessionMentionMatch('ask @session:fix', 16), {
    start: 4,
    end: 16,
    query: 'session:fix',
  });
  assert.deepEqual(findSessionMentionMatch('see @ses_4', 10), { start: 4, end: 10, query: 'ses_4' });
  assert.equal(findSessionMentionMatch('ask @se', 7), null);
  assert.equal(findSessionMentionMatch('ask @session', 12), null);
  assert.equal(findSessionMentionMatch('ask @src/app.ts', 15), null);
  // Word-boundary rule is shared with file mentions: emails never trigger.
  assert.equal(findSessionMentionMatch('mail@ses_42', 11), null);
  assert.equal(sessionSearchTerm('session:fix'), 'fix');
  assert.equal(sessionSearchTerm('ses_42'), 'ses_42');
  assert.equal(sessionSearchTerm('SESSION:Fix'), 'Fix');
});

test('file mention match excludes session triggers but keeps files', () => {
  assert.equal(findMentionMatch('ask @session:fix', 16), null);
  assert.equal(findMentionMatch('ask @ses_42', 11), null);
  assert.deepEqual(findMentionMatch('open (@src/ap', 13), { start: 6, end: 13, query: 'src/ap' });
  assert.equal(findMentionMatch('email@domain', 12), null);
});

test('session provider searches debounced terms, applies the token, and fires onSelect', async () => {
  const queries: Array<{ q: string; limit?: number }> = [];
  const selected: SessionSearchHit[] = [];
  const provider = createSessionMentionProviderLogic(
    async (q, opts) => {
      queries.push(opts?.limit !== undefined ? { q, limit: opts.limit } : { q });
      return [HIT, { ...HIT, sessionId: 'ses_43', title: 'Other work' }];
    },
    { onSelect: (hit) => selected.push(hit) },
  );
  assert.equal(provider.id, 'sessions');
  assert.equal(provider.debounceMs, 150);

  const match = provider.match('ask @session:auth', 17);
  assert.ok(match);
  const items = await provider.loadItems(match);
  assert.deepEqual(queries, [{ q: 'auth', limit: 10 }]);
  assert.equal(items.length, 2);
  assert.equal(provider.keyOf(items[0] as SessionSearchHit), 'ses_42');

  const applied = provider.apply(HIT, match, 'ask @session:auth please');
  assert.deepEqual(applied, { text: 'ask @session:Fix-the-auth-bug please', caret: 29 });

  provider.onAccept?.(HIT, match);
  assert.deepEqual(selected, [HIT]);

  assert.equal(provider.emptyMessage(true), 'Searching sessions…');
  assert.equal(provider.emptyMessage(false), 'No matching sessions found.');

  // `@session:` with no term yet must not hit the endpoint (it requires `q`).
  const emptyMatch = provider.match('ask @session:', 13);
  assert.ok(emptyMatch);
  assert.deepEqual(await provider.loadItems(emptyMatch), []);
});

test('buildSessionPromptReference produces the frozen session-kind shape without digest text', () => {
  assert.equal(sessionMentionToken('Fix the auth bug'), '@session:Fix-the-auth-bug');
  assert.equal(sessionMentionToken('  '), '@session:session');

  const ref = buildSessionPromptReference(HIT);
  assert.ok(ref);
  assert.equal(ref.kind, 'session');
  assert.equal(ref.sessionId, 'ses_42');
  assert.equal(ref.adapterId, 'beta');
  assert.equal(ref.excerpt, 'auth fails on refresh');
  assert.equal(ref.token, '@session:Fix-the-auth-bug');
  assert.equal(ref.name, 'Fix the auth bug');
  assert.equal(ref.detail, 'ses_42');
  assert.equal(ref.context, 'beta');
  assert.equal(ref.snippet, 'auth fails on refresh');
  // Serialized is only the token: the server prepends the digest on submit,
  // so no excerpt/digest text leaks into the visible composed prompt.
  assert.equal(ref.serialized, '@session:Fix-the-auth-bug');

  const titleless = buildSessionPromptReference({ sessionId: 'ses_9', adapterId: 'alpha' });
  assert.ok(titleless);
  assert.equal(titleless.token, '@session:ses_9');
  assert.equal(titleless.excerpt, undefined);

  assert.equal(buildSessionPromptReference({ sessionId: ' ', adapterId: 'alpha' }), null);

  // Defensive readers accept the shape as a plain PromptReference.
  const asPrompt: PromptReference = ref;
  assert.equal(isSessionPromptReference(asPrompt), true);
  assert.deepEqual(sessionReferenceOf(asPrompt), {
    sessionId: 'ses_42',
    adapterId: 'beta',
    excerpt: 'auth fails on refresh',
  });

  // Current web-sdk compose keeps the @session: token readable in transcript text.
  const composed = composePromptWithReferences('Ask about @session:Fix-the-auth-bug now', [asPrompt]);
  assert.match(composed, /@session:Fix-the-auth-bug/);
  assert.doesNotMatch(composed, /auth fails on refresh/);
});

test('createCallSessionSearch hits the frozen endpoint and parses hits defensively', async () => {
  const calls: Array<{ method: string; path: string }> = [];
  const search = createCallSessionSearch(
    fakeCall((method, path) => {
      calls.push({ method, path });
      return [
        HIT,
        { sessionId: 7 },
        null,
        { sessionId: 'ses_1', adapterId: 'alpha', snippets: [{ excerpt: 'x' }, { nope: true }] },
      ];
    }),
  );
  const hits = await search('auth bug', { limit: 10 });
  assert.deepEqual(calls, [{ method: 'GET', path: '/api/sessions/search?q=auth+bug&limit=10' }]);
  assert.equal(hits.length, 2);
  assert.equal(hits[0]?.sessionId, 'ses_42');
  assert.deepEqual(hits[1]?.snippets, [{ excerpt: 'x' }]);

  const wrapped = createCallSessionSearch(fakeCall(() => ({ hits: [HIT] })));
  assert.equal((await wrapped('ses_42'))[0]?.sessionId, 'ses_42');

  const noTransport = createCallSessionSearch(undefined);
  assert.deepEqual(await noTransport('anything'), []);

  assert.deepEqual(parseSessionSearchHits('nope'), []);
  assert.deepEqual(parseSessionSearchHits(null), []);
});

test('transcript session tokens parse labels, ids, and sentence punctuation', () => {
  const text = 'Compare @session:Fix-the-auth-bug with @session:ses_42. Also @ses_7 please.';
  const tokens = findSessionMentionTokens(text);
  assert.equal(tokens.length, 3);
  assert.deepEqual(
    tokens.map((t) => [t.label, t.sessionId]),
    [
      ['Fix-the-auth-bug', null],
      ['ses_42', 'ses_42'],
      ['ses_7', 'ses_7'],
    ],
  );
  assert.equal(text.slice(tokens[0]?.start, tokens[0]?.end), '@session:Fix-the-auth-bug');
  assert.equal(tokens[1]?.raw, '@session:ses_42');

  assert.deepEqual(findSessionMentionTokens('mail@session:ses_42'), []);
  assert.deepEqual(findSessionMentionTokens('no mentions here'), []);
  assert.equal(sessionMentionSessionId('ses_42'), 'ses_42');
  assert.equal(sessionMentionSessionId('Fix-auth'), null);
  assert.equal(sessionMentionSessionId('ses_'), null);
});

test('adapter status text reports probe and quota honestly', () => {
  assert.equal(
    adapterStatusText({ probe: null, quota: { reportable: false } }),
    'probe unknown · quota not reported',
  );
  assert.equal(
    adapterStatusText({
      probe: {
        installed: true,
        binary: 'beta',
        version: '1',
        auth: { state: 'authenticated', mode: 'api-key' },
      },
      quota: { reportable: true },
    }),
    'installed · quota reported live',
  );
  assert.equal(
    adapterStatusText({ probe: { installed: false, reason: 'missing binary' }, quota: { reportable: true } }),
    'not installed — missing binary · quota reported live',
  );
});
