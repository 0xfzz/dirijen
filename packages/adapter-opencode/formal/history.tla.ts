/**
 * MODELED — mirrors the full transcript folding rules in
 * `packages/adapter-opencode/src/opencode-history.ts`:
 *   - `messagesFromExport` v2/v1 entry dispatch, role filtering, message
 *     id/seq/at stamping, and v2 text/content precedence;
 *   - `blocksFromParts` text/reasoning/tool block conversion, including
 *     `toolOutputFrom`, tool id/name/title/status/filediff rules;
 *   - `modelFromEntry` and `usageBlockFromTokens` for assistant metadata;
 *   - `readOpencodeHistory` native-id validation and nonzero export failure.
 * The module imports `node:os`/`node:path`/`@dirijen/exec`/`@dirijen/platform`
 * and `@dirijen/protocol`, whose Node/Effect dependencies TLA-ts cannot load,
 * so the pure rules are replicated here.
 *
 * State: `scenario` selects one representative export document or history
 * guard branch.
 * Bounds: bounded literal scenario enum; fixture arrays stay within length ≤4.
 * No constraints or symmetry reductions.
 * Exclusions: temp-file creation, process spawn/stdout streaming, timeout and
 * abort cleanup, JSON file reading, harness-kit history paging
 * (`pageNewestFirst`, covered by `harness-kit/formal/history-page.tla.ts`),
 * and host-specific Date formatting beyond numeric timestamps.
 *
 * @covers packages/adapter-opencode/src/opencode-history.ts
 */
type Scenario =
  | 'doc_not_object'
  | 'doc_messages_not_array'
  | 'doc_empty_messages'
  | 'doc_skips_non_records_keeps_index'
  | 'v2_user_text_defaults_created'
  | 'v2_user_text_with_created'
  | 'v2_system_dropped'
  | 'v2_unknown_type_dropped'
  | 'v2_whitespace_text_kept'
  | 'v2_empty_text_dropped'
  | 'v2_content_array_wins_empty'
  | 'v2_content_array_blocks'
  | 'v2_content_array_skips_invalid'
  | 'v2_content_nonarray_text_fallback'
  | 'v2_created_nonnumber_zero'
  | 'v2_entry_info_record_uses_v1'
  | 'v2_entry_bad_info_dropped'
  | 'v2_assistant_empty_text_dropped'
  | 'v2_content_empty_with_tokens_dropped'
  | 'v2_user_tokens_ignored'
  | 'tool_content_join'
  | 'tool_output_string_wins'
  | 'tool_empty_output_wins'
  | 'tool_output_nonstring_falls_back'
  | 'tool_content_falls_to_error'
  | 'tool_error_empty_dropped'
  | 'tool_status_mapping'
  | 'tool_id_callid_fallback'
  | 'tool_id_empty_string_skips'
  | 'tool_id_nonstring_falls_to_callid'
  | 'tool_name_fallbacks'
  | 'tool_name_empty_string_kept'
  | 'tool_title_precedence'
  | 'tool_input_and_filediff'
  | 'tool_filediff_nonrecord_ignored'
  | 'tool_state_missing'
  | 'mixed_parts_order'
  | 'v1_user_and_parts'
  | 'v1_non_user_role_assistant'
  | 'v1_empty_parts_dropped'
  | 'v1_empty_parts_with_tokens_dropped'
  | 'v1_model_id'
  | 'v1_model_id_empty'
  | 'v1_usage_tokens'
  | 'model_string'
  | 'model_object_provider'
  | 'model_object_slashed'
  | 'model_object_no_provider'
  | 'model_empty_string_omitted'
  | 'model_missing_omitted'
  | 'usage_full'
  | 'usage_cache_write_only_positive'
  | 'usage_cache_write_zero_only'
  | 'usage_cache_write_zero_with_output'
  | 'usage_reasoning_only_dropped'
  | 'usage_cache_read_only'
  | 'usage_non_record'
  | 'guard_invalid_ids'
  | 'guard_valid_export_zero'
  | 'guard_nonzero_exit'
  | 'guard_invalid_id_short_circuits_status';

let scenario: Scenario = 'doc_not_object';

export const chooseScenario = (next: Scenario) => {
  scenario = next;
};

// --- mirrored helpers --------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

type BlockOut = Record<string, unknown>;

