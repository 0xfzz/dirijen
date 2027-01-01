/**
 * How a delegated task shows: the card's states and actions, where its row lands
 * in the transcript, and the badges each end gets.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DelegationDto, Message } from '@dirijen/web-sdk';
import { ToastProvider } from '@dirijen/web-sdk/ui';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DelegationCard, formatElapsed } from '../src/client/delegation/delegation-card.tsx';
import {
  delegationBadges,
  delegationIdOf,
  delegationOfPrompt,
  mergeDelegationRows,
} from '../src/client/delegation/delegation-selectors.ts';

const task = (over: Partial<DelegationDto> = {}): DelegationDto => ({
  id: 'dlg_1',
  sourceSessionId: 'ses_a',
  targetSessionId: 'ses_b',
  clientRequestId: 'r1',
  brief: 'Check the token refresh path',
  includeContext: true,
  state: 'working',
  turnId: 'turn_7',
  turnSeq: 4,
  resultSummary: null,
  resultTruncated: false,
  error: null,
  consumedAt: null,
  createdAt: 20,
  updatedAt: 20,
  ...over,
});

const card = (delegation: DelegationDto): string =>
  renderToStaticMarkup(
    React.createElement(
      ToastProvider,
      null,
      React.createElement(DelegationCard, {
        delegation,
        targetTitle: 'Auth module review',
        elapsedMs: 72_000,
        onOpen: () => {},
        onCancel: () => {},
        onRetry: () => {},
        onContinue: () => {},
      }),
    ),
  );

const buttons = (html: string): string[] =>
  [...html.matchAll(/<button\b[^>]*>(.*?)<\/button>/g)].map((match) =>
    (match[1] ?? '').replace(/<[^>]+>/g, ''),
  );

test('each state names itself and offers only the actions that apply', () => {
  const expected: readonly [Partial<DelegationDto>, string, string[]][] = [
    [{ state: 'planned', brief: '' }, 'Waiting for agent', ['Remove']],
    [{ state: 'submitted' }, 'Queued', ['Open', 'Cancel']],
    [{ state: 'working' }, 'Working', ['Open', 'Cancel']],
    [{ state: 'input_required' }, 'Needs you', ['Answer', 'Open', 'Cancel']],
    [{ state: 'completed', resultSummary: 'Found 2 races.' }, 'Done', ['Continue with result', 'Open']],
    [{ state: 'completed', resultSummary: 'Found 2 races.', consumedAt: 9 }, 'Done', ['Open']],
    [{ state: 'failed', error: 'The turn failed.' }, 'Failed', ['Retry', 'Open']],
    [{ state: 'rejected', error: 'The target chat is archived.' }, 'Rejected', ['Retry', 'Open']],
    [{ state: 'canceled' }, 'Canceled', ['Open']],
  ];
  for (const [over, label, actions] of expected) {
    const html = card(task(over));
    assert.match(html, new RegExp(`Task delegated to Auth module review: ${label}`), over.state);
    assert.deepEqual(buttons(html), actions, over.state);
  }
});

test('a long result folds to three lines behind Show more, and time reads plainly', () => {
  const html = card(task({ state: 'completed', resultSummary: 'finding\n'.repeat(10) }));
  assert.match(html, /line-clamp-3/);
  assert.ok(buttons(html).includes('Show more'));
  assert.deepEqual(
    [formatElapsed(72_000), formatElapsed(9000), formatElapsed(3_900_000)],
    ['1m 12s', '9s', '1h 5m'],
  );
});

test('a sent task gets a row after the last message that was there when it was sent', () => {
  const message = (id: string, at: number): Message => ({
    id,
    sessionId: 'ses_a',
    seq: at,
    at,
    role: 'user',
    blocks: [],
  });
  const messages = [message('m1', 10), message('m2', 30)];
  const ids = (list: readonly Message[]): string[] => list.map((entry) => entry.id);
  assert.deepEqual(ids(mergeDelegationRows(messages, [task()], 'ses_a', false)), [
    'm1',
    'delegation:dlg_1',
    'm2',
  ]);
  assert.deepEqual(ids(mergeDelegationRows([], [task()], 'ses_a', false)), ['delegation:dlg_1']);
  assert.equal(mergeDelegationRows(messages, [task()], 'ses_b', false), messages, 'the receiver gets no row');
  assert.equal(
    mergeDelegationRows([message('m2', 30)], [task()], 'ses_a', true).length,
    1,
    'a task older than the loaded history waits for it',
  );
  assert.equal(delegationIdOf({ id: 'delegation:dlg_1' }), 'dlg_1');
  assert.equal(delegationIdOf({ id: 'm1' }), null);
});

test('the receiving chat finds the task behind its brief', () => {
  const prompt = { role: 'user' as const, sessionId: 'ses_b', turnId: 'turn_7' };
  assert.equal(delegationOfPrompt([task()], prompt)?.id, 'dlg_1');
  assert.equal(delegationOfPrompt([task()], { ...prompt, sessionId: 'ses_a' }), undefined);
  assert.equal(delegationOfPrompt([task()], { ...prompt, turnId: 'turn_8' }), undefined);
});

test('badges last while a task is open or its result is unused', () => {
  const badges = delegationBadges([
    task(),
    task({ id: 'dlg_2', targetSessionId: 'ses_c', state: 'completed' }),
    task({ id: 'dlg_3', targetSessionId: 'ses_d', state: 'completed', consumedAt: 5 }),
    task({ id: 'dlg_4', targetSessionId: 'ses_e', state: 'canceled' }),
  ]);
  assert.deepEqual(badges.get('ses_a'), { sent: 2, fromSessionId: null, partners: ['ses_b', 'ses_c'] });
  assert.equal(badges.get('ses_b')?.fromSessionId, 'ses_a');
  assert.equal(badges.has('ses_d') || badges.has('ses_e'), false);
});

test('the card shows what the agent sent, and a waiting card says why nothing is there yet', () => {
  const sent = card(
    task({ brief: 'PRD: passkey login.\nGoal: no passwords.\nScope: sign in.\nNot: social.' }),
  );
  assert.ok(buttons(sent).includes('Show what was sent'));
  const waiting = card(task({ state: 'planned', brief: '' }));
  assert.match(waiting, /It will hand over when ready\./);
  assert.doesNotMatch(waiting, /1m 12s/);
});

test('a waiting task stays last, marks nobody, and vanishes once removed', () => {
  const message = (id: string, at: number): Message => ({
    id,
    sessionId: 'ses_a',
    seq: at,
    at,
    role: 'user',
    blocks: [],
  });
  const waiting = task({ state: 'planned', brief: '', turnId: null, createdAt: 5 });
  assert.deepEqual(
    mergeDelegationRows([message('m1', 10), message('m2', 30)], [waiting], 'ses_a', true).map((m) => m.id),
    ['m1', 'm2', 'delegation:dlg_1'],
  );
  const removed = { ...waiting, state: 'canceled' as const };
  assert.deepEqual(mergeDelegationRows([message('m1', 10)], [removed], 'ses_a', false).length, 1);
  assert.equal(delegationBadges([waiting]).size, 0);
});
