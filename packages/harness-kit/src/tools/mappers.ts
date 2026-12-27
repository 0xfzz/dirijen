/**
 * Per-adapter tool normalization contract and the shared event wrapper.
 *
 * An adapter's mapper maps its own native tool names/kinds to canonical
 * `ToolActivityInput` fields; `normalizeToolEvent` attaches that activity to
 * `tool.call` / `tool.result` events while preserving the legacy raw fields for
 * old clients and search.
 */
import {
  type AgentEvent,
  finalizeToolBlockActivity,
  isMeaningfulToolValue,
  mergeToolActivity,
  type ToolActivity,
  type ToolActivityInput,
  type ToolCallBlockLike,
  type ToolChecklistItem,
  type ToolChecklistStatus,
  type ToolContent,
  type ToolFact,
  type ToolKind,
  type ToolLocation,
  type ToolOperation,
} from '@dirijen/protocol/adapter';
import { isRecord, num } from '../data/get.ts';
import { buildToolActivity, operationForKind, subjectFromLocations } from './activity.ts';
import { toolFileChangesFromInput, toolFileChangesFromResult } from './changes.ts';
import { extractToolContent, readableContentText, redactInlineBinary } from './content.ts';
import { resolveSubjectKeys, type ToolPayloadFormat, type ToolSubjectKeyAliases } from './formats.ts';

export interface ToolClassifyInput {
  readonly name: string;
  readonly kind?: ToolKind | undefined;
  readonly title?: string | undefined;
  readonly input?: unknown;
}

export interface ClassifiedTool {
  readonly operation: ToolOperation;
  readonly label?: string | undefined;
  readonly nativeName: string;
  readonly kind?: ToolKind | undefined;
  readonly title?: string | undefined;
}

export interface ToolNormalizerSpec {
  /** Native tool name/kind/title -> canonical operation, or undefined to fall back. */
  classify(input: ToolClassifyInput): { operation: ToolOperation; label?: string } | undefined;
  /** Native input -> canonical subject/facts/changes, when this harness needs special handling. */
  describeInput?(input: unknown, classified: ClassifiedTool): Partial<ToolActivityInput>;
  /** Native result/output -> canonical content/facts/changes/error. */
  describeResult?(result: unknown, input: unknown, classified: ClassifiedTool): Partial<ToolActivityInput>;
  /**
   * Adapter-owned payload formats (field alias tables, patch syntaxes, shape
   * hooks). Omitted uses the built-in compatibility preset.
   */
  formats?: readonly ToolPayloadFormat[];
  /** Subject-field alias overrides layered over the resolved formats. */
  subjectKeys?: Partial<ToolSubjectKeyAliases>;
}

function hasCommandValue(input: unknown, commandKeys: readonly string[]): boolean {
  if (!isRecord(input)) return false;
  for (const key of commandKeys) {
    const value = input[key];
    if (typeof value === 'string' && value.trim() !== '') return true;
    if (Array.isArray(value) && value.some((item) => typeof item === 'string' && item.trim() !== '')) {
      return true;
    }
  }
  return false;
}

export function classifyTool(input: ToolClassifyInput, spec?: ToolNormalizerSpec): ClassifiedTool {
  const classified = spec?.classify(input);
  // Known kinds map to built-in operations; guard `execute -> shell` so unknown
  // non-shell tools carrying `kind: 'execute'` (e.g. wrapper/meta tools) do not
  // get routed to shell UI without a command field.
  let byKind = operationForKind(input.kind);
  if (classified === undefined && byKind === 'shell') {
    const commandKeys = resolveSubjectKeys(spec?.formats, spec?.subjectKeys).command;
    const lower = input.name.trim().toLowerCase();
    if (
      lower !== '' &&
      lower !== 'shell' &&
      lower !== 'execute' &&
      !hasCommandValue(input.input, commandKeys)
    ) {
      byKind = 'other';
    }
  }
  const operation = classified?.operation ?? byKind ?? 'other';
  const explicitName = input.name !== '' ? input.name : undefined;
  return {
    operation,
    nativeName: explicitName ?? '',
    ...(classified?.label !== undefined ? { label: classified.label } : {}),
    ...(input.kind !== undefined ? { kind: input.kind } : {}),
    ...(input.title !== undefined ? { title: input.title } : {}),
  };
}