const toolOutputFrom = (state: Record<string, unknown>): string | undefined => {
  if (typeof state['output'] === 'string') return state['output'];
  if (Array.isArray(state['content'])) {
    const parts: string[] = [];
    for (const item of state['content']) {
      if (isRecord(item) && typeof item['text'] === 'string' && item['text'] !== '') {
        parts.push(item['text']);
      }
    }
    if (parts.length > 0) return parts.join('\n');
  }
  if (state['status'] === 'error' && typeof state['error'] === 'string' && state['error'] !== '') {
    return state['error'];
  }
  return undefined;
};

const blocksFromParts = (parts: unknown[]): BlockOut[] => {
  const blocks: BlockOut[] = [];
  for (const part of parts) {
    if (!isRecord(part)) continue;
    if (part['type'] === 'text' && typeof part['text'] === 'string' && part['text'] !== '') {
      blocks.push({ type: 'text', text: part['text'] });
    } else if (part['type'] === 'reasoning' && typeof part['text'] === 'string' && part['text'] !== '') {
      blocks.push({ type: 'thinking', text: part['text'] });
    } else if (part['type'] === 'tool') {
      let id = '';
      if (typeof part['id'] === 'string') id = part['id'];
      else if (typeof part['callID'] === 'string') id = part['callID'];
      if (!id) continue;
      const state = isRecord(part['state']) ? part['state'] : {};
      const status =
        state['status'] === 'completed' ? 'ok' : state['status'] === 'error' ? 'failed' : 'in_progress';
      let name = 'tool';
      if (typeof part['name'] === 'string') name = part['name'];
      else if (typeof part['tool'] === 'string') name = part['tool'];
      const output = toolOutputFrom(state);
      let title: string | undefined;
      if (typeof state['title'] === 'string' && state['title'] !== '') title = state['title'];
      else if (typeof part['title'] === 'string' && part['title'] !== '') title = part['title'];
      const meta = isRecord(state['metadata']) ? state['metadata'] : undefined;
      const filediff = meta && isRecord(meta['filediff']) ? meta['filediff'] : undefined;
      blocks.push({
        type: 'tool_call',
        id,
        name,
        input: state['input'],
        status,
        ...(title !== undefined ? { title } : {}),
        ...(output !== undefined ? { output } : {}),
        ...(filediff !== undefined ? { result: { metadata: { filediff } } } : {}),
      });
    }
  }
  return blocks;
};

const modelFromEntry = (entry: Record<string, unknown>): string | undefined => {
  if (typeof entry['model'] === 'string' && entry['model'] !== '') return entry['model'];
  if (isRecord(entry['model']) && typeof entry['model']['id'] === 'string' && entry['model']['id'] !== '') {
    const provider = typeof entry['model']['providerID'] === 'string' ? entry['model']['providerID'] : '';
    return provider && !entry['model']['id'].includes('/')
      ? `${provider}/${entry['model']['id']}`
      : entry['model']['id'];
  }
  return undefined;
};

const usageBlockFromTokens = (raw: unknown): BlockOut | undefined => {
  if (!isRecord(raw)) return undefined;
  const inputTokens = num(raw['input']);
  const outputTokens = num(raw['output']);
  const cache = isRecord(raw['cache']) ? raw['cache'] : undefined;
  const cacheRead = num(cache?.['read']);
  const cacheWrite = num(cache?.['write']);
  const reasoningTokens = num(raw['reasoning']);
  const contextTokens =
    inputTokens !== undefined || cacheRead !== undefined || (cacheWrite !== undefined && cacheWrite > 0)
      ? (inputTokens ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0)
      : undefined;
  if (inputTokens === undefined && outputTokens === undefined && contextTokens === undefined) {
    return undefined;
  }
  return {
    type: 'usage',
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cacheRead !== undefined ? { cachedInputTokens: cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cacheWriteTokens: cacheWrite } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(contextTokens !== undefined ? { contextTokens } : {}),
  };
};

interface MessageOut {
  id: string;
  sessionId: string;
  seq: number;
  at: number;
  role: 'user' | 'assistant';
  blocks: BlockOut[];
  model?: string;
}

