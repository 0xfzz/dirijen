/**
 * DIRECT + MODELED — the transcript tool/artifact rules import the production
 * `parseClaudeTranscript` from `packages/adapter-claude/src/claude-transcript.ts`
 * (a pure re-export of `claude-transcript-pure.ts`); the quota window rules are
 * modeled from `packages/adapter-claude/src/claude-quota.ts`, which cannot be
 * imported because it pulls `@dirijen/exec`/`@dirijen/platform/fs` and
 * TLA-ts fails loading `node:readline` at `packages/platform/src/ctx/fs.ts:9`.
 *
 * State: quota clamp/status inputs; transcript fixture selector.
 * Bounds: 5 percent presets; 4 status presets; 4 labels; 8 transcript fixtures.
 * No constraints or symmetry reductions.
 * Exclusions: quota network/filesystem I/O, JSONL parsing beyond the fixed
 * fixtures, base64 payload bytes beyond artifact ids.
 *
 * @covers packages/adapter-claude/src/claude-quota.ts packages/adapter-claude/src/claude-transcript.ts
 */
import { parseClaudeTranscript } from '../src/claude-transcript.ts';

type PercentPreset = 'absent' | 'neg' | 'half' | 'warn' | 'full' | 'over';
type StatusPreset = 'absent' | 'allowed' | 'warning' | 'rejected';
type LabelPreset = 'five_hour' | 'constructor' | 'extra_usage' | 'other';
type TranscriptCase =
  | 'tool_call_open'
  | 'tool_result_ok'
  | 'tool_result_failed'
  | 'tool_result_orphan'
  | 'artifact_image_dedupe'
  | 'artifact_image_distinct'
  | 'artifact_document'
  | 'artifact_invalid_fallback';

interface QuotaResult {
  emitted: boolean;
  percent: number;
  status: string;
  windowSeconds: number;
}

let percentPreset: PercentPreset = 'absent';
let statusPreset: StatusPreset = 'absent';
let labelPreset: LabelPreset = 'five_hour';
let transcriptCase: TranscriptCase = 'tool_result_ok';

export const chooseQuotaInputs = (percent: PercentPreset, status: StatusPreset, label: LabelPreset) => {
  percentPreset = percent;
  statusPreset = status;
  labelPreset = label;
};

export const chooseTranscriptCase = (next: TranscriptCase) => {
  transcriptCase = next;
};

const evaluateQuotaWindow = (): QuotaResult => {
  if (labelPreset === 'extra_usage') {
    return { emitted: false, percent: -1, status: 'none', windowSeconds: -1 };
  }
  const raw =
    percentPreset === 'neg'
      ? -10
      : percentPreset === 'half'
        ? 50
        : percentPreset === 'warn'
          ? 95
          : percentPreset === 'full'
            ? 100
            : percentPreset === 'over'
              ? 150
              : undefined;
  const usedPercent = raw === undefined ? undefined : Math.round(Math.min(100, Math.max(0, raw)));
  const ownStatus = statusPreset === 'absent' ? undefined : statusPreset;
  if (usedPercent === undefined && ownStatus === undefined) {
    return { emitted: false, percent: -1, status: 'none', windowSeconds: -1 };
  }
  return {
    emitted: true,
    percent: usedPercent === undefined ? -1 : usedPercent,
    // harness-kit quotaStatusForPercent: undefined/<90 allowed, >=100 rejected, else warning.
    status:
      ownStatus ??
      (usedPercent === undefined || usedPercent < 90
        ? 'allowed'
        : usedPercent >= 100
          ? 'rejected'
          : 'warning'),
    windowSeconds: labelPreset === 'five_hour' ? 18000 : -1,
  };
};

export const quotaRulesHold = () => {
  const result = evaluateQuotaWindow();
  if (!result.emitted) {
    return (
      result.percent === -1 &&
      (labelPreset === 'extra_usage' || (percentPreset === 'absent' && statusPreset === 'absent'))
    );
  }
  if (
    result.percent !== -1 &&
    (result.percent < 0 || result.percent > 100 || !Number.isInteger(result.percent))
  ) {
    return false;
  }
  if (statusPreset !== 'absent' && result.status !== statusPreset) return false;
  if (percentPreset === 'neg' && result.percent !== 0) return false;
  if (percentPreset === 'over' && result.percent !== 100) return false;
  if (percentPreset === 'warn' && statusPreset === 'absent' && result.status !== 'warning') return false;
  if (result.windowSeconds !== (labelPreset === 'five_hour' ? 18000 : -1)) return false;
  return true;
};

const jsonl = (...items: unknown[]): string => items.map((item) => JSON.stringify(item)).join('\n');

