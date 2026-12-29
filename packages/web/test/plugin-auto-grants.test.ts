/**
 * Auto mode end to end against a real host and real plugins: a plain prompt can use a plugin the user
 * switched on, destructive tools still need a mention, one job has one Auto plugin, and nothing changes
 * for a plugin left in mention mode.
 */

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildPluginMentionReference } from '@dirijen/web-sdk';
import { compilePluginMentions } from '../src/server/routes/mentions/plugin-mentions.ts';
import { type Booted, boot } from './helpers.ts';

const AUTO_DIR = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'plugin-probes', 'auto');
let sessionCounter = 0;

async function withHost(body: (booted: Booted) => Promise<void>): Promise<void> {
  const booted = await boot({ pluginSources: [{ type: 'workspace', dir: AUTO_DIR }] });
  try {
    await body(booted);
  } finally {
    await booted.dispose();
  }
}

const setMode = (booted: Booted, id: string, mode: string) =>
  booted.call(`/api/plugins/${id}/agent-mode`, { method: 'PUT', body: JSON.stringify({ mode }) });

/** Compile one prompt exactly as the web route does, for a fresh synthetic session. */
async function compile(booted: Booted, references: Record<string, unknown>[] = [], sessionId?: string) {
  const dispatcher = booted.server.plugins.agentToolDispatcher;
  sessionCounter += 1;
  const id = sessionId ?? `ses_auto_${sessionCounter}`;
  const compiled = await compilePluginMentions({
    sessionId: id,
    references,
    proseText: 'add a task for the login bug',
    dispatcher,
  });
  const authorize = (plugin: string, tool: string, readOnly: boolean) =>
    dispatcher.grantStore.isAuthorized(id, plugin, tool, readOnly);
  return { compiled, authorize, sessionId: id };
}

test('mention mode (the default) changes nothing: no grant, no index, same text', async () => {
  await withHost(async (booted) => {
    const { compiled, authorize } = await compile(booted);
    assert.equal(compiled.mentionBlock, undefined);
    assert.equal(compiled.text, 'add a task for the login bug');
    const decision = authorize('auto-board', 'task_add', false);
    assert.equal(decision.allowed, false);
    assert.equal(!decision.allowed && decision.code, 'PLUGIN_NOT_MENTIONED');
  });
});

test('auto-write lets a plain prompt read and make safe writes, never delete', async () => {
  await withHost(async (booted) => {
    assert.equal((await setMode(booted, 'auto-board', 'auto-write')).status, 200);
    const { compiled, authorize } = await compile(booted);
    assert.equal(compiled.text, 'add a task for the login bug', 'the user words are untouched');
    assert.match(compiled.mentionBlock ?? '', /dirijen_plugin_index/);
    assert.match(compiled.mentionBlock ?? '', /tasks\.board/);
    assert.equal(authorize('auto-board', 'board_list', true).allowed, true);
    assert.equal(authorize('auto-board', 'task_add', false).allowed, true);
    const destructive = authorize('auto-board', 'task_delete', false);
    assert.equal(destructive.allowed, false);
    assert.equal(!destructive.allowed && destructive.code, 'PLUGIN_TOOL_NOT_AUTHORIZED');
  });
});

test('auto-read allows reads only', async () => {
  await withHost(async (booted) => {
    assert.equal((await setMode(booted, 'auto-board', 'auto-read')).status, 200);
    const { authorize } = await compile(booted);
    assert.equal(authorize('auto-board', 'board_list', true).allowed, true);
    assert.equal(authorize('auto-board', 'task_add', false).allowed, false);
  });
});

test('the card index is sent once, again after a reset, and a rejected prompt does not hide it', async () => {
  await withHost(async (booted) => {
    await setMode(booted, 'auto-board', 'auto-write');
    const store = booted.server.plugins.agentToolDispatcher.autoModes;
    assert.ok(store);
    const first = await compile(booted);
    assert.match(first.compiled.mentionBlock ?? '', /dirijen_plugin_index/);
    const second = await compile(booted, [], first.sessionId);
    assert.equal(second.compiled.mentionBlock, undefined, 'an unchanged index is not repeated');
    assert.equal(
      second.authorize('auto-board', 'task_add', false).allowed,
      true,
      'grants still apply every turn',
    );
    store.resetIndex(first.sessionId);
    const third = await compile(booted, [], first.sessionId);
    assert.match(third.compiled.mentionBlock ?? '', /dirijen_plugin_index/);
    third.compiled.rollback?.rollback();
    const fourth = await compile(booted, [], first.sessionId);
    assert.match(
      fourth.compiled.mentionBlock ?? '',
      /dirijen_plugin_index/,
      'a rolled-back prompt re-sends it',
    );
  });
});

test('one job has one Auto plugin: a rival is refused until the first steps aside', async () => {
  await withHost(async (booted) => {
    assert.equal((await setMode(booted, 'auto-board', 'auto-write')).status, 200);
    const refused = await setMode(booted, 'auto-rival', 'auto-write');
    assert.equal(refused.status, 409);
    assert.match(JSON.stringify(refused.body), /already belongs to Auto plugin auto-board/);
    assert.equal((await setMode(booted, 'auto-board', 'mention')).status, 200);
    assert.equal((await setMode(booted, 'auto-rival', 'auto-write')).status, 200);
  });
});

test('mentioning the rival wins: the Auto plugin that shares its job gets nothing that turn', async () => {
  await withHost(async (booted) => {
    await setMode(booted, 'auto-board', 'auto-write');
    const mention = buildPluginMentionReference({ id: 'auto-rival' });
    assert.ok(mention);
    const { authorize } = await compile(booted, [mention as unknown as Record<string, unknown>]);
    assert.equal(authorize('auto-board', 'task_add', false).allowed, false);
    assert.equal(
      authorize('auto-rival', 'task_add', false).allowed,
      true,
      'the mention grants the rival itself',
    );
  });
});

test('a plugin with no agent block cannot be switched to Auto', async () => {
  await withHost(async (booted) => {
    const refused = await setMode(booted, 'auto-plain', 'auto-read');
    assert.equal(refused.status, 409);
    assert.match(JSON.stringify(refused.body), /no agent block/);
  });
});

test('modes persist in a host-owned file and show in the agent-tools list', async () => {
  await withHost(async (booted) => {
    await setMode(booted, 'auto-board', 'auto-read');
    const list = await booted.call('/api/plugins/agent-tools');
    const board = (list.body.plugins as Array<Record<string, unknown>>).find((p) => p['id'] === 'auto-board');
    assert.equal(board?.['autoMode'], 'auto-read');
    assert.ok(board);
    assert.deepEqual((board['agent'] as { claims: string[] }).claims, ['tasks.board']);
    const saved = JSON.parse(await readFile(join(booted.stateDir, 'plugin-auto-modes.json'), 'utf8'));
    assert.deepEqual(saved, { 'auto-board': 'auto-read' });
  });
});

test('a disabled plugin gets no Auto grant', async () => {
  await withHost(async (booted) => {
    await setMode(booted, 'auto-board', 'auto-write');
    assert.equal((await booted.call('/api/plugins/auto-board/disable', { method: 'POST' })).status, 200);
    const { compiled, authorize } = await compile(booted);
    assert.equal(compiled.mentionBlock, undefined);
    assert.equal(authorize('auto-board', 'task_add', false).allowed, false);
  });
});
