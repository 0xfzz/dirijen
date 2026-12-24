/**
 * DIRECT — exercises the pure Claude transcript/history seams
 * `packages/adapter-claude/src/claude-transcript-pure.ts`
 * (`parseClaudeTranscript`, `sanitizeClaudeText`) and
 * `packages/adapter-claude/src/claude-history-pure.ts` (`foldTranscript`,
 * `isSafeClaudeNativeId`, `isSafeClaudeArtifactId`), which
 * `claude-transcript.ts` / `claude-history.ts` re-export and delegate to.
 *
 * State: `scenario` selects one representative JSONL log / guard input.
 * Bounds: literal scenario enum; one input per state.
 * No constraints or symmetry reductions.
 * Exclusions: filesystem transcript lookup and reads, artifact file writing,
 * base64 payload byte fidelity (artifact ids are checked, not file bytes),
 * local-timezone timestamp parsing (lines omit timestamps).
 *
 * @covers packages/adapter-claude/src/claude-transcript.ts packages/adapter-claude/src/claude-transcript-pure.ts packages/adapter-claude/src/claude-history.ts packages/adapter-claude/src/claude-history-pure.ts
 */
import { foldTranscript, isSafeClaudeArtifactId, isSafeClaudeNativeId } from '../src/claude-history-pure.ts';
import { parseClaudeTranscript, sanitizeClaudeText } from '../src/claude-transcript-pure.ts';

type Scenario =
  | 't_empty'
  | 't_discard_meta'
  | 't_user_text'
  | 't_user_noise_only'
  | 't_user_exact_hide'
  | 't_assistant_merge'
  | 't_assistant_separate'
  | 't_tool_result_ok'
  | 't_tool_result_failed'
  | 't_tool_result_orphan'
  | 't_compact_summary'
  | 't_system_message'
  | 't_thinking'
  | 't_redacted_thinking'
  | 't_artifact_image'
  | 't_tool_read_sanitize'
  | 't_model_and_usage'
  | 't_sanitize_text'
  | 'guard_bad_native'
  | 'guard_good_native'
  | 'guard_bad_artifact'
  | 'guard_good_artifact'
  | 'fold_history';

let scenario: Scenario = 't_user_text';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

const jsonl = (...items: unknown[]): string => items.map((item) => JSON.stringify(item)).join('\n');

type AnyBlock = Record<string, unknown>;
const blocksOf = (message: { blocks: unknown[] }): AnyBlock[] => message.blocks as AnyBlock[];

