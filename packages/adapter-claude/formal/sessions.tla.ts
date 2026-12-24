/**
 * DIRECT — exercises the pure Claude session-head seam
 * `packages/adapter-claude/src/claude-sessions-pure.ts` (`encodeProjectDir`,
 * `describeHead`, `titleOf`, `sessionCwdScope`, `nativeIdFromTranscriptFile`),
 * which `packages/adapter-claude/src/claude-sessions.ts` re-exports and
 * delegates to.
 *
 * State: `scenario` selects one representative transcript head / scope branch.
 * Bounds: literal scenario enum; one input per state.
 * No constraints or symmetry reductions.
 * Exclusions: filesystem directory scans, byte-capped file reads, mtime sorting.
 *
 * @covers packages/adapter-claude/src/claude-sessions.ts packages/adapter-claude/src/claude-sessions-pure.ts
 */
import {
  describeHead,
  encodeProjectDir,
  nativeIdFromTranscriptFile,
  sessionCwdScope,
  titleOf,
} from '../src/claude-sessions-pure.ts';

type Scenario =
  | 'encode_posix'
  | 'encode_dots'
  | 'head_summary_wins'
  | 'head_last_prompt_wins'
  | 'head_user_string'
  | 'head_user_blocks'
  | 'head_tool_result_only'
  | 'head_blank_summary'
  | 'head_cwd_first_valid'
  | 'head_bad_lines_skipped'
  | 'head_truncates_title'
  | 'scope_explicit_wins'
  | 'scope_falls_back'
  | 'native_from_file'
  | 'native_not_transcript';

let scenario: Scenario = 'head_summary_wins';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

const jsonl = (...items: unknown[]): string => items.map((item) => JSON.stringify(item)).join('\n');

export const sessionRulesHold = () => {
  if (scenario === 'encode_posix') return encodeProjectDir('/home/user/work') === '-home-user-work';
  if (scenario === 'encode_dots') return encodeProjectDir('/workspace/a.b_c') === '-workspace-a-b-c';
  if (scenario === 'scope_explicit_wins') return sessionCwdScope('/explicit', '/described') === '/explicit';
  if (scenario === 'scope_falls_back') return sessionCwdScope(undefined, '/described') === '/described';
  if (scenario === 'native_from_file') return nativeIdFromTranscriptFile('abc-1.jsonl') === 'abc-1';
  if (scenario === 'native_not_transcript') return nativeIdFromTranscriptFile('abc.txt') === undefined;

  if (scenario === 'head_summary_wins') {
    const head = describeHead(
      jsonl(
        { type: 'summary', summary: 'Summary title' },
        { type: 'last-prompt', lastPrompt: 'Prompt title' },
        { type: 'user', message: { role: 'user', content: 'user text' } },
        { type: 'user', cwd: '/workspace/work' },
      ),
    );
    return head.title === 'Summary title' && head.cwd === '/workspace/work';
  }
  if (scenario === 'head_last_prompt_wins') {
    const head = describeHead(
      jsonl(
        { type: 'last-prompt', lastPrompt: 'Prompt title' },
        { type: 'user', message: { role: 'user', content: 'user text' } },
      ),
    );
    return head.title === 'Prompt title' && titleOf(jsonl({ type: 'last-prompt', lastPrompt: 'P' })) === 'P';
  }
  if (scenario === 'head_user_string') {
    return (
      describeHead(jsonl({ type: 'user', message: { role: 'user', content: '  plain prompt  ' } })).title ===
      'plain prompt'
    );
  }
  if (scenario === 'head_user_blocks') {
    const head = describeHead(
      jsonl({
        type: 'user',
        message: {
          role: 'user',
          content: [
            { type: 'tool_result', content: 'tool out' },
            { type: 'text', text: 'block prompt' },
          ],
        },
      }),
    );
    return head.title === 'block prompt';
  }
  if (scenario === 'head_tool_result_only') {
    const head = describeHead(
      jsonl({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'out' }] } }),
    );
    return head.title === undefined && head.cwd === undefined;
  }
  if (scenario === 'head_blank_summary') {
    return describeHead(jsonl({ type: 'summary', summary: '   ' })).title === undefined;
  }
  if (scenario === 'head_cwd_first_valid') {
    const head = describeHead(
      jsonl(
        { type: 'user', cwd: '   ' },
        { type: 'user', cwd: 7 },
        { type: 'user', cwd: '/workspace/first' },
        { type: 'user', cwd: '/workspace/second' },
      ),
    );
    return head.cwd === '/workspace/first';
  }
  if (scenario === 'head_bad_lines_skipped') {
    const head = describeHead(
      `${jsonl({ type: 'summary', summary: 'Good' })}\nnot json\n[1,2,3]\n${jsonl({ type: 'user', cwd: '/workspace/x' })}`,
    );
    return head.title === 'Good' && head.cwd === '/workspace/x';
  }
  const long = 'a'.repeat(120);
  const title = describeHead(jsonl({ type: 'summary', summary: long })).title ?? '';
  return title.length === 80 && title.endsWith('...') && title.startsWith('aaa');
};