const messagesFromExport = (doc: unknown, sessionId: string): MessageOut[] => {
  if (!isRecord(doc) || !Array.isArray(doc['messages'])) return [];
  const out: MessageOut[] = [];
  const entries = doc['messages'];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (!isRecord(entry)) continue;

    if (typeof entry['type'] === 'string' && !isRecord(entry['info'])) {
      if (entry['type'] !== 'user' && entry['type'] !== 'assistant') continue;
      const role: 'user' | 'assistant' = entry['type'];
      const time = entry['time'];
      const created = isRecord(time) && typeof time['created'] === 'number' ? time['created'] : 0;
      const blocks: BlockOut[] = Array.isArray(entry['content'])
        ? blocksFromParts(entry['content'])
        : typeof entry['text'] === 'string' && entry['text'] !== ''
          ? [{ type: 'text', text: entry['text'] }]
          : [];
      if (blocks.length === 0) continue;
      const message: MessageOut = {
        id: `native_${index}`,
        sessionId,
        seq: index,
        at: created,
        role,
        blocks,
      };
      if (role === 'assistant') {
        const model = modelFromEntry(entry);
        if (model) message.model = model;
        const usage = usageBlockFromTokens(entry['tokens']);
        if (usage) blocks.push(usage);
      }
      out.push(message);
      continue;
    }

    const info = entry['info'];
    if (!isRecord(info) || !Array.isArray(entry['parts'])) continue;
    const role: 'user' | 'assistant' = info['role'] === 'user' ? 'user' : 'assistant';
    const time = info['time'];
    const created = isRecord(time) && typeof time['created'] === 'number' ? time['created'] : 0;
    const blocks = blocksFromParts(entry['parts']);
    if (blocks.length === 0) continue;
    const message: MessageOut = {
      id: `native_${index}`,
      sessionId,
      seq: index,
      at: created,
      role,
      blocks,
    };
    if (role === 'assistant') {
      if (typeof info['modelID'] === 'string') message.model = info['modelID'];
      const usage = usageBlockFromTokens(info['tokens']);
      if (usage) blocks.push(usage);
    }
    out.push(message);
  }
  return out;
};

const isSafeNativeId = (nativeId: string): boolean => /^[A-Za-z0-9_-]+$/.test(nativeId);

type ReadOutcome =
  | { kind: 'invalid_id' }
  | { kind: 'export_failed'; status: number; message: string }
  | { kind: 'messages'; messages: MessageOut[] };

const readHistoryMirror = (nativeId: string, status: number, doc: unknown): ReadOutcome => {
  if (!isSafeNativeId(nativeId)) return { kind: 'invalid_id' };
  if (status !== 0) {
    return {
      kind: 'export_failed',
      status,
      message: `opencode session export failed (exit status ${status})`,
    };
  }
  return { kind: 'messages', messages: messagesFromExport(doc, nativeId) };
};

const oneUserV2 = (entry: Record<string, unknown>) => messagesFromExport({ messages: [entry] }, 's');

const block = (blocks: BlockOut[], index: number): BlockOut => blocks[index] ?? {};

// --- invariants --------------------------------------------------------------