function pickString(record: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return undefined;
}

function exitCodeFactFromResult(result: unknown): ToolFact | undefined {
  if (!isRecord(result)) return undefined;
  const meta = isRecord(result['metadata']) ? result['metadata'] : undefined;
  const code =
    num(result['exitCode']) ??
    num(result['exit_code']) ??
    num(result['exit']) ??
    num(meta?.['exitCode']) ??
    num(meta?.['exit_code']) ??
    num(meta?.['exit']);
  if (code === undefined) return undefined;
  return { label: 'Exit code', value: String(code), mono: true };
}

function hasExitFact(facts: readonly ToolFact[] | undefined): boolean {
  if (!facts) return false;
  return facts.some((fact) => /^(exit(\s*code)?|status\s*code)$/i.test(fact.label.trim()));
}

function subjectFromInputGeneric(
  input: unknown,
  classified: ClassifiedTool,
  keys: ToolSubjectKeyAliases,
): ToolActivityInput['subject'] {
  if (!isRecord(input)) return undefined;
  if (classified.operation === 'shell') {
    const command = pickString(input, keys.command);
    if (command !== undefined) {
      return {
        type: 'command',
        command,
        ...(typeof input['cwd'] === 'string' && input['cwd'] !== '' ? { cwd: input['cwd'] } : {}),
      };
    }
  }
  if (
    classified.operation === 'read' ||
    classified.operation === 'write' ||
    classified.operation === 'edit' ||
    classified.operation === 'delete' ||
    classified.operation === 'move'
  ) {
    const path = pickString(input, keys.path);
    if (path !== undefined) {
      const line =
        typeof input['line'] === 'number'
          ? input['line']
          : typeof input['offset'] === 'number'
            ? input['offset']
            : undefined;
      return { type: 'file', path, ...(line !== undefined ? { line } : {}) };
    }
  }
  if (classified.operation === 'list') {
    const path = pickString(input, keys.listPath);
    if (path !== undefined) return { type: 'file', path };
  }
  if (classified.operation === 'search' || classified.operation === 'web_search') {
    const query = pickString(input, keys.query);
    if (query !== undefined) {
      const path = pickString(input, keys.searchPath);
      const glob = pickString(input, keys.glob);
      return {
        type: 'search',
        query,
        ...(path !== undefined ? { path } : {}),
        ...(glob !== undefined ? { glob } : {}),
      };
    }
  }
  if (classified.operation === 'fetch') {
    const url = pickString(input, keys.url);
    if (url !== undefined) return { type: 'url', url };
  }
  if (classified.operation === 'question') {
    const questionsKey = keys.questions[0] ?? 'questions';
    const questionKey = keys.question[0] ?? 'question';
    const questions = input[questionsKey];
    if (Array.isArray(questions)) {
      const first = questions[0];
      if (isRecord(first) && typeof first[questionKey] === 'string' && first[questionKey] !== '') {
        return { type: 'question', question: first[questionKey] };
      }
    }
    const question = input[questionKey];
    if (typeof question === 'string' && question !== '') return { type: 'question', question };
  }
  if (classified.operation === 'agent') {
    const agentId = pickString(input, keys.agentId);
    const title = pickString(input, keys.agentTitle);
    if (agentId !== undefined || title !== undefined) {
      return {
        type: 'agent',
        ...(agentId !== undefined ? { agentId } : {}),
        ...(title !== undefined ? { title } : {}),
      };
    }
  }
  return undefined;
}