const transcript = () => {
  if (scenario === 't_empty') return jsonl();
  if (scenario === 't_discard_meta') {
    return jsonl(
      { type: 'progress', message: { role: 'user', content: 'x' } },
      { type: 'user', isSidechain: true, message: { role: 'user', content: 'x' } },
      { type: 'user', isMeta: true, message: { role: 'user', content: 'x' } },
    );
  }
  if (scenario === 't_user_text') {
    return jsonl({ type: 'user', message: { role: 'user', content: ' hello ' } });
  }
  if (scenario === 't_user_noise_only') {
    return jsonl({
      type: 'user',
      message: { role: 'user', content: '<system-reminder>hidden</system-reminder>' },
    });
  }
  if (scenario === 't_user_exact_hide') {
    return jsonl({ type: 'user', message: { role: 'user', content: 'Continue from where you left off.' } });
  }
  if (scenario === 't_assistant_merge') {
    return jsonl(
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'hello' }] } },
      {
        type: 'assistant',
        message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] },
      },
    );
  }
  if (scenario === 't_assistant_separate') {
    return jsonl(
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'one' }] } },
      { type: 'assistant', message: { id: 'm2', content: [{ type: 'text', text: 'two' }] } },
    );
  }
  if (scenario === 't_tool_result_ok' || scenario === 't_tool_result_failed') {
    return jsonl(
      {
        type: 'assistant',
        message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] },
      },
      {
        type: 'user',
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 't1',
              is_error: scenario === 't_tool_result_failed',
              content: 'trace output',
            },
          ],
        },
      },
    );
  }
  if (scenario === 't_tool_result_orphan') {
    return jsonl({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'missing', content: 'orphan out' }],
      },
    });
  }
  if (scenario === 't_compact_summary') {
    return jsonl({
      type: 'user',
      isCompactSummary: true,
      message: { role: 'user', content: 'line one\nline two' },
    });
  }
  if (scenario === 't_system_message') {
    return jsonl(
      { type: 'system', subtype: 'compact_boundary' },
      { type: 'system', subtype: 'notice', content: 'system note' },
    );
  }
  if (scenario === 't_thinking') {
    return jsonl(
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'thinking', thinking: '   ' }] } },
      { type: 'assistant', message: { id: 'm2', content: [{ type: 'thinking', thinking: 'deep thought' }] } },
    );
  }
  if (scenario === 't_redacted_thinking') {
    return jsonl({
      type: 'assistant',
      message: { id: 'm1', content: [{ type: 'redacted_thinking' }] },
    });
  }
  if (scenario === 't_artifact_image') {
    const source = { type: 'base64', media_type: 'image/png', data: 'AAAA' };
    return jsonl(
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'image', source }] } },
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'image', source }] } },
    );
  }
  if (scenario === 't_tool_read_sanitize') {
    return jsonl(
      {
        type: 'assistant',
        message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Read', input: {} }] },
      },
      {
        type: 'user',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 't1', content: '1→alpha\n2→beta' }],
        },
      },
    );
  }
  if (scenario === 't_model_and_usage') {
    return jsonl({
      type: 'assistant',
      message: {
        id: 'm1',
        model: 'claude-x',
        content: [{ type: 'text', text: 'hi' }],
        usage: {
          input_tokens: 10,
          output_tokens: 4,
          cache_read_input_tokens: 5,
          cache_creation_input_tokens: 1,
          output_tokens_details: { thinking_tokens: 2 },
        },
      },
    });
  }
  if (scenario === 't_sanitize_text') {
    return jsonl({
      type: 'assistant',
      message: { id: 'm1', content: [{ type: 'text', text: 'a\x1b[31mb\r' }] },
    });
  }
  return jsonl();
};

