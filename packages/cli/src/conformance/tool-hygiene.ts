/**
 * Pure conformance validator for emitted tool events: canonical `activity`
 * shapes must be valid, and raw inline base64/data URLs may only appear inside
 * a transient media input (`activity.content[].media.data`), never elsewhere
 * in the event payload.
 */
import { type AgentEvent, TOOL_OPERATIONS, type ToolOperation } from '@dirijen/protocol';

const DATA_URL_RE = /^data:([^;,]+)?(?:;base64)?,/i;
const LONG_BASE64_RE = /^[A-Za-z0-9+/=\r\n]{512,}$/;
const OPERATIONS = new Set<string>(TOOL_OPERATIONS);
const CHANGE_KINDS = new Set(['create', 'edit', 'delete', 'move']);
const SUBJECT_TYPES = new Set([
  'file',
  'files',
  'command',
  'search',
  'url',
  'question',
  'agent',
  'text',
  'none',
]);

export interface ToolHygieneResult {
  readonly ok: boolean;
  readonly errors: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function scanValue(value: unknown, path: string, errors: string[], depth = 0): void {
  if (depth > 16) {
    errors.push(`${path}: exceeds nesting limit`);
    return;
  }
  if (typeof value === 'string') {
    if (
      DATA_URL_RE.test(value) ||
      (value.length >= 512 && LONG_BASE64_RE.test(value)) ||
      value.includes('data:image/')
    ) {
      errors.push(`${path}: contains inline base64/data URL`);
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      scanValue(item, `${path}[${index}]`, errors, depth + 1);
    });
    return;
  }
  if (!isRecord(value)) return;
  for (const [key, item] of Object.entries(value)) {
    scanValue(item, `${path}.${key}`, errors, depth + 1);
  }
}

function validateSubject(subject: unknown, errors: string[]): void {
  if (subject === undefined) return;
  if (!isRecord(subject) || typeof subject['type'] !== 'string' || !SUBJECT_TYPES.has(subject['type'])) {
    errors.push('activity.subject: invalid subject');
    return;
  }
  const type = subject['type'];
  if (
    (type === 'file' || type === 'files') &&
    typeof subject['path'] !== 'string' &&
    !Array.isArray(subject['paths'])
  ) {
    errors.push('activity.subject: file subject requires path/paths');
  }
}

function validateContentItem(item: unknown, index: number, errors: string[]): void {
  if (!isRecord(item)) {
    errors.push(`activity.content[${index}]: not an object`);
    return;
  }
  const type = item['type'];
  if (type === 'text') {
    if (typeof item['text'] !== 'string') errors.push(`activity.content[${index}]: text must be string`);
    if (typeof item['text'] === 'string' && item['text'].includes('data:image/')) {
      // Text content must be sanitized before persistence; reject inline images.
      scanValue(item['text'], `activity.content[${index}].text`, errors);
    }
    return;
  }
  if (type === 'markdown') {
    if (typeof item['markdown'] !== 'string') {
      errors.push(`activity.content[${index}]: markdown must be string`);
    }
    return;
  }
  if (type === 'code') {
    if (typeof item['code'] !== 'string') errors.push(`activity.content[${index}]: code must be string`);
    return;
  }
  if (type === 'checklist') {
    if (!Array.isArray(item['items'])) {
      errors.push(`activity.content[${index}]: checklist items must be array`);
      return;
    }
    const validStatuses = new Set(['pending', 'in_progress', 'done', 'failed', 'skipped']);
    item['items'].forEach((entry, itemIdx) => {
      if (
        !isRecord(entry) ||
        typeof entry['label'] !== 'string' ||
        typeof entry['status'] !== 'string' ||
        !validStatuses.has(entry['status'])
      ) {
        errors.push(`activity.content[${index}].items[${itemIdx}]: invalid checklist item`);
      }
    });
    return;
  }
  if (type === 'table') {
    if (!Array.isArray(item['columns']) || !Array.isArray(item['rows'])) {
      errors.push(`activity.content[${index}]: table requires columns and rows arrays`);
    }
    return;
  }
  if (type === 'diff') {
    const change = item['change'];
    if (
      !isRecord(change) ||
      typeof change['path'] !== 'string' ||
      !CHANGE_KINDS.has(String(change['change']))
    ) {
      errors.push(`activity.content[${index}]: invalid diff change`);
    }
    return;
  }
  if (type === 'media') {
    if (isRecord(item['media'])) {
      // Transient event-side media input is allowed.
      if (typeof item['media']['mediaType'] !== 'string' || typeof item['media']['data'] !== 'string') {
        errors.push(`activity.content[${index}].media: requires mediaType and data`);
      }
      return;
    }
    if (typeof item['mediaId'] !== 'string' || typeof item['mediaType'] !== 'string') {
      errors.push(`activity.content[${index}]: media ref requires mediaId/mediaType`);
    }
    if ('data' in item) errors.push(`activity.content[${index}]: persisted media ref must not contain data`);
    return;
  }
  errors.push(`activity.content[${index}]: unknown content type '${String(type)}'`);
}

