/**
 * DIRECT — exercises the pure Codex history mapper
 * `packages/adapter-codex/src/codex-history-pure.ts`
 * (`messagesFromCodexThread`), which `codex-history.ts` re-exports and delegates to.
 *
 * State: `scenario` selects one representative `thread/read` document.
 * Bounds: literal scenario enum; one input per state.
 * No constraints or symmetry reductions.
 * Exclusions: RPC `thread/read` transport, history paging/cursor in harness-kit,
 * local-timezone date strings (timestamps are epoch numbers).
 *
 * @covers packages/adapter-codex/src/codex-history.ts packages/adapter-codex/src/codex-history-pure.ts
 */
import { messagesFromCodexThread } from '../src/codex-history-pure.ts';

type Scenario =
  | 'not_object'
  | 'empty_turns'
  | 'user_text_join'
  | 'user_blank_skipped'
  | 'assistant_text'
  | 'reasoning_summary'
  | 'reasoning_content_string'
  | 'command_ok'
  | 'command_failed_exit'
  | 'command_declined'
  | 'file_change'
  | 'file_change_failed_error'
  | 'mcp_call_failed'
  | 'dynamic_call'
  | 'web_search'
  | 'user_splits_assistant'
  | 'turn_error_block'
  | 'timestamps'
  | 'unknown_item';

let scenario: Scenario = 'user_text_join';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

const thread = (): unknown => {
  if (scenario === 'not_object') return 'nope';
  if (scenario === 'empty_turns') return { turns: [] };
  if (scenario === 'user_text_join') {
    return {
      turns: [
        {
          items: [
            {
              type: 'userMessage',
              content: [
                { type: 'text', text: 'a' },
                { type: 'input_text', text: 'b' },
              ],
            },
          ],
        },
      ],
    };
  }
  if (scenario === 'user_blank_skipped') {
    return { turns: [{ items: [{ type: 'userMessage', text: '   ' }] }] };
  }
  if (scenario === 'assistant_text') {
    return { turns: [{ items: [{ type: 'agentMessage', id: 'i1', text: 'answer' }] }] };
  }
  if (scenario === 'reasoning_summary') {
    return { turns: [{ items: [{ type: 'reasoning', summary: ['one', { text: 'two' }] }] }] };
  }
  if (scenario === 'reasoning_content_string') {
    return { turns: [{ items: [{ type: 'reasoning', content: 'long thought' }] }] };
  }
  if (scenario === 'command_ok') {
    return {
      turns: [
        {
          items: [
            {
              type: 'commandExecution',
              id: 'c1',
              command: ['echo', 'hi'],
              exitCode: 0,
              status: 'completed',
              aggregatedOutput: 'hi',
            },
          ],
        },
      ],
    };
  }
  if (scenario === 'command_failed_exit') {
    return {
      turns: [
        {
          items: [{ type: 'commandExecution', id: 'c1', command: 'false', exitCode: 1, status: 'completed' }],
        },
      ],
    };
  }
  if (scenario === 'command_declined') {
    return {
      turns: [{ items: [{ type: 'commandExecution', id: 'c1', command: 'rm', status: 'declined' }] }],
    };
  }
  if (scenario === 'file_change') {
    return {
      turns: [
        {
          items: [
            {
              type: 'fileChange',
              id: 'f1',
              status: 'completed',
              changes: [{ path: '/workspace/a.ts' }, { path: '/workspace/b.ts' }],
            },
          ],
        },
      ],
    };
  }
  if (scenario === 'file_change_failed_error') {
    return {
      turns: [
        {
          items: [{ type: 'fileChange', id: 'f1', status: 'completed', error: 'conflict', changes: [] }],
        },
      ],
    };
  }
  if (scenario === 'mcp_call_failed') {
    return {
      turns: [
        {
          items: [
            {
              type: 'mcpToolCall',
              id: 'm1',
              server: 'srv',
              tool: 'read',
              status: 'failed',
              error: 'denied',
            },
          ],
        },
      ],
    };
  }
  if (scenario === 'dynamic_call') {
    return {
      turns: [
        {
          items: [
            { type: 'dynamicToolCall', id: 'd1', tool: 'custom', status: 'completed', result: { ok: true } },
          ],
        },
      ],
    };
  }
  if (scenario === 'web_search') {
    return {
      turns: [{ items: [{ type: 'webSearch', id: 'w1', query: 'codex docs' }] }],
    };
  }
  if (scenario === 'user_splits_assistant') {
    return {
      turns: [
        {
          items: [
            { type: 'agentMessage', id: 'i1', text: 'before' },
            { type: 'userMessage', text: 'next' },
            { type: 'agentMessage', id: 'i2', text: 'after' },
          ],
        },
      ],
    };
  }
  if (scenario === 'turn_error_block') {
    return {
      turns: [
        {
          error: { message: 'turn blew up' },
          items: [{ type: 'agentMessage', id: 'i1', text: 'partial' }],
        },
      ],
    };
  }
  if (scenario === 'timestamps') {
    return {
      turns: [
        { startedAt: 100, items: [{ type: 'agentMessage', text: 'a' }] },
        { completedAt: 200, items: [{ type: 'agentMessage', text: 'b' }] },
        { items: [{ type: 'agentMessage', text: 'c' }] },
      ],
    };
  }
  return { turns: [{ items: [{ type: 'unknownItem' }, null, { type: 'agentMessage', text: 'kept' }] }] };
};

