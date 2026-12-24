/**
 * MODELED — mirrors Pi persisted transcript folding and history-page wiring in
 * `packages/adapter-pi/src/pi-history.ts` (`foldPiTranscript`,
 * `readPiHistory`). The module imports `@dirijen/harness-kit` and
 * `@dirijen/platform/fs`, whose Node built-ins TLA-ts cannot load, so the fold
 * rules are replicated here with the small Pi-event helpers
 * (`extractContentText`, `toolKindFor`, `toolLocationsFor`, `usageFromPi`) they
 * depend on. `readPiHistory` is modeled as a composition over a virtual file
 * lookup/read and the documented newest-first page rule.
 *
 * State: `scenario` selects one representative JSONL fixture or history-read
 * fixture.
 * Bounds: literal scenario enum; fixtures contain at most six JSONL lines and
 * at most three folded messages.
 * No constraints or symmetry reductions.
 * Properties: blank/malformed/non-message lines and invalid roles/records are
 * skipped; user messages require nonblank extracted text and keep raw text/id/
 * timestamp precedence (message numeric timestamp, then parseable entry ISO,
 * then 0); assistant messages filter empty/nonstring text and thinking blocks,
 * map tool calls with kind/input/locations/name fallback, append usage blocks
 * only for valid finite fields with summed context tokens, and compose
 * `provider/model` only when the raw model has no slash; bashExecution maps
 * cancelled->declined, nonzero exit->failed else ok and omits empty output;
 * toolResult attaches only to an existing nonempty tool-call id (latest call
 * for duplicate ids), flips status failed only for strict `isError: true`,
 * replaces output only when content yields text, and emits no own message;
 * emitted ids/seqs use the original JSONL line index; readPiHistory returns an
 * empty page when the session file is missing, otherwise folds then pages
 * newest-first with the requested cursor/limit.
 * Exclusions: real filesystem lookup/reads, exact session lookup rules
 * (`sessions.tla.ts`), paging error/clamp edge cases beyond the exercised
 * wiring (`history-page.tla.ts`), artifact/mutation aliasing beyond the
 * modeled tool-result updates, Markdown/HTML rendering.
 *
 * @covers packages/adapter-pi/src/pi-history.ts
 */
type Scenario =
  | 'fold_empty'
  | 'fold_blank_lines'
  | 'fold_garbage_lines'
  | 'fold_user_string'
  | 'fold_user_blocks_joined'
  | 'fold_user_blank_skipped'
  | 'fold_user_iso_timestamp'
  | 'fold_user_msg_timestamp_wins'
  | 'fold_user_bad_timestamp_zero'
  | 'fold_user_trim_preserved'
  | 'fold_tool_result_orphan'
  | 'fold_assistant_blocks_filter'
  | 'fold_assistant_toolcall_args_missing'
  | 'fold_assistant_toolcall_null_args'
  | 'fold_assistant_usage'
  | 'fold_assistant_usage_only'
  | 'fold_assistant_usage_empty'
  | 'fold_assistant_usage_zero'
  | 'fold_assistant_model_provider_compose'
  | 'fold_assistant_model_existing_slash'
  | 'fold_assistant_model_only'
  | 'fold_assistant_provider_without_model'
  | 'fold_assistant_content_not_array'
  | 'fold_assistant_no_blocks_skip'
  | 'fold_tool_result_ok_aliases'
  | 'fold_tool_result_failed'
  | 'fold_tool_result_nonboolean_error'
  | 'fold_tool_result_unknown_call'
  | 'fold_tool_result_empty_callid'
  | 'fold_tool_result_multiple_updates'
  | 'fold_tool_result_string_content'
  | 'fold_duplicate_toolcall_ids'
  | 'fold_bash_status_ok'
  | 'fold_bash_status_failed'
  | 'fold_bash_status_cancelled'
  | 'fold_bash_cancelled_with_zero'
  | 'fold_bash_missing_fields'
  | 'fold_bash_cancelled_string_truthy'
  | 'fold_mixed_line_indices'
  | 'read_history_missing'
  | 'read_history_present_default'
  | 'read_history_paging_wiring';

let scenario: Scenario = 'fold_empty';