function validateActivity(activity: Record<string, unknown>, errors: string[]): void {
  if (activity['operation'] !== undefined) {
    if (typeof activity['operation'] !== 'string' || !OPERATIONS.has(activity['operation'])) {
      errors.push(`activity.operation: unknown operation '${String(activity['operation'])}'`);
    }
  }
  validateSubject(activity['subject'], errors);
  if (activity['facts'] !== undefined) {
    if (!Array.isArray(activity['facts'])) errors.push('activity.facts: must be array');
    else {
      activity['facts'].forEach((fact, index) => {
        if (!isRecord(fact) || typeof fact['label'] !== 'string' || typeof fact['value'] !== 'string') {
          errors.push(`activity.facts[${index}]: requires string label/value`);
        }
      });
    }
  }
  if (activity['changes'] !== undefined) {
    if (!Array.isArray(activity['changes'])) errors.push('activity.changes: must be array');
    else {
      activity['changes'].forEach((change, index) => {
        if (
          !isRecord(change) ||
          typeof change['path'] !== 'string' ||
          !CHANGE_KINDS.has(String(change['change']))
        ) {
          errors.push(`activity.changes[${index}]: invalid file change`);
        }
      });
    }
  }
  if (activity['content'] !== undefined) {
    if (!Array.isArray(activity['content'])) errors.push('activity.content: must be array');
    else {
      activity['content'].forEach((item, index) => {
        validateContentItem(item, index, errors);
      });
    }
  }
}

/**
 * Validate one emitted event. Only tool.call/tool.result are inspected; other
 * events pass. Persisted tool activity may reference media by id, while an
 * adapter's transient `content[].media` input is allowed only as the media
 * payload itself.
 */
export function validateToolEventHygiene(event: AgentEvent): ToolHygieneResult {
  const errors: string[] = [];
  if (event.type !== 'tool.call' && event.type !== 'tool.result') return { ok: true, errors };
  const activity = event.activity;
  if (activity !== undefined) {
    if (!isRecord(activity)) errors.push('activity: must be an object');
    else {
      validateActivity(activity, errors);
      if (activity['operation'] === undefined || !OPERATIONS.has(String(activity['operation']))) {
        errors.push('activity.operation: canonical operation required');
      }
    }
  }
  const check = (label: string, value: unknown): void => {
    if (value === undefined) return;
    if (label === 'input') {
      scanValue(value, 'input', errors);
      return;
    }
    scanValue(value, 'result', errors);
  };
  check('input', event.input);
  if (event.type === 'tool.result') check('result', event.result);
  if (activity !== undefined) {
    // Scan all activity fields except media input payloads.
    for (const [key, value] of Object.entries(activity as Record<string, unknown>)) {
      if (key === 'content' && Array.isArray(value)) {
        value.forEach((item, index) => {
          if (isRecord(item) && item['type'] === 'media' && isRecord(item['media'])) return;
          scanValue(item, `activity.content[${index}]`, errors);
        });
      } else {
        scanValue(value, `activity.${key}`, errors);
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

/** Exported for tests/tools that only need a typed operation guard. */
export function isToolOperation(value: unknown): value is ToolOperation {
  return typeof value === 'string' && OPERATIONS.has(value);
}
