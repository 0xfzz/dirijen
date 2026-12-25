/**
 * Per-adapter tool normalization contract and the shared event wrapper.
 *
 * An adapter's mapper maps its own native tool names/kinds to canonical
 * `ToolActivityInput` fields; `normalizeToolEvent` attaches that activity to
 * `tool.call` / `tool.result` events while preserving the legacy raw fields for
 * old clients and search.
 */
import type {
  AgentEvent,
  ToolActivityInput,
  ToolKind,
  ToolLocation,
  ToolOperation,
} from '@dirijen/protocol/adapter';
import { isRecord } from '../data/get.ts';
import { buildToolActivity, operationForKind, subjectFromLocations } from './activity.ts';
import { toolFileChangesFromInput, toolFileChangesFromResult } from './changes.ts';
import { extractToolContent, readableContentText } from './content.ts';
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

export function classifyTool(input: ToolClassifyInput, spec?: ToolNormalizerSpec): ClassifiedTool {
  const classified = spec?.classify(input);
  // Known kinds map to built-in operations; unrecognized harness tools stay
  // `other` with `nativeName` carrying their raw identity for clients/plugins.
  const byKind = operationForKind(input.kind);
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

/**
 * Normalize one agent event. Unrecognized tools still receive canonical
 * `other` activity (`{ operation: 'other', subject, nativeName }`) so clients
 * can display the raw native name and payload; MCP tools classify as `mcp`.
 */
export function normalizeToolEvent(event: AgentEvent, spec?: ToolNormalizerSpec): AgentEvent {
  if (event.type !== 'tool.call' && event.type !== 'tool.result') return event;
  const explicitName = event.name ?? event.title;
  const classified = classifyTool(
    {
      name: explicitName ?? '',
      ...(event.kind !== undefined ? { kind: event.kind } : {}),
      ...(event.title !== undefined ? { title: event.title } : {}),
      ...(event.input !== undefined ? { input: event.input } : {}),
    },
    spec,
  );

  if (event.type === 'tool.call') {
    let activity = baseActivityFor(classified, event.locations);
    const described = spec?.describeInput?.(event.input, classified);
    if (described) activity = mergeActivityInput(activity, described);
    if (activity.subject === undefined) {
      const genericSubject = subjectFromInputGeneric(
        event.input,
        classified,
        resolveSubjectKeys(spec?.formats, spec?.subjectKeys),
      );
      if (genericSubject) activity = { ...activity, subject: genericSubject };
    }
    if (activity.changes === undefined && classified.operation !== 'other') {
      const changes = toolFileChangesFromInput(event.input, {
        allowWrite: classified.operation === 'write',
        ...(spec?.formats !== undefined ? { formats: spec.formats } : {}),
      });
      if (changes.length > 0) activity = { ...activity, changes };
    }
    return withActivity(event, activity);
  }

  let activity = baseActivityFor(classified, event.locations);
  const described = spec?.describeResult?.(event.result, event.input, classified);
  if (described) activity = mergeActivityInput(activity, described);
  if (activity.content === undefined && event.result !== undefined) {
    const content = extractToolContent(event.result);
    if (content.length > 0) activity = { ...activity, content };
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
    (classified.operation === 'edit' || classified.operation === 'write')
  ) {
    const changes = toolFileChangesFromInput(event.input, {
      allowWrite: classified.operation === 'write',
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

export function normalizeToolEvents(events: readonly AgentEvent[], spec?: ToolNormalizerSpec): AgentEvent[] {
  return events.map((event) => normalizeToolEvent(event, spec));
}