type AnyBlock = Record<string, unknown>;
const blocksOf = (message: { blocks: unknown[] }): AnyBlock[] => message.blocks as AnyBlock[];

export const historyRulesHold = () => {
  const messages = messagesFromCodexThread(thread(), 'sess');
  if (scenario === 'not_object' || scenario === 'empty_turns' || scenario === 'user_blank_skipped') {
    return messages.length === 0;
  }
  if (scenario === 'user_text_join') {
    return (
      messages.length === 1 &&
      messages[0]?.role === 'user' &&
      blocksOf(messages[0] as { blocks: unknown[] })[0]?.['text'] === 'a\nb'
    );
  }
  if (scenario === 'assistant_text') {
    return (
      messages.length === 1 &&
      messages[0]?.role === 'assistant' &&
      blocksOf(messages[0] as { blocks: unknown[] })[0]?.['text'] === 'answer'
    );
  }
  if (scenario === 'reasoning_summary' || scenario === 'reasoning_content_string') {
    const block = blocksOf(messages[0] as { blocks: unknown[] })[0];
    return (
      messages.length === 1 &&
      block?.['type'] === 'thinking' &&
      block['text'] === (scenario === 'reasoning_summary' ? 'one\ntwo' : 'long thought')
    );
  }
  if (scenario === 'command_ok') {
    const block = blocksOf(messages[0] as { blocks: unknown[] })[0];
    const input = block?.['input'] as Record<string, unknown> | undefined;
    return (
      block?.['type'] === 'tool_call' &&
      block['name'] === 'shell' &&
      block['status'] === 'ok' &&
      block['title'] === 'echo hi' &&
      block['output'] === 'hi' &&
      input?.['command'] === 'echo hi'
    );
  }
  if (scenario === 'command_failed_exit' || scenario === 'command_declined') {
    const block = blocksOf(messages[0] as { blocks: unknown[] })[0];
    return block?.['status'] === (scenario === 'command_declined' ? 'declined' : 'failed');
  }
  if (scenario === 'file_change') {
    const block = blocksOf(messages[0] as { blocks: unknown[] })[0];
    const locations = block?.['locations'] as Array<Record<string, unknown>> | undefined;
    return (
      block?.['name'] === 'apply_patch' &&
      block['status'] === 'ok' &&
      locations?.length === 2 &&
      locations[0]?.['path'] === '/workspace/a.ts'
    );
  }
  if (scenario === 'file_change_failed_error') {
    return blocksOf(messages[0] as { blocks: unknown[] })[0]?.['status'] === 'failed';
  }
  if (scenario === 'mcp_call_failed') {
    const block = blocksOf(messages[0] as { blocks: unknown[] })[0];
    return block?.['name'] === 'srv/read' && block['status'] === 'failed' && block['output'] === 'denied';
  }
  if (scenario === 'dynamic_call') {
    const block = blocksOf(messages[0] as { blocks: unknown[] })[0];
    return block?.['name'] === 'custom' && block['status'] === 'ok' && typeof block['output'] === 'string';
  }
  if (scenario === 'web_search') {
    const block = blocksOf(messages[0] as { blocks: unknown[] })[0];
    const input = block?.['input'] as Record<string, unknown> | undefined;
    return block?.['name'] === 'web_search' && input?.['query'] === 'codex docs';
  }
  if (scenario === 'user_splits_assistant') {
    return (
      messages.length === 3 &&
      messages[0]?.role === 'assistant' &&
      messages[1]?.role === 'user' &&
      messages[2]?.role === 'assistant' &&
      messages[0]?.seq === 0 &&
      messages[1]?.seq === 1 &&
      messages[2]?.seq === 2
    );
  }
  if (scenario === 'turn_error_block') {
    const blocks = blocksOf(messages[0] as { blocks: unknown[] });
    return (
      messages.length === 1 &&
      blocks.length === 2 &&
      blocks[1]?.['type'] === 'error' &&
      blocks[1]?.['message'] === 'turn blew up'
    );
  }
  if (scenario === 'timestamps') {
    return (
      messages.length === 3 &&
      messages[0]?.at === 100000 &&
      messages[1]?.at === 200000 &&
      messages[2]?.at === 0
    );
  }
  return messages.length === 1 && blocksOf(messages[0] as { blocks: unknown[] })[0]?.['text'] === 'kept';
};