export const chooseHistoryScenario = (next: Scenario) => {
  scenario = next;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const extractTextBlocksMirror = (blocks: unknown, separator = '\n'): string | undefined => {
  if (typeof blocks === 'string') return blocks.length > 0 ? blocks : undefined;
  if (!Array.isArray(blocks)) return undefined;
  const parts: string[] = [];
  for (const item of blocks) {
    if (!isRecord(item)) continue;
    if (item['type'] === 'text' && typeof item['text'] === 'string' && item['text'] !== '') {
      parts.push(item['text']);
    }
  }
  return parts.length > 0 ? parts.join(separator) : undefined;
};

const extractContentTextMirror = (value: unknown): string | undefined => {
  if (typeof value === 'string') return value;
  if (!isRecord(value)) return undefined;
  return extractTextBlocksMirror(value['content']);
};

const toolKindForMirror = (name: string): string => {
  if (name === 'read' || name === 'ls' || name === 'find') return 'read';
  if (name === 'grep') return 'search';
  if (name === 'edit' || name === 'write') return 'edit';
  if (name === 'bash' || name === 'powershell') return 'execute';
  return 'other';
};

const toolLocationsForMirror = (args: unknown): Array<Record<string, unknown>> | undefined => {
  if (!isRecord(args)) return undefined;
  const path = str(args['path']);
  if (!path) return undefined;
  const line = num(args['offset']) ?? num(args['line']) ?? num(args['startLine']);
  return [line !== undefined ? { path, line } : { path }];
};

const usageFromPiMirror = (raw: unknown): Record<string, unknown> | undefined => {
  if (!isRecord(raw)) return undefined;
  const input = num(raw['input']);
  const output = num(raw['output']);
  const cacheRead = num(raw['cacheRead']);
  const cacheWrite = num(raw['cacheWrite']);
  const cost = isRecord(raw['cost']) ? num(raw['cost']['total']) : undefined;
  if (
    input === undefined &&
    output === undefined &&
    cacheRead === undefined &&
    cacheWrite === undefined &&
    cost === undefined
  ) {
    return undefined;
  }
  const contextTokens =
    input !== undefined || cacheRead !== undefined || cacheWrite !== undefined
      ? (input ?? 0) + (cacheRead ?? 0) + (cacheWrite ?? 0)
      : undefined;
  return {
    ...(input !== undefined ? { inputTokens: input } : {}),
    ...(output !== undefined ? { outputTokens: output } : {}),
    ...(cacheRead !== undefined ? { cachedInputTokens: cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cacheWriteTokens: cacheWrite } : {}),
    ...(cost !== undefined ? { costUsd: cost } : {}),
    ...(contextTokens !== undefined ? { contextTokens } : {}),
  };
};

const timestampOfMirror = (entry: Record<string, unknown>, message: Record<string, unknown>): number => {
  const msgTs = num(message['timestamp']);
  if (msgTs !== undefined) return msgTs;
  const iso = str(entry['timestamp']);
  if (iso) {
    const parsed = Date.parse(iso);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
};

interface ToolEntry {
  id: string;
  block: Record<string, unknown>;
}

const foldPiTranscriptMirror = (text: string, sessionId: string): Array<Record<string, unknown>> => {
  const messages: Array<Record<string, unknown>> = [];
  const toolBlocks: ToolEntry[] = [];

  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const raw = lines[index];
    if (raw === undefined || raw.trim() === '') continue;
    let entry: unknown;
    try {
      entry = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!isRecord(entry) || entry['type'] !== 'message' || !isRecord(entry['message'])) continue;

    const msg = entry['message'];
    const role = str(msg['role']);
    const at = timestampOfMirror(entry, msg);

    if (role === 'user') {
      const said = extractTextBlocksMirror(msg['content']);
      if (!said || said.trim() === '') continue;
      messages.push({
        id: `native_${index}`,
        sessionId,
        seq: index,
        at,
        role: 'user',
        blocks: [{ type: 'text', text: said }],
      });
      continue;
    }

    if (role === 'toolResult') {
      const callId = str(msg['toolCallId']);
      let block: Record<string, unknown> | undefined;
      if (callId) {
        for (let t = toolBlocks.length - 1; t >= 0; t -= 1) {
          const candidate = toolBlocks[t];
          if (candidate !== undefined && candidate.id === callId) {
            block = candidate.block;
            break;
          }
        }
      }
      if (!block) continue;
      block['status'] = msg['isError'] === true ? 'failed' : 'ok';
      const output = extractContentTextMirror({ content: msg['content'] });
      if (output !== undefined) {
        block['output'] = output;
        block['result'] = output;
      }
      continue;
    }

    if (role === 'bashExecution') {
      const command = str(msg['command']) ?? '';
      const output = str(msg['output']) ?? '';
      const exitCode = num(msg['exitCode']);
      const cancelled = msg['cancelled'] === true;
      const status = cancelled ? 'declined' : exitCode !== undefined && exitCode !== 0 ? 'failed' : 'ok';
      messages.push({
        id: `native_${index}`,
        sessionId,
        seq: index,
        at,
        role: 'tool',
        blocks: [
          {
            type: 'tool_call',
            id: `bash_${index}`,
            name: 'bash',
            input: { command },
            kind: 'execute',
            status,
            ...(output !== '' ? { output, result: output } : {}),
          },
        ],
      });
      continue;
    }

    if (role !== 'assistant' || !Array.isArray(msg['content'])) continue;
    const blocks: Array<Record<string, unknown>> = [];
    for (const part of msg['content']) {
      if (!isRecord(part)) continue;
      if (part['type'] === 'text' && typeof part['text'] === 'string' && part['text'] !== '') {
        blocks.push({ type: 'text', text: part['text'] });
      } else if (
        part['type'] === 'thinking' &&
        typeof part['thinking'] === 'string' &&
        part['thinking'] !== ''
      ) {
        blocks.push({ type: 'thinking', text: part['thinking'] });
      } else if (part['type'] === 'toolCall' && typeof part['id'] === 'string') {
        const name = str(part['name']) ?? 'tool';
        const locations = toolLocationsForMirror(part['arguments']);
        const toolBlock: Record<string, unknown> = {
          type: 'tool_call',
          id: part['id'],
          name,
          ...(part['arguments'] !== undefined ? { input: part['arguments'] } : {}),
          kind: toolKindForMirror(name),
          ...(locations ? { locations } : {}),
          status: 'in_progress',
        };
        toolBlocks.push({ id: part['id'], block: toolBlock });
        blocks.push(toolBlock);
      }
    }
    const usage = usageFromPiMirror(msg['usage']);
    if (usage) blocks.push({ type: 'usage', ...usage });
    if (blocks.length === 0) continue;
    const provider = str(msg['provider']);
    const modelId = str(msg['model']);
    const model = modelId
      ? provider && !modelId.includes('/')
        ? `${provider}/${modelId}`
        : modelId
      : undefined;
    messages.push({
      id: `native_${index}`,
      sessionId,
      seq: index,
      at,
      role: 'assistant',
      blocks,
      ...(model ? { model } : {}),
    });
  }

  return messages;
};

const pageNewestFirstMirror = (
  messages: Array<Record<string, unknown>>,
  cursor: string | undefined,
  limit: number | undefined,
): Record<string, unknown> => {
  const size = Math.min(Math.max(Math.trunc(limit ?? 40), 1), 200);
  let end = messages.length;
  if (cursor !== undefined) {
    const parsed = Number(cursor);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > messages.length) {
      throw new Error(`invalid history cursor '${cursor}'`);
    }
    end = parsed;
  }
  const start = Math.max(0, end - size);
  return { messages: messages.slice(start, end), ...(start > 0 ? { nextCursor: String(start) } : {}) };
};

