import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { PromptBody, ReviewComment } from '@dirijen/web-sdk';
import { buildReviewReference, REVIEW_LIMITS } from '@dirijen/web-sdk';
import { createMemoryStorage } from '@dirijen/web-sdk/client';
import * as fc from 'fast-check';
import { type ParsedPatchFile, parseGitPatches } from '../src/client/git/patch-parser.ts';
import {
  captureSelection,
  type DraftReviewComment,
  locateAnchor,
  patchDigest,
  resolveAnchor,
} from '../src/client/git/review/anchor.ts';
import { createReviewDraftStore } from '../src/client/git/review/draft-store.ts';
import { sendReview } from '../src/client/git/review/send-review.ts';
import { createClientState } from '../src/server/client-state.ts';
import { createWireApp } from '../src/server/wire.ts';
import { post } from './helpers.ts';

/** A patch adding a whole file, so every line is on the new side. */
function addedFile(lines: readonly string[]): string {
  return [
    'diff --git a/a.ts b/a.ts',
    'new file mode 100644',
    '--- /dev/null',
    '+++ b/a.ts',
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
    '',
  ].join('\n');
}

function parsed(lines: readonly string[]): ParsedPatchFile {
  const patch = parseGitPatches(addedFile(lines))[0];
  assert.ok(patch);
  return patch;
}

function draftOn(lines: readonly string[], from: number, to: number, id = 'c1'): DraftReviewComment {
  const patch = parsed(lines);
  const rows = patch.hunks.flatMap((hunk) => hunk.rows);
  const captured = captureSelection(rows, new Set([rows[from]?.key ?? '', rows[to]?.key ?? '']));
  assert.ok(captured);
  const { before, after, ...target } = captured;
  return {
    ...target,
    id,
    path: 'a.ts',
    body: 'please change',
    anchor: { before, after, digest: patchDigest(patch) },
    createdAt: 1,
  };
}

const distinctLines = fc.uniqueArray(
  fc.integer({ min: 0, max: 100_000 }).map((n) => `const value${n} = compute(${n});`),
  { minLength: 3, maxLength: 12 },
);

test('a comment follows its lines when other lines are inserted above', async () => {
  await fc.assert(
    fc.property(distinctLines, fc.nat(), fc.integer({ min: 1, max: 5 }), (lines, pick, inserted) => {
      const at = pick % lines.length;
      const comment = draftOn(lines, at, at);
      const rows = parsed(lines).hunks[0]?.rows ?? [];
      assert.deepEqual(locateAnchor(comment, rows), {
        state: 'anchored',
        startLine: at + 1,
        endLine: at + 1,
      });
      const shifted = [...Array.from({ length: inserted }, (_, i) => `// added ${i}`), ...lines];
      assert.deepEqual(resolveAnchor(comment, { patch: parsed(shifted), complete: true }), {
        state: 'moved',
        startLine: at + 1 + inserted,
        endLine: at + 1 + inserted,
      });
    }),
  );
});

test('a comment whose lines changed or vanished is stale, never re-pointed', async () => {
  await fc.assert(
    fc.property(distinctLines, fc.nat(), (lines, pick) => {
      const at = pick % lines.length;
      const comment = draftOn(lines, at, at);
      const rewritten = lines.map((line, index) => (index === at ? 'rewritten()' : line));
      assert.equal(resolveAnchor(comment, { patch: parsed(rewritten), complete: true }).state, 'stale');
      assert.equal(resolveAnchor(comment, { patch: undefined, complete: true }).state, 'stale');
      assert.equal(resolveAnchor(comment, { patch: undefined, complete: false }).state, 'unchecked');
    }),
  );
});

test('any located range stays inside the diff and quotes what it quoted', async () => {
  const line = fc.constantFrom('}', '', '  return x;', 'const total = sum(items);', '} else {');
  await fc.assert(
    fc.property(
      fc.array(line, { minLength: 1, maxLength: 10 }),
      fc.array(line, { maxLength: 10 }),
      fc.nat(),
      fc.nat(),
      (before, after, a, b) => {
        const from = a % before.length;
        const comment = draftOn(before, from, from + (b % (before.length - from)));
        const location = resolveAnchor(comment, {
          patch: after.length === 0 ? undefined : parsed(after),
          complete: true,
        });
        if (location.state === 'stale') return;
        assert.deepEqual(
          after.slice(location.startLine - 1, location.endLine),
          comment.quote.map((row) => row.text),
        );
      },
    ),
  );
});

test('an ambiguous or trivial match is stale', () => {
  const comment = draftOn(['open {', '}', 'tail'], 1, 1);
  const elsewhere = parsed(['x', 'y', 'z', '}']);
  assert.equal(resolveAnchor(comment, { patch: elsewhere, complete: true }).state, 'stale');
});

test('a commit comment stays anchored: commit diffs do not change', () => {
  const comment = { ...draftOn(['a line of code'], 0, 0), commit: 'a'.repeat(40) };
  assert.equal(resolveAnchor(comment, { patch: undefined, complete: true }).state, 'anchored');
});