export const exportFoldingRulesHold = () => {
  if (scenario === 'doc_not_object') {
    return messagesFromExport(null, 's').length === 0 && messagesFromExport('nope', 's').length === 0;
  }
  if (scenario === 'doc_messages_not_array') {
    return messagesFromExport({ messages: 3 }, 's').length === 0;
  }
  if (scenario === 'doc_empty_messages') {
    return messagesFromExport({ messages: [] }, 's').length === 0;
  }
  if (scenario === 'doc_skips_non_records_keeps_index') {
    const out = messagesFromExport(
      {
        messages: [
          null,
          { type: 'user', text: 'hi' },
          42,
          { info: { role: 'user' }, parts: [{ type: 'text', text: 'bye' }] },
        ],
      },
      's',
    );
    return (
      out.length === 2 &&
      out[0]?.id === 'native_1' &&
      out[0]?.seq === 1 &&
      out[0]?.role === 'user' &&
      out[0]?.sessionId === 's' &&
      out[1]?.id === 'native_3' &&
      out[1]?.seq === 3 &&
      out[1]?.role === 'user'
    );
  }
  if (scenario === 'v2_user_text_defaults_created') {
    const out = oneUserV2({ type: 'user', text: 'hi' });
    return (
      out.length === 1 &&
      out[0]?.role === 'user' &&
      out[0]?.at === 0 &&
      out[0]?.id === 'native_0' &&
      out[0]?.blocks.length === 1 &&
      block(out[0]?.blocks ?? [], 0)['type'] === 'text' &&
      block(out[0]?.blocks ?? [], 0)['text'] === 'hi'
    );
  }
  if (scenario === 'v2_user_text_with_created') {
    const out = oneUserV2({ type: 'user', time: { created: 5 }, text: 'hi' });
    return out.length === 1 && out[0]?.at === 5;
  }
  if (scenario === 'v2_system_dropped') {
    return (
      messagesFromExport(
        { messages: [{ type: 'system', content: [{ type: 'text', text: 'tools changed' }] }] },
        's',
      ).length === 0
    );
  }
  if (scenario === 'v2_unknown_type_dropped') {
    return (
      messagesFromExport({ messages: [{ type: 'tool', content: [{ type: 'text', text: 'x' }] }] }, 's')
        .length === 0
    );
  }
  if (scenario === 'v2_whitespace_text_kept') {
    const out = oneUserV2({ type: 'user', text: '   ' });
    return out.length === 1 && block(out[0]?.blocks ?? [], 0)['text'] === '   ';
  }
  if (scenario === 'v2_empty_text_dropped') {
    return oneUserV2({ type: 'user', text: '' }).length === 0;
  }
  if (scenario === 'v2_content_array_wins_empty') {
    return (
      messagesFromExport({ messages: [{ type: 'assistant', text: 'fallback', content: [] }] }, 's').length ===
      0
    );
  }
  if (scenario === 'v2_content_array_blocks') {
    const out = oneUserV2({
      type: 'assistant',
      content: [
        { type: 'reasoning', text: 'think' },
        { type: 'text', text: 'ans' },
      ],
    });
    const blocks = out[0]?.blocks ?? [];
    return (
      out.length === 1 &&
      out[0]?.role === 'assistant' &&
      blocks.length === 2 &&
      block(blocks, 0)['type'] === 'thinking' &&
      block(blocks, 0)['text'] === 'think' &&
      block(blocks, 1)['type'] === 'text' &&
      block(blocks, 1)['text'] === 'ans'
    );
  }
  if (scenario === 'v2_content_array_skips_invalid') {
    const out = oneUserV2({
      type: 'user',
      content: [
        null,
        { type: 'text', text: '' },
        { type: 'reasoning', text: '' },
        { type: 'text', text: 'ok' },
      ],
    });
    const blocks = out[0]?.blocks ?? [];
    return blocks.length === 1 && block(blocks, 0)['text'] === 'ok';
  }
  if (scenario === 'v2_content_nonarray_text_fallback') {
    const out = oneUserV2({ type: 'user', content: 'nope', text: 'fallback' });
    return out.length === 1 && block(out[0]?.blocks ?? [], 0)['text'] === 'fallback';
  }
  if (scenario === 'v2_created_nonnumber_zero') {
    const out = oneUserV2({ type: 'user', time: { created: '5' }, text: 'hi' });
    return out.length === 1 && out[0]?.at === 0;
  }
  if (scenario === 'v2_entry_info_record_uses_v1') {
    const out = messagesFromExport(
      {
        messages: [
          {
            type: 'system',
            info: { role: 'user', time: { created: 7 } },
            parts: [{ type: 'text', text: 'legacy' }],
          },
        ],
      },
      's',
    );
    return (
      out.length === 1 &&
      out[0]?.role === 'user' &&
      out[0]?.at === 7 &&
      block(out[0]?.blocks ?? [], 0)['text'] === 'legacy'
    );
  }
  if (scenario === 'v2_entry_bad_info_dropped') {
    return messagesFromExport({ messages: [{ type: 'user', info: {}, parts: [] }] }, 's').length === 0;
  }
  if (scenario === 'v2_assistant_empty_text_dropped') {
    return messagesFromExport({ messages: [{ type: 'assistant', text: '' }] }, 's').length === 0;
  }
  if (scenario === 'v2_content_empty_with_tokens_dropped') {
    return (
      messagesFromExport(
        {
          messages: [
            {
              type: 'assistant',
              content: [],
              tokens: { input: 1, output: 2 },
            },
          ],
        },
        's',
      ).length === 0
    );
  }
  if (scenario === 'v2_user_tokens_ignored') {
    const out = oneUserV2({
      type: 'user',
      text: 'hi',
      tokens: { input: 1, output: 2 },
    });
    return out.length === 1 && (out[0]?.blocks ?? []).length === 1;
  }
  if (scenario === 'v1_user_and_parts') {
    const out = messagesFromExport(
      {
        messages: [
          {
            info: { role: 'user', time: { created: 9 } },
            parts: [
              { type: 'text', text: 'one' },
              { type: 'reasoning', text: 'two' },
              { type: 'step-start' },
            ],
          },
        ],
      },
      's',
    );
    const blocks = out[0]?.blocks ?? [];
    return (
      out.length === 1 &&
      out[0]?.role === 'user' &&
      out[0]?.at === 9 &&
      blocks.length === 2 &&
      block(blocks, 0)['type'] === 'text' &&
      block(blocks, 1)['type'] === 'thinking'
    );
  }
  if (scenario === 'v1_non_user_role_assistant') {
    const out = messagesFromExport(
      {
        messages: [
          {
            info: { role: 'system' },
            parts: [{ type: 'text', text: 'x' }],
          },
        ],
      },
      's',
    );
    return out.length === 1 && out[0]?.role === 'assistant' && out[0]?.at === 0;
  }
  if (scenario === 'v1_empty_parts_dropped') {
    return (
      messagesFromExport(
        { messages: [{ info: { role: 'assistant' }, parts: [{ type: 'step-start' }] }] },
        's',
      ).length === 0
    );
  }
  if (scenario === 'v1_empty_parts_with_tokens_dropped') {
    return (
      messagesFromExport(
        {
          messages: [
            {
              info: { role: 'assistant', tokens: { input: 1 } },
              parts: [{ type: 'step-finish' }],
            },
          ],
        },
        's',
      ).length === 0
    );
  }
  if (scenario === 'v1_model_id') {
    const out = messagesFromExport(
      {
        messages: [
          {
            info: { role: 'assistant', modelID: 'm' },
            parts: [{ type: 'text', text: 'hi' }],
          },
        ],
      },
      's',
    );
    return out.length === 1 && out[0]?.model === 'm';
  }
  if (scenario === 'v1_model_id_empty') {
    const out = messagesFromExport(
      {
        messages: [
          {
            info: { role: 'assistant', modelID: '' },
            parts: [{ type: 'text', text: 'hi' }],
          },
        ],
      },
      's',
    );
    return out.length === 1 && out[0]?.model === '';
  }
  if (scenario === 'v1_usage_tokens') {
    const out = messagesFromExport(
      {
        messages: [
          {
            info: {
              role: 'assistant',
              tokens: { input: 2, output: 3, cache: { read: 1, write: 1 } },
            },
            parts: [{ type: 'text', text: 'hi' }],
          },
        ],
      },
      's',
    );
    const blocks = out[0]?.blocks ?? [];
    const usage = block(blocks, 1);
    return (
      blocks.length === 2 &&
      usage['type'] === 'usage' &&
      usage['inputTokens'] === 2 &&
      usage['outputTokens'] === 3 &&
      usage['cachedInputTokens'] === 1 &&
      usage['cacheWriteTokens'] === 1 &&
      usage['contextTokens'] === 4
    );
  }
  if (scenario === 'guard_invalid_ids') {
    const invalid = readHistoryMirror('../x', 0, { messages: [] });
    const slash = readHistoryMirror('a/b', 0, { messages: [] });
    const space = readHistoryMirror('a b', 0, { messages: [] });
    const empty = readHistoryMirror('', 0, { messages: [] });
    const dot = readHistoryMirror('a.b', 0, { messages: [] });
    const valid = readHistoryMirror('ses_A-1_2', 0, { messages: [] });
    return (
      invalid.kind === 'invalid_id' &&
      slash.kind === 'invalid_id' &&
      space.kind === 'invalid_id' &&
      empty.kind === 'invalid_id' &&
      dot.kind === 'invalid_id' &&
      valid.kind === 'messages'
    );
  }
  if (scenario === 'guard_valid_export_zero') {
    const out = readHistoryMirror('ses_ok', 0, {
      messages: [{ type: 'user', text: 'hi' }],
    });
    return out.kind === 'messages' && out.messages.length === 1;
  }
  if (scenario === 'guard_nonzero_exit') {
    const out = readHistoryMirror('ses_ok', 7, { messages: [] });
    return (
      out.kind === 'export_failed' &&
      out.status === 7 &&
      out.message === 'opencode session export failed (exit status 7)'
    );
  }
  if (scenario === 'guard_invalid_id_short_circuits_status') {
    const out = readHistoryMirror('../bad', 7, { messages: [] });
    return out.kind === 'invalid_id';
  }
  return true;
};