interface ReadFixture {
  found: boolean;
  text: string;
  cursor?: string | undefined;
  limit?: number;
}

const readPiHistoryMirror = (opts: ReadFixture): Record<string, unknown> => {
  if (!opts.found) return { messages: [] };
  const folded = foldPiTranscriptMirror(opts.text, 'ses-read');
  return pageNewestFirstMirror(folded, opts.cursor, opts.limit);
};

const jsonl = (...items: unknown[]): string => items.map((item) => JSON.stringify(item)).join('\n');
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

const messageLine = (message: Record<string, unknown>, extra?: Record<string, unknown>): string =>
  JSON.stringify({
    type: 'message',
    ...(extra ?? {}),
    message,
  });

export const historyRulesHold = () => {
  if (scenario === 'fold_empty') return foldPiTranscriptMirror('', 'ses-1').length === 0;
  if (scenario === 'fold_blank_lines') {
    return foldPiTranscriptMirror('\n   \n\t\n', 'ses-1').length === 0;
  }
  if (scenario === 'fold_garbage_lines') {
    const text = [
      'not json',
      '[]',
      'null',
      '42',
      '"text"',
      '{}',
      JSON.stringify({ type: 'other', message: { role: 'user', content: 'x' } }),
      JSON.stringify({ type: 'message' }),
      JSON.stringify({ type: 'message', message: 'nope' }),
      JSON.stringify({ type: 'message', message: { role: 'system', content: 'x' } }),
    ].join('\n');
    return foldPiTranscriptMirror(text, 'ses-1').length === 0;
  }
  if (scenario === 'fold_user_string') {
    const text = messageLine({ role: 'user', content: 'hello', timestamp: 123 });
    return sameJson(foldPiTranscriptMirror(text, 'ses-1'), [
      {
        id: 'native_0',
        sessionId: 'ses-1',
        seq: 0,
        at: 123,
        role: 'user',
        blocks: [{ type: 'text', text: 'hello' }],
      },
    ]);
  }
  if (scenario === 'fold_user_blocks_joined') {
    const text = messageLine({
      role: 'user',
      content: [
        null,
        { type: 'text', text: 'a' },
        { type: 'image', data: 'x' },
        { type: 'text', text: '' },
        { type: 'text', text: 7 },
        { type: 'text', text: 'b' },
      ],
      timestamp: 5,
    });
    return sameJson(foldPiTranscriptMirror(text, 's'), [
      {
        id: 'native_0',
        sessionId: 's',
        seq: 0,
        at: 5,
        role: 'user',
        blocks: [{ type: 'text', text: 'a\nb' }],
      },
    ]);
  }
  if (scenario === 'fold_user_blank_skipped') {
    const text = jsonl(
      { type: 'message', message: { role: 'user', content: '   ', timestamp: 1 } },
      { type: 'message', message: { role: 'user', content: '', timestamp: 2 } },
      { type: 'message', message: { role: 'user', content: [{ type: 'text', text: ' ' }], timestamp: 3 } },
      { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'ok' }], timestamp: 4 } },
    );
    const out = foldPiTranscriptMirror(text, 's');
    return (
      out.length === 1 &&
      out[0]?.['seq'] === 3 &&
      sameJson(out[0]?.['blocks'], [{ type: 'text', text: 'ok' }])
    );
  }
  if (scenario === 'fold_user_iso_timestamp') {
    const text = messageLine({ role: 'user', content: 'x' }, { timestamp: '2026-11-01T00:00:00.000Z' });
    const out = foldPiTranscriptMirror(text, 's');
    return out.length === 1 && out[0]?.['at'] === 1793491200000;
  }
  if (scenario === 'fold_user_msg_timestamp_wins') {
    const text = messageLine(
      { role: 'user', content: 'x', timestamp: 100 },
      { timestamp: '2026-11-01T00:00:00.000Z' },
    );
    const out = foldPiTranscriptMirror(text, 's');
    return out.length === 1 && out[0]?.['at'] === 100;
  }
  if (scenario === 'fold_user_bad_timestamp_zero') {
    const text = messageLine({ role: 'user', content: 'x', timestamp: '100' }, { timestamp: 'not-a-date' });
    const out = foldPiTranscriptMirror(text, 's');
    return out.length === 1 && out[0]?.['at'] === 0;
  }
  if (scenario === 'fold_user_trim_preserved') {
    const out = foldPiTranscriptMirror(messageLine({ role: 'user', content: '  hi  ' }), 's');
    return sameJson(out[0]?.['blocks'], [{ type: 'text', text: '  hi  ' }]);
  }
  if (scenario === 'fold_tool_result_orphan') {
    const text = jsonl(
      {
        type: 'message',
        message: {
          role: 'toolResult',
          toolCallId: 'tc1',
          content: [{ type: 'text', text: 'out' }],
          isError: false,
        },
      },
      { type: 'message', message: { role: 'toolResult', content: 'no id' } },
    );
    return foldPiTranscriptMirror(text, 's').length === 0;
  }
  if (scenario === 'fold_assistant_blocks_filter') {
    const text = messageLine({
      role: 'assistant',
      content: [
        null,
        { type: 'text', text: 'hello' },
        { type: 'text', text: '' },
        { type: 'text', text: 7 },
        { type: 'thinking', thinking: 'plan' },
        { type: 'thinking', thinking: '' },
        { type: 'unknown', text: 'x' },
        { type: 'toolCall', id: 'tc1', name: 'read', arguments: { path: 'src/a.ts', offset: 10 } },
      ],
      timestamp: 9,
    });
    return sameJson(foldPiTranscriptMirror(text, 's'), [
      {
        id: 'native_0',
        sessionId: 's',
        seq: 0,
        at: 9,
        role: 'assistant',
        blocks: [
          { type: 'text', text: 'hello' },
          { type: 'thinking', text: 'plan' },
          {
            type: 'tool_call',
            id: 'tc1',
            name: 'read',
            input: { path: 'src/a.ts', offset: 10 },
            kind: 'read',
            locations: [{ path: 'src/a.ts', line: 10 }],
            status: 'in_progress',
          },
        ],
      },
    ]);
  }
  if (scenario === 'fold_assistant_toolcall_args_missing') {
    const text = messageLine({
      role: 'assistant',
      content: [{ type: 'toolCall', id: 'tc1' }],
    });
    return sameJson(foldPiTranscriptMirror(text, 's'), [
      {
        id: 'native_0',
        sessionId: 's',
        seq: 0,
        at: 0,
        role: 'assistant',
        blocks: [{ type: 'tool_call', id: 'tc1', name: 'tool', kind: 'other', status: 'in_progress' }],
      },
    ]);
  }
  if (scenario === 'fold_assistant_toolcall_null_args') {
    const text = messageLine({
      role: 'assistant',
      content: [{ type: 'toolCall', id: '', name: 'bash', arguments: null }],
    });
    return sameJson(foldPiTranscriptMirror(text, 's'), [
      {
        id: 'native_0',
        sessionId: 's',
        seq: 0,
        at: 0,
        role: 'assistant',
        blocks: [
          {
            type: 'tool_call',
            id: '',
            name: 'bash',
            input: null,
            kind: 'execute',
            status: 'in_progress',
          },
        ],
      },
    ]);
  }
  if (scenario === 'fold_assistant_usage') {
    const text = messageLine({
      role: 'assistant',
      content: [{ type: 'text', text: 'ok' }],
      usage: { input: 10, output: 5, cacheRead: 2, cacheWrite: 3, cost: { total: 0.5 } },
    });
    return sameJson(foldPiTranscriptMirror(text, 's'), [
      {
        id: 'native_0',
        sessionId: 's',
        seq: 0,
        at: 0,
        role: 'assistant',
        blocks: [
          { type: 'text', text: 'ok' },
          {
            type: 'usage',
            inputTokens: 10,
            outputTokens: 5,
            cachedInputTokens: 2,
            cacheWriteTokens: 3,
            costUsd: 0.5,
            contextTokens: 15,
          },
        ],
      },
    ]);
  }
  if (scenario === 'fold_assistant_usage_only') {
    const text = messageLine({
      role: 'assistant',
      content: [],
      usage: { input: 0 },
    });
    const out = foldPiTranscriptMirror(text, 's');
    return (
      out.length === 1 && sameJson(out[0]?.['blocks'], [{ type: 'usage', inputTokens: 0, contextTokens: 0 }])
    );
  }
  if (scenario === 'fold_assistant_usage_empty') {
    const text = messageLine({
      role: 'assistant',
      content: [],
      usage: {},
    });
    return foldPiTranscriptMirror(text, 's').length === 0;
  }
  if (scenario === 'fold_assistant_usage_zero') {
    const text = messageLine({
      role: 'assistant',
      content: [],
      usage: { output: 0, cost: { total: 0 } },
    });
    const out = foldPiTranscriptMirror(text, 's');
    return out.length === 1 && sameJson(out[0]?.['blocks'], [{ type: 'usage', outputTokens: 0, costUsd: 0 }]);
  }
  if (scenario === 'fold_assistant_model_provider_compose') {
    const out = foldPiTranscriptMirror(
      messageLine({
        role: 'assistant',
        provider: 'prov',
        model: 'model-1',
        content: [{ type: 'text', text: 'x' }],
      }),
      's',
    );
    return out.length === 1 && out[0]?.['model'] === 'prov/model-1';
  }
  if (scenario === 'fold_assistant_model_existing_slash') {
    const out = foldPiTranscriptMirror(
      messageLine({
        role: 'assistant',
        provider: 'prov',
        model: 'org/model',
        content: [{ type: 'text', text: 'x' }],
      }),
      's',
    );
    return out.length === 1 && out[0]?.['model'] === 'org/model';
  }
  if (scenario === 'fold_assistant_model_only') {
    const out = foldPiTranscriptMirror(
      messageLine({
        role: 'assistant',
        model: 'm',
        content: [{ type: 'text', text: 'x' }],
      }),
      's',
    );
    return out.length === 1 && out[0]?.['model'] === 'm';
  }
  if (scenario === 'fold_assistant_provider_without_model') {
    const out = foldPiTranscriptMirror(
      messageLine({
        role: 'assistant',
        provider: 'prov',
        content: [{ type: 'text', text: 'x' }],
      }),
      's',
    );
    return out.length === 1 && !Object.hasOwn(out[0] ?? {}, 'model');
  }
  if (scenario === 'fold_assistant_content_not_array') {
    return foldPiTranscriptMirror(messageLine({ role: 'assistant', content: 'hi' }), 's').length === 0;
  }
  if (scenario === 'fold_assistant_no_blocks_skip') {
    const text = messageLine({
      role: 'assistant',
      content: [{ type: 'text', text: '' }, { type: 'unknown' }, null],
    });
    return foldPiTranscriptMirror(text, 's').length === 0;
  }
  if (scenario === 'fold_tool_result_ok_aliases') {
    const text = jsonl(
      {
        type: 'message',
        message: {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'tc1', name: 'read', arguments: { path: 'a.ts' } }],
        },
      },
      {
        type: 'message',
        message: {
          role: 'toolResult',
          toolCallId: 'tc1',
          content: [{ type: 'text', text: 'line 1' }],
          isError: false,
        },
      },
    );
    return sameJson(foldPiTranscriptMirror(text, 's'), [
      {
        id: 'native_0',
        sessionId: 's',
        seq: 0,
        at: 0,
        role: 'assistant',
        blocks: [
          {
            type: 'tool_call',
            id: 'tc1',
            name: 'read',
            input: { path: 'a.ts' },
            kind: 'read',
            locations: [{ path: 'a.ts' }],
            status: 'ok',
            output: 'line 1',
            result: 'line 1',
          },
        ],
      },
    ]);
  }
  if (scenario === 'fold_tool_result_failed') {
    const text = jsonl(
      {
        type: 'message',
        message: { role: 'assistant', content: [{ type: 'toolCall', id: 'tc1', name: 'bash' }] },
      },
      {
        type: 'message',
        message: { role: 'toolResult', toolCallId: 'tc1', isError: true, content: [] },
      },
    );
    const out = foldPiTranscriptMirror(text, 's');
    const blocks = out[0]?.['blocks'] as Array<Record<string, unknown>> | undefined;
    const block = blocks?.[0];
    return (
      block?.['status'] === 'failed' &&
      !Object.hasOwn(block ?? {}, 'output') &&
      !Object.hasOwn(block ?? {}, 'result')
    );
  }
  if (scenario === 'fold_tool_result_nonboolean_error') {
    const text = jsonl(
      {
        type: 'message',
        message: { role: 'assistant', content: [{ type: 'toolCall', id: 'tc1' }] },
      },
      {
        type: 'message',
        message: {
          role: 'toolResult',
          toolCallId: 'tc1',
          isError: 'true',
          content: [{ type: 'text', text: 'ok' }],
        },
      },
    );
    const out = foldPiTranscriptMirror(text, 's');
    const blocks = out[0]?.['blocks'] as Array<Record<string, unknown>> | undefined;
    return blocks?.[0]?.['status'] === 'ok' && blocks?.[0]?.['output'] === 'ok';
  }
  if (scenario === 'fold_tool_result_unknown_call') {
    const text = jsonl(
      {
        type: 'message',
        message: { role: 'assistant', content: [{ type: 'toolCall', id: 'tc1' }] },
      },
      {
        type: 'message',
        message: {
          role: 'toolResult',
          toolCallId: 'other',
          content: [{ type: 'text', text: 'x' }],
          isError: true,
        },
      },
    );
    const out = foldPiTranscriptMirror(text, 's');
    const blocks = out[0]?.['blocks'] as Array<Record<string, unknown>> | undefined;
    return (
      out.length === 1 &&
      blocks?.[0]?.['status'] === 'in_progress' &&
      !Object.hasOwn(blocks?.[0] ?? {}, 'output')
    );
  }
  if (scenario === 'fold_tool_result_empty_callid') {
    const text = jsonl(
      {
        type: 'message',
        message: { role: 'assistant', content: [{ type: 'toolCall', id: '' }] },
      },
      {
        type: 'message',
        message: {
          role: 'toolResult',
          toolCallId: '',
          content: [{ type: 'text', text: 'x' }],
        },
      },
    );
    const out = foldPiTranscriptMirror(text, 's');
    const blocks = out[0]?.['blocks'] as Array<Record<string, unknown>> | undefined;
    return blocks?.[0]?.['status'] === 'in_progress';
  }
  if (scenario === 'fold_tool_result_multiple_updates') {
    const text = jsonl(
      {
        type: 'message',
        message: { role: 'assistant', content: [{ type: 'toolCall', id: 'tc1' }] },
      },
      {
        type: 'message',
        message: {
          role: 'toolResult',
          toolCallId: 'tc1',
          content: [{ type: 'text', text: 'first' }],
          isError: false,
        },
      },
      {
        type: 'message',
        message: {
          role: 'toolResult',
          toolCallId: 'tc1',
          content: [],
          isError: true,
        },
      },
    );
    const out = foldPiTranscriptMirror(text, 's');
    const blocks = out[0]?.['blocks'] as Array<Record<string, unknown>> | undefined;
    return (
      blocks?.[0]?.['status'] === 'failed' &&
      blocks?.[0]?.['output'] === 'first' &&
      blocks?.[0]?.['result'] === 'first'
    );
  }
  if (scenario === 'fold_tool_result_string_content') {
    const text = jsonl(
      {
        type: 'message',
        message: { role: 'assistant', content: [{ type: 'toolCall', id: 'tc1' }] },
      },
      {
        type: 'message',
        message: { role: 'toolResult', toolCallId: 'tc1', content: 'plain' },
      },
    );
    const out = foldPiTranscriptMirror(text, 's');
    const blocks = out[0]?.['blocks'] as Array<Record<string, unknown>> | undefined;
    return blocks?.[0]?.['output'] === 'plain' && blocks?.[0]?.['result'] === 'plain';
  }
  if (scenario === 'fold_duplicate_toolcall_ids') {
    const text = jsonl(
      {
        type: 'message',
        message: {
          role: 'assistant',
          content: [
            { type: 'toolCall', id: 'tc1', name: 'read' },
            { type: 'toolCall', id: 'tc1', name: 'bash' },
          ],
        },
      },
      {
        type: 'message',
        message: {
          role: 'toolResult',
          toolCallId: 'tc1',
          content: [{ type: 'text', text: 'second' }],
          isError: false,
        },
      },
    );
    const out = foldPiTranscriptMirror(text, 's');
    const blocks = (out[0]?.['blocks'] ?? []) as Array<Record<string, unknown>>;
    return (
      blocks.length === 2 &&
      blocks[0]?.['status'] === 'in_progress' &&
      !Object.hasOwn(blocks[0] ?? {}, 'output') &&
      blocks[1]?.['status'] === 'ok' &&
      blocks[1]?.['output'] === 'second'
    );
  }
  if (scenario === 'fold_bash_status_ok') {
    const text = messageLine({
      role: 'bashExecution',
      command: 'ls',
      output: 'a',
      exitCode: 0,
      cancelled: false,
      timestamp: 7,
    });
    return sameJson(foldPiTranscriptMirror(text, 's'), [
      {
        id: 'native_0',
        sessionId: 's',
        seq: 0,
        at: 7,
        role: 'tool',
        blocks: [
          {
            type: 'tool_call',
            id: 'bash_0',
            name: 'bash',
            input: { command: 'ls' },
            kind: 'execute',
            status: 'ok',
            output: 'a',
            result: 'a',
          },
        ],
      },
    ]);
  }
  if (scenario === 'fold_bash_status_failed') {
    const out = foldPiTranscriptMirror(
      messageLine({ role: 'bashExecution', command: 'x', exitCode: 2, cancelled: false }),
      's',
    );
    const blocks = (out[0]?.['blocks'] ?? []) as Array<Record<string, unknown>>;
    return (
      blocks[0]?.['status'] === 'failed' &&
      !Object.hasOwn(blocks[0] ?? {}, 'output') &&
      !Object.hasOwn(blocks[0] ?? {}, 'result')
    );
  }
  if (scenario === 'fold_bash_status_cancelled') {
    const out = foldPiTranscriptMirror(
      messageLine({ role: 'bashExecution', command: 'x', exitCode: 2, cancelled: true }),
      's',
    );
    const blocks = (out[0]?.['blocks'] ?? []) as Array<Record<string, unknown>>;
    return blocks[0]?.['status'] === 'declined';
  }
  if (scenario === 'fold_bash_cancelled_with_zero') {
    const out = foldPiTranscriptMirror(
      messageLine({ role: 'bashExecution', command: 'x', exitCode: 0, cancelled: true }),
      's',
    );
    const blocks = (out[0]?.['blocks'] ?? []) as Array<Record<string, unknown>>;
    return blocks[0]?.['status'] === 'declined';
  }
  if (scenario === 'fold_bash_missing_fields') {
    const out = foldPiTranscriptMirror(messageLine({ role: 'bashExecution' }), 's');
    return sameJson(out[0]?.['blocks'], [
      {
        type: 'tool_call',
        id: 'bash_0',
        name: 'bash',
        input: { command: '' },
        kind: 'execute',
        status: 'ok',
      },
    ]);
  }
  if (scenario === 'fold_bash_cancelled_string_truthy') {
    const out = foldPiTranscriptMirror(
      messageLine({ role: 'bashExecution', command: 'x', exitCode: 1, cancelled: 'true' }),
      's',
    );
    const blocks = (out[0]?.['blocks'] ?? []) as Array<Record<string, unknown>>;
    return blocks[0]?.['status'] === 'failed';
  }
  if (scenario === 'fold_mixed_line_indices') {
    const text = [
      'garbage',
      messageLine({ role: 'user', content: 'hi', timestamp: 1 }),
      '',
      messageLine({
        role: 'assistant',
        provider: 'p',
        model: 'm',
        content: [{ type: 'toolCall', id: 'tc1', name: 'read', arguments: { path: 'a.ts' } }],
        timestamp: 2,
      }),
      messageLine({
        role: 'toolResult',
        toolCallId: 'tc1',
        content: [{ type: 'text', text: 'res' }],
        isError: false,
        timestamp: 3,
      }),
      messageLine({ role: 'bashExecution', command: 'echo', output: 'x', exitCode: 0, timestamp: 4 }),
      '',
    ].join('\n');
    return sameJson(foldPiTranscriptMirror(text, 's'), [
      {
        id: 'native_1',
        sessionId: 's',
        seq: 1,
        at: 1,
        role: 'user',
        blocks: [{ type: 'text', text: 'hi' }],
      },
      {
        id: 'native_3',
        sessionId: 's',
        seq: 3,
        at: 2,
        role: 'assistant',
        blocks: [
          {
            type: 'tool_call',
            id: 'tc1',
            name: 'read',
            input: { path: 'a.ts' },
            kind: 'read',
            locations: [{ path: 'a.ts' }],
            status: 'ok',
            output: 'res',
            result: 'res',
          },
        ],
        model: 'p/m',
      },
      {
        id: 'native_5',
        sessionId: 's',
        seq: 5,
        at: 4,
        role: 'tool',
        blocks: [
          {
            type: 'tool_call',
            id: 'bash_5',
            name: 'bash',
            input: { command: 'echo' },
            kind: 'execute',
            status: 'ok',
            output: 'x',
            result: 'x',
          },
        ],
      },
    ]);
  }
  if (scenario === 'read_history_missing') {
    const page = readPiHistoryMirror({ found: false, text: '' });
    return sameJson(page, { messages: [] });
  }
  if (scenario === 'read_history_present_default') {
    const text = jsonl(
      { type: 'message', message: { role: 'user', content: 'u', timestamp: 1 } },
      {
        type: 'message',
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: 'a' }],
          timestamp: 2,
        },
      },
    );
    const page = readPiHistoryMirror({ found: true, text });
    return sameJson(page, {
      messages: foldPiTranscriptMirror(text, 'ses-read'),
    });
  }
  if (scenario === 'read_history_paging_wiring') {
    const text = jsonl(
      { type: 'message', message: { role: 'user', content: 'one', timestamp: 1 } },
      { type: 'message', message: { role: 'user', content: 'two', timestamp: 2 } },
      { type: 'message', message: { role: 'user', content: 'three', timestamp: 3 } },
    );
    const first = readPiHistoryMirror({ found: true, text, limit: 1 });
    const cursor = first['nextCursor'];
    const second = readPiHistoryMirror({
      found: true,
      text,
      cursor: typeof cursor === 'string' ? cursor : undefined,
      limit: 1,
    });
    const firstMsgs = first['messages'] as Array<Record<string, unknown>>;
    const secondMsgs = second['messages'] as Array<Record<string, unknown>>;
    return (
      firstMsgs.length === 1 &&
      firstMsgs[0]?.['seq'] === 2 &&
      first['nextCursor'] === '2' &&
      secondMsgs.length === 1 &&
      secondMsgs[0]?.['seq'] === 1 &&
      second['nextCursor'] === '1'
    );
  }
  return false;
};