function mergeActivityInput(
  base: ToolActivityInput,
  patch: Partial<ToolActivityInput> | undefined,
): ToolActivityInput {
  if (!patch) return base;
  const facts = [...(base.facts ?? [])];
  for (const fact of patch.facts ?? []) {
    const index = facts.findIndex((item) => item.label === fact.label);
    if (index >= 0) facts[index] = fact;
    else facts.push(fact);
  }
  const changes = [...(base.changes ?? [])];
  for (const change of patch.changes ?? []) {
    const index = changes.findIndex((item) => item.path === change.path);
    if (index >= 0) changes[index] = change;
    else changes.push(change);
  }
  const content = [...(base.content ?? []), ...(patch.content ?? [])];
  // A generic fallback operation must never erase an explicit or more specific
  // operation already attached by an adapter spec (same rule as protocol merge).
  const explicitOperation =
    base.operation !== undefined && base.operation !== 'other' ? base.operation : undefined;
  const operation =
    patch.operation === undefined
      ? (base.operation ?? 'other')
      : patch.operation === 'other' && explicitOperation !== undefined
        ? explicitOperation
        : patch.operation;
  return {
    ...base,
    ...patch,
    operation,
    ...(facts.length > 0 ? { facts } : {}),
    ...(changes.length > 0 ? { changes } : {}),
    ...(content.length > 0 ? { content } : {}),
  };
}

function baseActivityFor(
  classified: ClassifiedTool,
  locations: readonly ToolLocation[] | undefined,
): ToolActivityInput {
  const subject = subjectFromLocations(locations);
  return buildToolActivity({
    operation: classified.operation,
    label: classified.label,
    nativeName: classified.nativeName,
    subject,
  });
}

function withActivity<E extends Extract<AgentEvent, { type: 'tool.call' | 'tool.result' }>>(
  event: E,
  activity: ToolActivityInput,
): E {
  const merged = mergeActivityInput(event.activity ?? {}, activity);
  return { ...event, activity: merged };
}

function applyInputNormalization(
  activity: ToolActivityInput,
  input: unknown,
  classified: ClassifiedTool,
  spec: ToolNormalizerSpec | undefined,
): ToolActivityInput {
  let next = activity;
  const described = spec?.describeInput?.(input, classified);
  const describedHasInput = described !== undefined && Object.hasOwn(described, 'input');
  if (described) {
    const sanitizedDescribed =
      described.input !== undefined
        ? { ...described, input: redactInlineBinary(described.input) }
        : described;
    next = mergeActivityInput(next, sanitizedDescribed);
  }
  if (
    !describedHasInput &&
    next.input === undefined &&
    isMeaningfulToolValue(input, { emptyArrayIsMeaningful: true })
  ) {
    next = { ...next, input: redactInlineBinary(input) };
  }
  const effectiveOperation = next.operation ?? classified.operation;
  const effectiveClassified: ClassifiedTool =
    effectiveOperation === classified.operation
      ? classified
      : { ...classified, operation: effectiveOperation };
  if (next.subject === undefined) {
    const genericSubject = subjectFromInputGeneric(
      input,
      effectiveClassified,
      resolveSubjectKeys(spec?.formats, spec?.subjectKeys),
    );
    if (genericSubject) next = { ...next, subject: genericSubject };
  }
  if (next.changes === undefined && effectiveOperation !== 'other') {
    const changes = toolFileChangesFromInput(input, {
      allowWrite: effectiveOperation === 'write',
      ...(spec?.formats !== undefined ? { formats: spec.formats } : {}),
    });
    if (changes.length > 0) next = { ...next, changes };
  }
  return next;
}

/**
 * Normalize one agent event. Unrecognized tools still receive canonical
 * `other` activity (`{ operation: 'other', subject, input, nativeName }`) so
 * clients can display the raw native name and payload; MCP tools classify as `mcp`.
 */