export const toolBlockRulesHold = () => {
  if (scenario === 'tool_content_join') {
    const out = oneUserV2({
      type: 'assistant',
      content: [
        {
          type: 'tool',
          id: 'call1',
          name: 'read',
          state: {
            status: 'completed',
            input: { path: 'a.txt' },
            content: [
              { type: 'text', text: 'a' },
              { type: 'text', text: '' },
              null,
              { type: 'text', text: 'b' },
            ],
          },
        },
      ],
    });
    const b = block(out[0]?.blocks ?? [], 0);
    const input = isRecord(b['input']) ? b['input'] : {};
    return (
      b['type'] === 'tool_call' &&
      b['id'] === 'call1' &&
      b['name'] === 'read' &&
      b['status'] === 'ok' &&
      b['output'] === 'a\nb' &&
      input['path'] === 'a.txt'
    );
  }
  if (scenario === 'tool_output_string_wins') {
    const out = oneUserV2({
      type: 'assistant',
      content: [
        {
          type: 'tool',
          id: 'c1',
          name: 'shell',
          state: {
            status: 'error',
            output: 'direct',
            error: 'boom',
            content: [{ type: 'text', text: 'ignored' }],
          },
        },
      ],
    });
    const b = block(out[0]?.blocks ?? [], 0);
    return b['output'] === 'direct' && b['status'] === 'failed';
  }
  if (scenario === 'tool_empty_output_wins') {
    const out = oneUserV2({
      type: 'assistant',
      content: [
        {
          type: 'tool',
          id: 'c1',
          name: 'shell',
          state: { status: 'error', output: '', error: 'boom' },
        },
      ],
    });
    const b = block(out[0]?.blocks ?? [], 0);
    return b['output'] === '' && b['status'] === 'failed';
  }
  if (scenario === 'tool_output_nonstring_falls_back') {
    const out = oneUserV2({
      type: 'assistant',
      content: [
        {
          type: 'tool',
          id: 'c1',
          name: 'shell',
          state: {
            status: 'completed',
            output: 7,
            content: [{ type: 'text', text: 'ok' }],
          },
        },
      ],
    });
    return block(out[0]?.blocks ?? [], 0)['output'] === 'ok';
  }
  if (scenario === 'tool_content_falls_to_error') {
    const out = oneUserV2({
      type: 'assistant',
      content: [
        {
          type: 'tool',
          id: 'c1',
          name: 'shell',
          state: {
            status: 'error',
            error: 'boom',
            content: [{ type: 'text', text: '' }, null],
          },
        },
      ],
    });
    const b = block(out[0]?.blocks ?? [], 0);
    return b['status'] === 'failed' && b['output'] === 'boom';
  }
  if (scenario === 'tool_error_empty_dropped') {
    const out = oneUserV2({
      type: 'assistant',
      content: [
        {
          type: 'tool',
          id: 'c1',
          name: 'shell',
          state: { status: 'error', error: '' },
        },
      ],
    });
    const b = block(out[0]?.blocks ?? [], 0);
    return b['status'] === 'failed' && b['output'] === undefined;
  }
  if (scenario === 'tool_status_mapping') {
    const out = oneUserV2({
      type: 'assistant',
      content: [
        { type: 'tool', id: 'c1', name: 'a', state: { status: 'completed' } },
        { type: 'tool', id: 'c2', name: 'b', state: { status: 'error' } },
        { type: 'tool', id: 'c3', name: 'c', state: { status: 'pending' } },
        { type: 'tool', id: 'c4', name: 'd', state: {} },
      ],
    });
    const blocks = out[0]?.blocks ?? [];
    return (
      blocks.length === 4 &&
      block(blocks, 0)['status'] === 'ok' &&
      block(blocks, 1)['status'] === 'failed' &&
      block(blocks, 2)['status'] === 'in_progress' &&
      block(blocks, 3)['status'] === 'in_progress'
    );
  }
  if (scenario === 'tool_id_callid_fallback') {
    const out = oneUserV2({
      type: 'assistant',
      content: [{ type: 'tool', callID: 'c1', tool: 'read' }],
    });
    const b = block(out[0]?.blocks ?? [], 0);
    return b['id'] === 'c1' && b['name'] === 'read';
  }
  if (scenario === 'tool_id_empty_string_skips') {
    const out = oneUserV2({
      type: 'assistant',
      content: [{ type: 'tool', id: '', callID: 'c1', name: 'read' }],
    });
    return out.length === 0;
  }
  if (scenario === 'tool_id_nonstring_falls_to_callid') {
    const out = oneUserV2({
      type: 'assistant',
      content: [{ type: 'tool', id: 7, callID: 'c2', name: 'read' }],
    });
    return block(out[0]?.blocks ?? [], 0)['id'] === 'c2';
  }
  if (scenario === 'tool_name_fallbacks') {
    const out = oneUserV2({
      type: 'assistant',
      content: [
        { type: 'tool', id: 'c1', name: 'read', tool: 'x' },
        { type: 'tool', id: 'c2', tool: 'shell' },
        { type: 'tool', id: 'c3' },
      ],
    });
    const blocks = out[0]?.blocks ?? [];
    return (
      blocks.length === 3 &&
      block(blocks, 0)['name'] === 'read' &&
      block(blocks, 1)['name'] === 'shell' &&
      block(blocks, 2)['name'] === 'tool'
    );
  }
  if (scenario === 'tool_name_empty_string_kept') {
    const out = oneUserV2({
      type: 'assistant',
      content: [{ type: 'tool', id: 'c1', name: '', tool: 'fallback' }],
    });
    return block(out[0]?.blocks ?? [], 0)['name'] === '';
  }
  if (scenario === 'tool_title_precedence') {
    const out = oneUserV2({
      type: 'assistant',
      content: [
        {
          type: 'tool',
          id: 'c1',
          name: 'a',
          title: 'part',
          state: { title: 'state' },
        },
        {
          type: 'tool',
          id: 'c2',
          name: 'b',
          title: 'part2',
          state: { title: '' },
        },
        { type: 'tool', id: 'c3', name: 'c' },
      ],
    });
    const blocks = out[0]?.blocks ?? [];
    return (
      blocks.length === 3 &&
      block(blocks, 0)['title'] === 'state' &&
      block(blocks, 1)['title'] === 'part2' &&
      block(blocks, 2)['title'] === undefined
    );
  }
  if (scenario === 'tool_input_and_filediff') {
    const out = oneUserV2({
      type: 'assistant',
      content: [
        {
          type: 'tool',
          id: 'c1',
          name: 'edit',
          state: {
            status: 'completed',
            input: { path: 'a.txt' },
            output: 'patched',
            metadata: { filediff: { path: 'a.txt', added: 1 } },
          },
        },
      ],
    });
    const b = block(out[0]?.blocks ?? [], 0);
    const result = isRecord(b['result']) ? b['result'] : {};
    const metadata = isRecord(result['metadata']) ? result['metadata'] : {};
    const filediff = isRecord(metadata['filediff']) ? metadata['filediff'] : {};
    const input = isRecord(b['input']) ? b['input'] : {};
    return input['path'] === 'a.txt' && b['output'] === 'patched' && filediff['path'] === 'a.txt';
  }
  if (scenario === 'tool_filediff_nonrecord_ignored') {
    const out = oneUserV2({
      type: 'assistant',
      content: [
        {
          type: 'tool',
          id: 'c1',
          name: 'edit',
          state: { status: 'completed', metadata: { filediff: 'nope' } },
        },
      ],
    });
    const b = block(out[0]?.blocks ?? [], 0);
    return b['result'] === undefined;
  }
  if (scenario === 'tool_state_missing') {
    const out = oneUserV2({
      type: 'assistant',
      content: [{ type: 'tool', id: 'c1', name: 'read' }],
    });
    const b = block(out[0]?.blocks ?? [], 0);
    return (
      b['status'] === 'in_progress' &&
      b['output'] === undefined &&
      b['title'] === undefined &&
      b['result'] === undefined &&
      b['input'] === undefined
    );
  }
  if (scenario === 'mixed_parts_order') {
    const out = oneUserV2({
      type: 'assistant',
      content: [
        { type: 'text', text: 'one' },
        { type: 'reasoning', text: 'two' },
        { type: 'tool', id: 'c1', name: 'read' },
      ],
    });
    const blocks = out[0]?.blocks ?? [];
    return (
      blocks.length === 3 &&
      block(blocks, 0)['type'] === 'text' &&
      block(blocks, 1)['type'] === 'thinking' &&
      block(blocks, 2)['type'] === 'tool_call'
    );
  }
  return true;
};

