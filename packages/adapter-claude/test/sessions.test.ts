/**
 * Reading the words that name a Claude session.
 *
 * The shapes are taken from real transcripts on this machine. The two sources the
 * original code read had almost stopped existing: `type:"summary"` appears zero
 * times in 474 files, and user `message.content` is a block array in 2,936 cases
 * against 43 plain strings — so before this, nearly every imported session had no
 * title and showed a bare uuid.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeSpec } from '../src/claude.ts';
import { encodeProjectDir, titleOf } from '../src/claude-sessions.ts';

const line = (value: unknown): string => JSON.stringify(value);

test('the first prompt names the session', () => {
  const text = [
    line({ type: 'session-owner', sessionId: 'abc' }),
    line({ type: 'last-prompt', lastPrompt: 'Reply with exactly: pong' }),
    line({ type: 'last-prompt', lastPrompt: 'a much later prompt' }),
  ].join('\n');
  // The FIRST one: it is what the conversation was started for, which is how a
  // person recognises a session in a list.
  assert.equal(titleOf(text), 'Reply with exactly: pong');
});

test('a user message whose content is a block array still names it', () => {
  const text = line({ type: 'user', message: { content: [{ type: 'text', text: 'fix the build' }] } });
  assert.equal(titleOf(text), 'fix the build');
});

test('a tool result is not a title', () => {
  const text = line({
    type: 'user',
    message: { content: [{ type: 'tool_result', content: 'grep output here' }] },
  });
  assert.equal(titleOf(text), undefined);
});

test('a summary line wins when a build writes one', () => {
  const text = [
    line({ type: 'last-prompt', lastPrompt: 'raw prompt' }),
    line({ type: 'summary', summary: 'Polished title' }),
  ].join('\n');
  assert.equal(titleOf(text), 'Polished title');
});

test('newlines collapse and long prompts are truncated', () => {
  assert.equal(titleOf(line({ type: 'last-prompt', lastPrompt: 'one\ntwo' })), 'one two');
  const long = titleOf(line({ type: 'last-prompt', lastPrompt: 'x'.repeat(200) }));
  assert.equal(long?.length, 80);
  assert.ok(long?.endsWith('...'));
});

test('nothing to name yields undefined, not an empty string', () => {
  assert.equal(titleOf(''), undefined);
  assert.equal(titleOf('not json at all'), undefined);
  assert.equal(titleOf(line({ type: 'last-prompt', lastPrompt: '   ' })), undefined);
});

test('the project directory encoding matches the store on disk', () => {
  // Verified against ~/.claude/projects on this machine: every character that is
  // not alphanumeric becomes "-", which is how the store names a project folder.
  assert.equal(
    encodeProjectDir('/home/user/projects/example/repo'),
    '-home-user-projects-research-dirijen-repo',
  );
});

test('the claude spec lists native sessions', () => {
  assert.equal(typeof claudeSpec.nativeSessions, 'function');
});
