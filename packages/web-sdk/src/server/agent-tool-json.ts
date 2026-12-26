/**
 * Bounded JSON helpers for agent-tool schema/argument validation and audit.
 */
import { isRecord } from '../shared/primitives.ts';
import {
  AGENT_TOOL_JSON_TYPE_SET,
  type AgentToolJsonType,
  MAX_VALIDATION_ERRORS,
} from './agent-tool-types.ts';

const jsonEncoder = new TextEncoder();

export const isAgentToolJsonType = (value: unknown): value is AgentToolJsonType =>
  typeof value === 'string' && AGENT_TOOL_JSON_TYPE_SET.has(value);

export const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (!isRecord(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
};

export const textByteLength = (value: string): number => jsonEncoder.encode(value).byteLength;

export const cloneJsonValue = (value: unknown): unknown => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return value;
  if (Array.isArray(value)) return value.map((item) => cloneJsonValue(item));
  if (isPlainRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneJsonValue(item)]));
  }
  return null;
};

const jsonArraysEqual = (a: readonly unknown[], b: readonly unknown[]): boolean =>
  a.length === b.length && a.every((item, index) => jsonEqual(item, b[index]));

const jsonRecordsEqual = (a: Record<string, unknown>, b: Record<string, unknown>): boolean => {
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every((key) => Object.hasOwn(b, key) && jsonEqual(a[key], b[key]));
};

export function jsonEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) && Array.isArray(b)) return jsonArraysEqual(a, b);
  if (isPlainRecord(a) && isPlainRecord(b)) return jsonRecordsEqual(a, b);
  return false;
}

export interface JsonWalkLimits {
  readonly maxDepth: number;
  readonly maxNodes: number;
}

export interface JsonWalkState extends JsonWalkLimits {
  nodes: number;
  readonly stack: Set<object>;
}

const visitJsonArray = (
  value: readonly unknown[],
  path: string,
  depth: number,
  state: JsonWalkState,
  errors: string[],
): void => {
  if (state.stack.has(value)) {
    errors.push(`${path}: cyclic value is not supported`);
    return;
  }
  state.stack.add(value);
  for (let i = 0; i < value.length && errors.length < MAX_VALIDATION_ERRORS; i += 1) {
    jsonValueIssues(value[i], `${path}[${i}]`, depth + 1, state, errors);
  }
  state.stack.delete(value);
};

const visitJsonRecord = (
  value: Record<string, unknown>,
  path: string,
  depth: number,
  state: JsonWalkState,
  errors: string[],
): void => {
  if (state.stack.has(value)) {
    errors.push(`${path}: cyclic value is not supported`);
    return;
  }
  state.stack.add(value);
  for (const [key, item] of Object.entries(value)) {
    if (errors.length >= MAX_VALIDATION_ERRORS) break;
    jsonValueIssues(item, `${path}.${key}`, depth + 1, state, errors);
  }
  state.stack.delete(value);
};

export const jsonValueIssues = (
  value: unknown,
  path: string,
  depth: number,
  state: JsonWalkState,
  errors: string[],
): void => {
  if (errors.length >= MAX_VALIDATION_ERRORS) return;
  state.nodes += 1;
  if (state.nodes > state.maxNodes) {
    errors.push(`${path}: value exceeds maximum node count (${state.maxNodes})`);
    return;
  }
  if (depth > state.maxDepth) {
    errors.push(`${path}: value exceeds maximum depth (${state.maxDepth})`);
    return;
  }
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) errors.push(`${path}: number must be finite`);
    return;
  }
  if (Array.isArray(value)) {
    visitJsonArray(value, path, depth, state, errors);
    return;
  }
  if (isPlainRecord(value)) {
    visitJsonRecord(value, path, depth, state, errors);
    return;
  }
  errors.push(`${path}: value must be JSON-serializable`);
};
