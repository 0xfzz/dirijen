/**
 * Plugins act like a user, never like the system (plan T-17, DEC-09).
 *
 * A plugin may add to or change the user message. No route may reach a system prompt. The protocol has no
 * system-prompt field at all, so this holds while two things stay true, and each has a test:
 *  1. no code in the repository sets a system prompt;
 *  2. with every plugin seam switched on at once, a harness receives only the known option fields.
 */

import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  newPreparedSession,
  type ProbeHost,
  sendPrompt,
  setAgentMode,
  withProbeHost,
} from './plugin-probe-host.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const PROBES = join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'plugin-probes');

/** Spellings of "set the system prompt" across the harnesses this repository wraps. */
const SYSTEM_PROMPT_WRITE =
  /(append-?system-?prompt|system[_-]?prompt|systemPrompt|developer[_-]?instructions|base[_-]?instructions|systemInstruction)/i;

function sourceFiles(dir: string, found: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, found);
    else if (/\.(ts|tsx|mjs)$/.test(name) && !/\.(test|property\.test)\.ts$/.test(name)) found.push(full);
  }
  return found;
}

test('no code in the repository sets a system prompt', () => {
  const roots = ['packages', 'plugins'].flatMap((top) =>
    readdirSync(join(ROOT, top))
      .map((name) => join(ROOT, top, name, 'src'))
      .filter((dir) => {
        try {
          return statSync(dir).isDirectory();
        } catch {
          return false;
        }
      }),
  );
  const hits = roots
    .flatMap((dir) => sourceFiles(dir))
    .filter((file) => SYSTEM_PROMPT_WRITE.test(readFileSync(file, 'utf8')))
    .map((file) => relative(ROOT, file));
  assert.deepEqual(
    hits,
    [],
    'a system prompt write was added; plugins must never be able to reach it. Add a probe before adding code.',
  );
});

/**
 * Every field a harness can be handed. Adding one to `RunOptions` fails the test below on purpose:
 * decide whether a plugin can reach it, and add a probe, before widening this list.
 */
const KNOWN_RUN_FIELDS = new Set([
  'sessionId',
  'cwd',
  'prompt',
  'model',
  'permissionMode',
  'addDirs',
  'resume',
  'fork',
  'mcpServers',
  'attachments',
  'outputSchema',
  'effort',
  'signal',
  'env',
  'attention',
]);

async function allSeamsOn(host: ProbeHost) {
  assert.equal((await setAgentMode(host, 'auto-board', 'auto-write')).status, 200);
  const { id, launch } = await newPreparedSession(host);
  const turn = await sendPrompt(host, id, 'add a task, please-rewrite it');
  return { launch, turn };
}

test('with the gate, session contributions and Auto cards all on, a harness gets only known fields', async () => {
  const dirs = [join(PROBES, 'gate'), join(PROBES, 'session-contrib'), join(PROBES, 'auto', 'board')];
  await withProbeHost('probe-all', dirs, async (host) => {
    const { launch, turn } = await allSeamsOn(host);

    for (const field of [...Object.keys(launch), ...Object.keys(turn)]) {
      assert.ok(KNOWN_RUN_FIELDS.has(field), `unexpected field handed to a harness: ${field}`);
    }
    // The three seams did act, through the channels a user also has.
    assert.match(turn.prompt, /rewritten by probe/, 'the gate rewrote the user message');
    assert.match(turn.prompt, /dirijen_plugin_index/, 'the card index travels in the user message');
    assert.equal(launch.env?.['PROBE_FLAG'], 'on', 'a plugin env var reached the launch environment');
    assert.ok((launch.mcpServers ?? []).some((spec) => spec.name === 'probe-mcp'));
  });
});

test('with no rewrite and no Auto mode, a plugin adds nothing around what the user typed', async () => {
  await withProbeHost('probe-keys', [join(PROBES, 'gate')], async (host) => {
    const { id } = await newPreparedSession(host);
    const turn = await sendPrompt(host, id, 'plain request');
    // Core may prepend its own blocks (built-in skills); the user's text is last and no plugin block appears.
    assert.ok(turn.prompt.endsWith('plain request'));
    assert.doesNotMatch(turn.prompt, /dirijen_plugin_index|dirijen_plugin_mentions|probe/i);
  });
});