export const transcriptRulesHold = () => {
  if (!scenario.startsWith('t_')) return true;
  const parsed = parseClaudeTranscript(transcript(), 'sess');
  const messages = parsed.messages;

  if (
    scenario === 't_empty' ||
    scenario === 't_discard_meta' ||
    scenario === 't_user_noise_only' ||
    scenario === 't_user_exact_hide'
  ) {
    return messages.length === 0;
  }
  if (scenario === 't_user_text') {
    return (
      messages.length === 1 &&
      messages[0]?.role === 'user' &&
      blocksOf(messages[0] as { blocks: unknown[] })[0]?.['text'] === 'hello'
    );
  }
  if (scenario === 't_assistant_merge') {
    const blocks = messages.length === 1 ? blocksOf(messages[0] as { blocks: unknown[] }) : [];
    return (
      messages.length === 1 &&
      messages[0]?.role === 'assistant' &&
      blocks.length === 2 &&
      blocks[0]?.['type'] === 'text' &&
      blocks[1]?.['type'] === 'tool_call'
    );
  }
  if (scenario === 't_assistant_separate') {
    return messages.length === 2 && messages[0]?.role === 'assistant' && messages[1]?.role === 'assistant';
  }
  if (scenario === 't_tool_result_ok' || scenario === 't_tool_result_failed') {
    const blocks = messages.length === 1 ? blocksOf(messages[0] as { blocks: unknown[] }) : [];
    const call = blocks[0];
    return (
      messages.length === 1 &&
      call?.['type'] === 'tool_call' &&
      call['status'] === (scenario === 't_tool_result_ok' ? 'ok' : 'failed') &&
      call['output'] === 'trace output'
    );
  }
  if (scenario === 't_tool_result_orphan') {
    return (
      messages.length === 1 &&
      messages[0]?.role === 'tool' &&
      blocksOf(messages[0] as { blocks: unknown[] })[0]?.['text'] === 'orphan out'
    );
  }
  if (scenario === 't_compact_summary') {
    return (
      parsed.compactSummary === true &&
      messages.length === 1 &&
      messages[0]?.role === 'user' &&
      blocksOf(messages[0] as { blocks: unknown[] })[0]?.['text'] === '[compact summary — 2 lines]'
    );
  }
  if (scenario === 't_system_message') {
    return (
      messages.length === 1 &&
      messages[0]?.role === 'system' &&
      blocksOf(messages[0] as { blocks: unknown[] })[0]?.['text'] === 'system note'
    );
  }
  if (scenario === 't_thinking') {
    const blocks = messages.length === 1 ? blocksOf(messages[0] as { blocks: unknown[] }) : [];
    return (
      blocks.length === 1 && blocks[0]?.['type'] === 'thinking' && blocks[0]?.['text'] === 'deep thought'
    );
  }
  if (scenario === 't_redacted_thinking') {
    const blocks = messages.length === 1 ? blocksOf(messages[0] as { blocks: unknown[] }) : [];
    return (
      blocks[0]?.['type'] === 'thinking' && blocks[0]?.['text'] === '[content redacted by model provider]'
    );
  }
  if (scenario === 't_artifact_image') {
    const blocks = messages.length === 1 ? blocksOf(messages[0] as { blocks: unknown[] }) : [];
    const text = blocks[0]?.['text'] as string | undefined;
    return (
      parsed.artifacts.length === 1 &&
      typeof text === 'string' &&
      text.startsWith('[image: artifact_') &&
      text.endsWith('.png]')
    );
  }
  if (scenario === 't_tool_read_sanitize') {
    const blocks = messages.length === 1 ? blocksOf(messages[0] as { blocks: unknown[] }) : [];
    return blocks[0]?.['output'] === 'alpha\nbeta';
  }
  if (scenario === 't_model_and_usage') {
    const message = messages[0];
    const blocks = message ? blocksOf(message as { blocks: unknown[] }) : [];
    const usage = blocks[1];
    return (
      message?.model === 'claude-x' &&
      blocks.length === 2 &&
      usage?.['type'] === 'usage' &&
      usage['inputTokens'] === 10 &&
      usage['outputTokens'] === 4 &&
      usage['cachedInputTokens'] === 5 &&
      usage['cacheWriteTokens'] === 1 &&
      usage['reasoningTokens'] === 2 &&
      usage['contextTokens'] === 16
    );
  }
  const blocks = messages.length === 1 ? blocksOf(messages[0] as { blocks: unknown[] }) : [];
  return blocks[0]?.['text'] === 'ab' && sanitizeClaudeText('\u001b[31mred\u001b[0m\r\n') === 'red\n';
};

export const historyRulesHold = () => {
  if (!scenario.startsWith('guard_') && scenario !== 'fold_history') return true;
  if (scenario === 'guard_bad_native') {
    return (
      !isSafeClaudeNativeId('../etc/passwd') && !isSafeClaudeNativeId('a/b') && !isSafeClaudeNativeId('')
    );
  }
  if (scenario === 'guard_good_native') {
    return isSafeClaudeNativeId('abc-123_x.y');
  }
  if (scenario === 'guard_bad_artifact') {
    return !isSafeClaudeArtifactId('../escape.png') && !isSafeClaudeArtifactId('artifact_xyz.png');
  }
  if (scenario === 'guard_good_artifact') {
    return isSafeClaudeArtifactId('artifact_deadbeef.png');
  }
  const folded = foldTranscript(
    jsonl({ type: 'user', message: { role: 'user', content: 'fold me' } }),
    'sess',
  );
  return folded.length === 1 && folded[0]?.role === 'user';
};