const transcript = (): string => {
  if (transcriptCase === 'tool_call_open') {
    return jsonl({
      type: 'assistant',
      message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }] },
    });
  }
  if (transcriptCase === 'tool_result_ok' || transcriptCase === 'tool_result_failed') {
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
              is_error: transcriptCase === 'tool_result_failed',
              content: 'trace output',
            },
          ],
        },
      },
    );
  }
  if (transcriptCase === 'tool_result_orphan') {
    return jsonl({
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'missing', content: 'orphan out' }],
      },
    });
  }
  if (transcriptCase === 'artifact_image_dedupe') {
    const source = { type: 'base64', media_type: 'image/png', data: 'AAAA' };
    return jsonl(
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'image', source }] } },
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'image', source }] } },
    );
  }
  if (transcriptCase === 'artifact_image_distinct') {
    return jsonl({
      type: 'assistant',
      message: {
        id: 'm1',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'BBBB' } },
        ],
      },
    });
  }
  if (transcriptCase === 'artifact_document') {
    return jsonl({
      type: 'user',
      message: {
        role: 'user',
        content: [
          {
            type: 'document',
            source: { type: 'base64', media_type: 'application/pdf', data: 'CCCC' },
          },
        ],
      },
    });
  }
  return jsonl({
    type: 'user',
    message: {
      role: 'user',
      content: [{ type: 'image', source: { type: 'text', text: 'not base64' } }],
    },
  });
};

type AnyBlock = Record<string, unknown>;
const blocksOf = (message: { blocks: unknown[] }): AnyBlock[] => message.blocks as AnyBlock[];
const parsedTranscript = () => parseClaudeTranscript(transcript(), 'sess');

export const toolResultAttachesOnlyToOpenCall = () => {
  const parsed = parsedTranscript();
  const toolCalls = parsed.messages.flatMap((message) =>
    message.role === 'assistant' ? blocksOf(message).filter((block) => block['type'] === 'tool_call') : [],
  );
  const toolMessages = parsed.messages.filter((message) => message.role === 'tool');
  if (transcriptCase === 'tool_call_open') {
    return toolCalls.length === 1 && toolCalls[0]?.['status'] === 'in_progress' && toolMessages.length === 0;
  }
  if (transcriptCase === 'tool_result_ok') {
    return (
      toolCalls.length === 1 &&
      toolCalls[0]?.['status'] === 'ok' &&
      toolCalls[0]?.['output'] === 'trace output' &&
      toolMessages.length === 0
    );
  }
  if (transcriptCase === 'tool_result_failed') {
    return (
      toolCalls.length === 1 &&
      toolCalls[0]?.['status'] === 'failed' &&
      toolCalls[0]?.['output'] === 'trace output' &&
      toolMessages.length === 0
    );
  }
  if (transcriptCase === 'tool_result_orphan') {
    if (toolCalls.length !== 0 || toolMessages.length !== 1) return false;
    const orphan = toolMessages[0];
    return orphan !== undefined && blocksOf(orphan)[0]?.['text'] === 'orphan out';
  }
  return true;
};

export const artifactsDedupeByHash = () => {
  const parsed = parsedTranscript();
  const first = parsed.artifacts[0];
  const second = parsed.artifacts[1];
  if (transcriptCase === 'artifact_image_dedupe') {
    if (first === undefined || parsed.artifacts.length !== 1) return false;
    const labels = parsed.messages.flatMap((message) =>
      blocksOf(message)
        .map((block) => block['text'])
        .filter((text): text is string => typeof text === 'string'),
    );
    return (
      first.mediaType === 'image/png' &&
      first.data === 'AAAA' &&
      typeof first.id === 'string' &&
      first.id.startsWith('artifact_') &&
      labels.length === 2 &&
      labels[0] === labels[1] &&
      labels[0]?.includes(first.id) === true
    );
  }
  if (transcriptCase === 'artifact_image_distinct') {
    return (
      parsed.artifacts.length === 2 &&
      first !== undefined &&
      second !== undefined &&
      first.id !== second.id &&
      first.mediaType === 'image/png' &&
      second.mediaType === 'image/jpeg'
    );
  }
  if (transcriptCase === 'artifact_document') {
    if (first === undefined || parsed.artifacts.length !== 1) return false;
    const message = parsed.messages[0];
    return (
      first.mediaType === 'application/pdf' &&
      first.id.endsWith('.pdf') &&
      message !== undefined &&
      blocksOf(message)[0]?.['text'] === `[document: ${first.id}]`
    );
  }
  if (transcriptCase === 'artifact_invalid_fallback') {
    const message = parsed.messages[0];
    return (
      parsed.artifacts.length === 0 &&
      parsed.messages.length === 1 &&
      message !== undefined &&
      blocksOf(message)[0]?.['text'] === '[image]'
    );
  }
  return true;
};
