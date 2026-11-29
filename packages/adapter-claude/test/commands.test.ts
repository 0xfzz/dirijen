/**
 * Slash commands, proved against a real capture: claude advertises its catalogue
 * on the `system/init` line, which also carries the session id.
 */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { replayMapLine } from '@dirijen/core/adapter';
import { claudeSpec } from '../src/claude.ts';

const CLAUDE_RUN = new URL('./fixtures/claude-run.ndjson', import.meta.url).pathname;

test('claude — the captured init line advertises its slash commands', async () => {
  const text = await readFile(CLAUDE_RUN, 'utf8');
  const mapLine = replayMapLine(claudeSpec);

  let started = 0;
  const commands: string[] = [];
  for (const line of text.trim().split('\n')) {
    for (const event of await mapLine(line)) {
      if (event.type === 'session.started') started += 1;
      if (event.type === 'commands') commands.push(...event.commands.map((c) => c.name));
    }
  }

  assert.equal(started, 1, 'the session is still announced exactly once');
  assert.ok(commands.length > 50, `the real catalogue is large, got ${commands.length}`);
  assert.ok(commands.includes('compact'), 'a well-known builtin command is present');
  assert.ok(commands.includes('skill-doctor'), 'a real entry from this capture is present');
  // A namespaced name is legal — only whitespace disqualifies one.
  assert.ok(commands.includes('anthropic-skills:pdf'));
});

test('claude — names are advertised with no invented descriptions', async () => {
  const text = await readFile(CLAUDE_RUN, 'utf8');
  const mapLine = replayMapLine(claudeSpec);
  for (const line of text.trim().split('\n')) {
    for (const event of await mapLine(line)) {
      if (event.type !== 'commands') continue;
      for (const command of event.commands) {
        assert.equal(command.description, '', 'claude gives names only; we do not guess');
        assert.equal(command.input, undefined);
      }
    }
  }
});
