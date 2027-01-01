/**
 * The running-background strip's data: which task blocks still say `running`,
 * deduped by id, plus the task block's own expandable details — the surface
 * that answers "what is inside that background command, and is it really
 * still running?" without a devtools session. The strip itself is an in-flow
 * line between transcript and composer (like the other SessionPane alerts),
 * never a floating overlay over the text.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { Block, Message } from '@dirijen/web-sdk';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RunningBackgroundStrip } from '../src/client/thread/running-background-strip.tsx';
import { formatElapsed, runningBackgroundTasks } from '../src/client/thread/running-tasks.ts';
import { TaskBlockView } from '../src/client/transcript/task-block.tsx';

const message = (id: string, at: number, blocks: Block[]): Message =>
  ({ id, sessionId: 'ses_1', seq: 0, at, role: 'assistant', blocks }) as Message;

test('runningBackgroundTasks lists only still-running tasks, deduped by id, oldest first', () => {
  const tasks = runningBackgroundTasks([
    message('m1', 1000, [
      { type: 'task', taskId: 'sh-1', title: 'sleep 30 && echo done', kind: 'shell', status: 'running' },
      { type: 'task', taskId: 'sh-2', kind: 'shell', status: 'ok' },
    ]),
    message('m2', 2000, [
      { type: 'text', text: 'working' },
      { type: 'task', taskId: 'sh-3', kind: 'shell', status: 'running' },
    ]),
    // A duplicated copy of sh-1 (native-history merge): listed once.
    message('m3', 3000, [
      { type: 'task', taskId: 'sh-1', title: 'sleep 30 && echo done', kind: 'shell', status: 'running' },
    ]),
  ]);

  assert.deepEqual(
    tasks.map((task) => [task.taskId, task.messageId, task.startedAt]),
    [
      ['sh-3', 'm2', 2000],
      ['sh-1', 'm3', 3000],
    ],
  );
  assert.equal(tasks[1]?.title, 'sleep 30 && echo done');
  assert.deepEqual(runningBackgroundTasks([]), []);
  assert.deepEqual(
    runningBackgroundTasks([message('m', 1, [{ type: 'task', taskId: 'x', status: 'failed' }])]),
    [],
    'finished tasks never pin the bar',
  );
});

test('formatElapsed renders seconds, minutes, and hours compactly', () => {
  assert.equal(formatElapsed(0), '0s');
  assert.equal(formatElapsed(45_000), '45s');
  assert.equal(formatElapsed(125_000), '2m 05s');
  assert.equal(formatElapsed(3_720_000), '1h 02m');
  assert.equal(formatElapsed(-5_000), '0s', 'clock skew never renders negative');
});

test('a running task with no command or output yet is still expandable and identified', () => {
  const html = renderToStaticMarkup(
    createElement(TaskBlockView, {
      block: { type: 'task', taskId: 'sh-bg1', kind: 'shell', status: 'running' },
      startedAt: Date.now() - 1000,
    }),
  );
  assert.match(html, /data-block="task"/);
  assert.match(html, /data-task-id="sh-bg1"/);
  assert.match(html, /sh-bg1/);
  assert.match(html, /shell/);
  assert.doesNotMatch(html, /disabled/, 'a running task must open to explain itself, output or not');
});

test('a finished task with nothing to show stays a plain row', () => {
  const html = renderToStaticMarkup(
    createElement(TaskBlockView, {
      block: { type: 'task', taskId: 'sh-done', kind: 'shell', status: 'ok' },
    }),
  );
  assert.match(html, /disabled/, 'no command, no output, not running: nothing to expand');
});

test('the strip is in flow in SessionPane and states the live-vs-stale diagnosis in one line', () => {
  const strip = readFileSync(
    new URL('../src/client/thread/running-background-strip.tsx', import.meta.url),
    'utf8',
  );
  assert.match(strip, /data-ui="running-background-strip"/);
  assert.match(
    strip,
    /no turn is running — a finish may have been lost/,
    'idle + still-running reads as stale',
  );
  assert.match(strip, /turn held open for it/, 'busy + running reads as genuinely live');
  assert.match(strip, /Mark cancelled/, 'stale strips offer the treatment, not a dead Stop button');

  const pane = readFileSync(new URL('../src/client/thread/session-pane.tsx', import.meta.url), 'utf8');
  assert.match(pane, /<RunningBackgroundStrip/, 'the strip renders in the pane flow, like the waiting strip');

  const transcript = readFileSync(
    new URL('../src/client/thread/transcript-view.tsx', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(
    transcript,
    /running-background-bar/,
    'nothing pins a card over the transcript tail or the composer any more',
  );
});

test('the strip renders the stale treatment and withholds it while a turn is running', () => {
  const task = {
    messageId: 'm1',
    taskId: 'sh-1',
    title: 'sleep 30 && echo done',
    kind: 'shell',
    startedAt: Date.now() - 49_000,
  };

  const stale = renderToStaticMarkup(
    createElement(RunningBackgroundStrip, {
      tasks: [task],
      busy: false,
      onView: () => undefined,
      onMarkCancelled: async () => undefined,
    }),
  );
  assert.match(stale, /Background tasks look stale \(1\)/);
  assert.match(stale, /no turn is running/);
  assert.match(stale, /data-stale="true"/);
  assert.match(stale, /Mark cancelled/, 'stale offers to mark the tasks cancelled');
  assert.match(stale, />View</);

  const live = renderToStaticMarkup(
    createElement(RunningBackgroundStrip, {
      tasks: [task],
      busy: true,
      onView: () => undefined,
      onMarkCancelled: async () => undefined,
    }),
  );
  assert.match(live, /Background running \(1\)/);
  assert.match(live, /turn held open for it/);
  assert.match(live, /49s/, 'the oldest age is the live signal');
  assert.doesNotMatch(live, /Mark cancelled/, 'a live task is stopped by ending its turn, not marked');
});

test('the task expansion explains itself: command, ids, age, and the no-output case', () => {
  const source = readFileSync(new URL('../src/client/transcript/task-block.tsx', import.meta.url), 'utf8');
  assert.match(source, /\$ <\/span>/, 'the command is shown as a shell prompt line in the output box');
  assert.match(source, /Task ID/, 'the task id is shown explicitly');
  assert.match(source, /running for/, 'a running task shows its live age');
  assert.match(source, /No output reported yet/, 'silence is stated, not left as a blank expansion');
});