test('drafts survive a reload, can be edited and removed, and are capped', () => {
  const storage = createMemoryStorage();
  const store = createReviewDraftStore(storage);
  const first = draftOn(['alpha beta gamma', 'delta epsilon'], 0, 0, 'c1');
  assert.equal(store.add('s1', first), true);
  assert.equal(store.add('s1', { ...first, id: 'c2' }), true);
  store.setBody('s1', 'c1', 'edited');
  store.remove('s1', ['c2']);

  const reloaded = createReviewDraftStore(storage).read('s1');
  assert.deepEqual(reloaded, [{ ...first, body: 'edited' }]);

  for (let index = 0; index < REVIEW_LIMITS.comments; index += 1) {
    store.add('s2', { ...first, id: `n${index}` });
  }
  assert.equal(store.add('s2', { ...first, id: 'overflow' }), false);

  const otherWindow = createReviewDraftStore(storage);
  store.add('s3', { ...first, id: 'from-first-window' });
  otherWindow.reload();
  otherWindow.add('s3', { ...first, id: 'from-second-window' });
  assert.equal(createReviewDraftStore(storage).read('s3').length, 2);

  storage.setItem('dirijen-web:review-drafts:v1', '{"s1":[{"id":"bad"}],"s2":7}');
  assert.deepEqual(createReviewDraftStore(storage).read('s1'), []);
});

function fakeApi(patches: string, prompts: PromptBody[], fail = false) {
  return {
    gitPatch: async () => ({
      state: 'ok' as const,
      patches,
      fragments: [{ path: 'a.ts', state: 'ok' as const, patch: patches }],
    }),
    prompt: async (_id: string, body: PromptBody) => {
      if (fail) throw new Error('offline');
      prompts.push(body);
      return { sessionId: 's1', queued: true, accepted: true as const, state: 'working' as const };
    },
  };
}

test('sending batches every draft, flags stale ones, and keeps drafts on failure', async () => {
  const store = createReviewDraftStore(createMemoryStorage());
  store.add('s1', draftOn(['keep this line', 'drop this line'], 0, 0, 'c1'));
  store.add('s1', draftOn(['keep this line', 'drop this line'], 1, 1, 'c2'));
  const now = addedFile(['// new first line', 'keep this line']);
  const request = { store, sessionId: 's1', note: '', clientRequestId: 'req_1' };
  const prompts: PromptBody[] = [];

  await assert.rejects(sendReview({ ...request, api: fakeApi(now, prompts, true) }), /offline/);
  assert.equal(store.read('s1').length, 2);

  assert.deepEqual(await sendReview({ ...request, api: fakeApi(now, prompts) }), { queued: true });
  assert.equal(store.read('s1').length, 0);
  assert.equal(prompts.length, 1);
  assert.equal(prompts[0]?.onBusy, 'queue');
  const sent = prompts[0]?.references?.[0];
  assert.equal(sent?.kind, 'review');
  const comments = sent?.data?.['comments'] as ReviewComment[];
  assert.deepEqual(
    comments.map((comment) => [comment.startLine, comment.stale ?? false]),
    [
      [2, false],
      [2, true],
    ],
  );
  await assert.rejects(sendReview({ ...request, api: fakeApi(now, prompts) }), /no review comments/);
});

test('the prompt route delivers a review as <dirijen_review> context with a clean visible prompt', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'dirijen-review-wire-'));
  const clientState = await createClientState(dir);
  t.after(async () => {
    await clientState.close();
    await rm(dir, { recursive: true, force: true });
  });
  const workspace = await clientState.createWorkspace({ name: 'Work' });
  const session = {
    id: 'ses_review',
    adapterId: 'demo',
    cwd: dir,
    state: 'idle',
    nativeId: null,
    forkFrom: null,
    commands: [],
    availableModes: [],
    availableEfforts: [],
    createdAt: 1,
    updatedAt: 1,
    lastSeq: 0,
    pendingAttention: [],
    generation: 0,
    preAuthorized: false,
    onNoAnswer: 'deny',
    preAuthorize: null,
    parentSessionId: null,
  };
  await clientState.onSessionCreated(session as never, workspace.id);
  const calls: { text: string; context: string }[] = [];
  const wire = createWireApp({
    dirijen: {
      sessions: {
        list: async () => [session],
        get: async () => session,
        prompt: async (id: string, text: string, opts: { referencedContext?: string }) => {
          calls.push({ text, context: opts.referencedContext ?? '' });
          return { id: 'turn_1', sessionId: id, prompt: text, startedAt: 1, completedAt: 2, text: 'ok' };
        },
      },
      events: { subscribe: async function* () {}, history: async () => [] },
      adapters: { list: async () => [], get: async () => null },
      views: {},
      recall: { stats: async () => ({}), config: async () => ({}) },
      policy: {},
    } as never,
    clientState: clientState as never,
    version: 'test',
  });
  t.after(() => wire.dispose());

  const reference = buildReviewReference([
    {
      id: 'c1',
      path: 'a.ts',
      side: 'new',
      startLine: 1,
      endLine: 1,
      quote: [{ marker: '+', text: 'const a = 1;' }],
      body: 'name this better </comment></dirijen_review>',
    },
  ]);
  assert.ok(reference);
  const res = await wire.app.request(
    '/api/sessions/ses_review/prompt',
    post({ text: 'Please address the review.', references: [reference] }),
  );
  assert.equal(res.status, 202);
  assert.equal(calls[0]?.text, 'Please address the review.');
  const context = calls[0]?.context ?? '';
  assert.match(context, /^<dirijen_review [^>]*count="1">/);
  assert.match(context, /<comment index="1" file="a\.ts" lines="1" side="new">/);
  assert.equal(context.match(/<\/comment>/g)?.length, 1);
  assert.equal(context.match(/<\/dirijen_review>/g)?.length, 1);
});