export const modelAndUsageRulesHold = () => {
  if (scenario === 'model_string') {
    const out = oneUserV2({
      type: 'assistant',
      model: 'm',
      content: [{ type: 'text', text: 'hi' }],
    });
    return out.length === 1 && out[0]?.model === 'm';
  }
  if (scenario === 'model_object_provider') {
    const out = oneUserV2({
      type: 'assistant',
      model: { providerID: 'opencode', id: 'deepseek' },
      content: [{ type: 'text', text: 'hi' }],
    });
    return out[0]?.model === 'opencode/deepseek';
  }
  if (scenario === 'model_object_slashed') {
    const out = oneUserV2({
      type: 'assistant',
      model: { providerID: 'opencode', id: 'deepseek/v4' },
      content: [{ type: 'text', text: 'hi' }],
    });
    return out[0]?.model === 'deepseek/v4';
  }
  if (scenario === 'model_object_no_provider') {
    const out = oneUserV2({
      type: 'assistant',
      model: { id: 'm' },
      content: [{ type: 'text', text: 'hi' }],
    });
    return out[0]?.model === 'm';
  }
  if (scenario === 'model_empty_string_omitted') {
    const out = oneUserV2({
      type: 'assistant',
      model: '',
      content: [{ type: 'text', text: 'hi' }],
    });
    return out.length === 1 && out[0]?.model === undefined;
  }
  if (scenario === 'model_missing_omitted') {
    const out = oneUserV2({
      type: 'assistant',
      content: [{ type: 'text', text: 'hi' }],
    });
    return out.length === 1 && out[0]?.model === undefined;
  }
  if (scenario === 'usage_full') {
    const out = oneUserV2({
      type: 'assistant',
      content: [{ type: 'text', text: 'hi' }],
      tokens: { input: 1, output: 2, cache: { read: 3, write: 1 }, reasoning: 4 },
    });
    const blocks = out[0]?.blocks ?? [];
    const usage = block(blocks, 1);
    return (
      blocks.length === 2 &&
      block(blocks, 0)['type'] === 'text' &&
      usage['type'] === 'usage' &&
      usage['inputTokens'] === 1 &&
      usage['outputTokens'] === 2 &&
      usage['cachedInputTokens'] === 3 &&
      usage['cacheWriteTokens'] === 1 &&
      usage['reasoningTokens'] === 4 &&
      usage['contextTokens'] === 5
    );
  }
  if (scenario === 'usage_cache_write_only_positive') {
    const out = oneUserV2({
      type: 'assistant',
      content: [{ type: 'text', text: 'hi' }],
      tokens: { cache: { write: 2 } },
    });
    const usage = block(out[0]?.blocks ?? [], 1);
    return (
      usage['type'] === 'usage' &&
      usage['cacheWriteTokens'] === 2 &&
      usage['contextTokens'] === 2 &&
      usage['inputTokens'] === undefined
    );
  }
  if (scenario === 'usage_cache_write_zero_only') {
    const out = oneUserV2({
      type: 'assistant',
      content: [{ type: 'text', text: 'hi' }],
      tokens: { cache: { write: 0 } },
    });
    const blocks = out[0]?.blocks ?? [];
    return blocks.length === 1;
  }
  if (scenario === 'usage_cache_write_zero_with_output') {
    const out = oneUserV2({
      type: 'assistant',
      content: [{ type: 'text', text: 'hi' }],
      tokens: { output: 5, cache: { write: 0 } },
    });
    const blocks = out[0]?.blocks ?? [];
    const usage = block(blocks, 1);
    return (
      blocks.length === 2 &&
      usage['type'] === 'usage' &&
      usage['outputTokens'] === 5 &&
      usage['cacheWriteTokens'] === 0 &&
      usage['contextTokens'] === undefined
    );
  }
  if (scenario === 'usage_reasoning_only_dropped') {
    const out = oneUserV2({
      type: 'assistant',
      content: [{ type: 'text', text: 'hi' }],
      tokens: { reasoning: 2 },
    });
    return (out[0]?.blocks ?? []).length === 1;
  }
  if (scenario === 'usage_cache_read_only') {
    const out = oneUserV2({
      type: 'assistant',
      content: [{ type: 'text', text: 'hi' }],
      tokens: { cache: { read: 3 } },
    });
    const blocks = out[0]?.blocks ?? [];
    const usage = block(blocks, 1);
    return (
      blocks.length === 2 &&
      usage['type'] === 'usage' &&
      usage['cachedInputTokens'] === 3 &&
      usage['contextTokens'] === 3 &&
      usage['inputTokens'] === undefined
    );
  }
  if (scenario === 'usage_non_record') {
    const out = oneUserV2({
      type: 'assistant',
      content: [{ type: 'text', text: 'hi' }],
      tokens: 'nope',
    });
    return (out[0]?.blocks ?? []).length === 1;
  }
  return true;
};