export function normalizeToolEvent(event: AgentEvent, spec?: ToolNormalizerSpec): AgentEvent {
  if (event.type !== 'tool.call' && event.type !== 'tool.result') return event;
  const explicitName = event.name !== undefined && event.name !== '' ? event.name : undefined;
  const classified = classifyTool(
    {
      name: explicitName ?? '',
      ...(event.kind !== undefined ? { kind: event.kind } : {}),
      ...(event.title !== undefined ? { title: event.title } : {}),
      ...(event.input !== undefined ? { input: event.input } : {}),
    },
    spec,
  );

  let activity = baseActivityFor(classified, event.locations);
  if (event.input !== undefined) {
    activity = applyInputNormalization(activity, event.input, classified, spec);
  }

  if (event.type === 'tool.call') {
    return withActivity(event, activity);
  }

  const effectiveOperation = activity.operation ?? classified.operation;
  const effectiveClassified: ClassifiedTool =
    effectiveOperation === classified.operation
      ? classified
      : { ...classified, operation: effectiveOperation };
  const described = spec?.describeResult?.(event.result, event.input, effectiveClassified);
  if (described) activity = mergeActivityInput(activity, described);
  if (activity.content === undefined && event.result !== undefined) {
    const content = extractToolContent(event.result);
    if (content.length > 0) activity = { ...activity, content };
  }
  if (event.result !== undefined && !hasExitFact(activity.facts)) {
    const exitFact = exitCodeFactFromResult(event.result);
    if (exitFact !== undefined) activity = mergeActivityInput(activity, { facts: [exitFact] });
  }
  if (activity.changes === undefined) {
    const changes = toolFileChangesFromResult(
      event.result,
      undefined,
      spec?.formats !== undefined ? { formats: spec.formats } : {},
    );
    if (changes.length > 0) activity = { ...activity, changes };
  }
  if (
    activity.changes === undefined &&
    event.input !== undefined &&
    (effectiveOperation === 'edit' || effectiveOperation === 'write')
  ) {
    const changes = toolFileChangesFromInput(event.input, {
      allowWrite: effectiveOperation === 'write',
      ...(spec?.formats !== undefined ? { formats: spec.formats } : {}),
    });
    if (changes.length > 0) activity = { ...activity, changes };
  }
  if (event.status === 'failed' && activity.error === undefined && event.result !== undefined) {
    const text =
      readableContentText(activity.content) ?? (typeof event.result === 'string' ? event.result : undefined);
    if (text && text.length <= 4000) activity = { ...activity, error: text };
  }
  return withActivity(event, activity);
}

/**
 * Normalize a native-history `tool_call` block through the exact same wrapper
 * mapper and finalization pipeline used by live streaming events.
 */
export function normalizeToolHistoryBlock(block: ToolCallBlockLike, spec?: ToolNormalizerSpec): void {
  const callEvent = normalizeToolEvent(
    {
      type: 'tool.call',
      id: block.id,
      name: block.name,
      ...(block.input !== undefined ? { input: block.input } : {}),
      ...(block.title !== undefined ? { title: block.title } : {}),
      ...(block.kind !== undefined ? { kind: block.kind } : {}),
      ...(block.locations !== undefined ? { locations: block.locations } : {}),
    },
    spec,
  );
  if (callEvent.type === 'tool.call') {
    const merged = mergeToolActivity(block.activity, callEvent.activity);
    if (merged !== undefined) block.activity = merged;
  }
  if (block.status === 'ok' || block.status === 'failed' || block.status === 'declined') {
    const resultEvent = normalizeToolEvent(
      {
        type: 'tool.result',
        id: block.id,
        name: block.name,
        status: block.status,
        ...(block.input !== undefined ? { input: block.input } : {}),
        ...(block.result !== undefined ? { result: block.result } : {}),
        ...(block.title !== undefined ? { title: block.title } : {}),
        ...(block.kind !== undefined ? { kind: block.kind } : {}),
        ...(block.locations !== undefined ? { locations: block.locations } : {}),
      },
      spec,
    );
    if (resultEvent.type === 'tool.result') {
      const merged = mergeToolActivity(block.activity, resultEvent.activity);
      if (merged !== undefined) block.activity = merged;
    }
  }
  block.activity = finalizeToolBlockActivity(block);
}

function nonEmptyStr(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

function toChecklistStatus(raw: unknown): ToolChecklistStatus {
  switch (String(raw ?? '').toLowerCase()) {
    case 'done':
    case 'completed':
      return 'done';
    case 'in_progress':
    case 'active':
    case 'running':
      return 'in_progress';
    case 'failed':
    case 'error':
      return 'failed';
    case 'skipped':
    case 'cancelled':
    case 'canceled':
      return 'skipped';
    default:
      return 'pending';
  }
}

/** Map a harness step/todo array onto a declarative `checklist` block + summary subject. */
export function checklistFromItems(raw: unknown, label: string): Partial<ToolActivityInput> {
  if (!Array.isArray(raw)) return {};
  const items: ToolChecklistItem[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const text = nonEmptyStr(entry['title'] ?? entry['content'] ?? entry['label'] ?? entry['step']);
    if (text === undefined) continue;
    const detail = nonEmptyStr(entry['detail'] ?? entry['description'] ?? entry['activeForm']);
    items.push({
      label: text,
      status: toChecklistStatus(entry['status']),
      ...(detail !== undefined && detail !== text ? { detail } : {}),
    });
  }
  if (items.length === 0) return {};
  const done = items.filter((item) => item.status === 'done').length;
  return {
    subject: { type: 'text', text: `${done}/${items.length} done` },
    content: [{ type: 'checklist', label, items }],
  };
}

/** Map a string code field in tool input onto a declarative `code` block. */
export function codeBlockFromInput(
  input: Record<string, unknown>,
  key: string,
  label: string,
  language?: string,
): Partial<ToolActivityInput> {
  const code = input[key];
  if (typeof code !== 'string' || code.trim() === '') return {};
  return {
    content: [
      {
        type: 'code',
        label,
        code,
        ...(language !== undefined && language !== '' ? { language } : {}),
      },
    ],
  };
}

function mergeReconciledFacts(
  existing: readonly ToolFact[] | undefined,
  fresh: readonly ToolFact[] | undefined,
): ToolFact[] | undefined {
  if (!existing?.length && !fresh?.length) return undefined;
  const facts = [...(existing ?? [])];
  for (const fact of fresh ?? []) {
    const index = facts.findIndex((item) => item.label === fact.label);
    if (index >= 0) facts[index] = fact;
    else facts.push(fact);
  }
  return facts.length > 0 ? facts : undefined;
}

function mergeReconciledContent(
  existing: readonly ToolContent[] | undefined,
  fresh: ToolActivityInput['content'],
): ToolContent[] | undefined {
  const persistedFresh = (fresh ?? []).filter(
    (item): item is ToolContent => !(item.type === 'media' && 'media' in item),
  );
  if (persistedFresh.length === 0 && !existing?.length) return undefined;
  // Keep runtime-ingested media refs and non-duplicate existing items alongside
  // fresh declarative blocks from the wrapper.
  const out: ToolContent[] = [...persistedFresh];
  for (const item of existing ?? []) {
    if (item.type === 'media' && out.some((c) => c.type === 'media' && c.mediaId === item.mediaId)) {
      continue;
    }
    if (item.type === 'checklist' && out.some((c) => c.type === 'checklist' && c.label === item.label)) {
      continue;
    }
    if (
      item.type === 'code' &&
      out.some((c) => c.type === 'code' && c.label === item.label && c.code === item.code)
    ) {
      continue;
    }
    if (item.type === 'text' && out.some((c) => c.type === 'text' && c.text === item.text)) {
      continue;
    }
    if (item.type === 'diff' && out.some((c) => c.type === 'diff' && c.change.path === item.change.path)) {
      continue;
    }
    out.push(item);
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Re-normalize a persisted `tool_call` block through a wrapper's current
 * `ToolNormalizerSpec` so historical sessions reflect wrapper fixes (e.g.,
 * misclassified `operation`, unwrapped MCP `input`/`label`/`facts`, or new
 * declarative `ToolContent` blocks) while preserving runtime-ingested media
 * refs, folded diffs, streamed output, and recorded errors.
 */
export function reconcileToolHistoryBlock(block: ToolCallBlockLike, spec: ToolNormalizerSpec): ToolActivity {
  const existing = block.activity;
  const effectiveName = block.name !== '' ? block.name : (existing?.nativeName ?? '');
  const classified = classifyTool(
    {
      name: effectiveName,
      ...(block.kind !== undefined ? { kind: block.kind } : {}),
      ...(block.title !== undefined ? { title: block.title } : {}),
      ...(block.input !== undefined ? { input: block.input } : {}),
    },
    spec,
  );
  let fresh = baseActivityFor(classified, block.locations);
  if (block.input !== undefined) {
    fresh = applyInputNormalization(fresh, block.input, classified, spec);
  }
  if (
    (block.status === 'ok' || block.status === 'failed' || block.status === 'declined') &&
    block.result !== undefined
  ) {
    const described = spec.describeResult?.(block.result, block.input, classified);
    if (described) fresh = mergeActivityInput(fresh, described);
    if (!hasExitFact(fresh.facts)) {
      const exitFact = exitCodeFactFromResult(block.result);
      if (exitFact !== undefined) fresh = mergeActivityInput(fresh, { facts: [exitFact] });
    }
  }

  // Wrapper's explicit non-'other' classification repairs stale persisted ops;
  // when the wrapper does not classify the block, keep what was already stored.
  const specOperation = fresh.operation ?? classified.operation;
  const operation = specOperation !== 'other' ? specOperation : (existing?.operation ?? 'other');
  const label =
    fresh.label !== undefined && fresh.label !== ''
      ? fresh.label
      : existing?.label !== undefined && existing.label !== ''
        ? existing.label
        : undefined;
  const subject =
    fresh.subject !== undefined && fresh.subject.type !== 'none'
      ? fresh.subject
      : existing?.subject !== undefined && existing.subject.type !== 'none'
        ? existing.subject
        : undefined;
  const describedChangedInput = fresh.input !== undefined && fresh.input !== block.input;
  const input = describedChangedInput
    ? isMeaningfulToolValue(fresh.input, { emptyArrayIsMeaningful: true })
      ? fresh.input
      : undefined
    : existing?.input !== undefined && isMeaningfulToolValue(existing.input, { emptyArrayIsMeaningful: true })
      ? existing.input
      : fresh.input !== undefined && isMeaningfulToolValue(fresh.input, { emptyArrayIsMeaningful: true })
        ? fresh.input
        : undefined;
  const facts = mergeReconciledFacts(existing?.facts, fresh.facts);
  const changes =
    existing?.changes && existing.changes.length > 0
      ? existing.changes
      : fresh.changes && fresh.changes.length > 0
        ? fresh.changes
        : undefined;
  const content = mergeReconciledContent(existing?.content, fresh.content);
  const error =
    existing?.error !== undefined && existing.error !== ''
      ? existing.error
      : fresh.error !== undefined && fresh.error !== ''
        ? fresh.error
        : undefined;
  const nativeName =
    existing?.nativeName !== undefined && existing.nativeName !== ''
      ? existing.nativeName
      : fresh.nativeName !== undefined && fresh.nativeName !== ''
        ? fresh.nativeName
        : undefined;

  const merged: ToolActivity = { operation };
  if (label !== undefined) merged.label = label;
  if (subject !== undefined) merged.subject = subject;
  if (input !== undefined) merged.input = input;
  if (facts !== undefined) merged.facts = facts;
  if (changes !== undefined) merged.changes = changes;
  if (content !== undefined) merged.content = content;
  if (error !== undefined) merged.error = error;
  if (nativeName !== undefined) merged.nativeName = nativeName;
  const finalizeTarget: ToolCallBlockLike =
    input === undefined && fresh.input !== undefined && !isMeaningfulToolValue(fresh.input)
      ? { ...block, input: undefined, activity: merged }
      : { ...block, activity: merged };
  return finalizeToolBlockActivity(finalizeTarget);
}

export function normalizeToolEvents(events: readonly AgentEvent[], spec?: ToolNormalizerSpec): AgentEvent[] {
  return events.map((event) => normalizeToolEvent(event, spec));
}
