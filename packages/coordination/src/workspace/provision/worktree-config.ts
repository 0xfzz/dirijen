/**
 * `.dirijen/worktree.json`: how to make a fresh worktree usable. It is untrusted
 * input, so unknown keys and paths that could leave the repository are errors.
 */
import { isSafeRelativePath } from '@dirijen/platform';
import { STATE_DIR_NAME } from '@dirijen/platform/config';
import * as v from 'valibot';
import { CoordError } from '../../types.ts';

export const WORKTREE_CONFIG_PATH = `${STATE_DIR_NAME}/worktree.json`;
const DEFAULT_PORT_STEP = 10;
const MIN_PORT = 1024;
export const MAX_PORT = 65_535;

const Command = v.pipe(
  v.string(),
  v.maxLength(4096),
  v.check((command) => command.trim() !== '' && !command.includes('\0'), 'must be a shell command'),
);
const CopyPattern = v.pipe(
  v.string(),
  v.maxLength(512),
  v.check(isSafeRelativePath, 'must be a path or glob inside the repository (no leading slash, no "..")'),
);
const Port = v.strictObject({
  base: v.pipe(v.number(), v.integer(), v.minValue(MIN_PORT), v.maxValue(MAX_PORT)),
  step: v.optional(v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(1000)), DEFAULT_PORT_STEP),
});
const Schema = v.strictObject({
  setup: v.optional(
    v.pipe(
      v.union([Command, v.pipe(v.array(Command), v.maxLength(16))]),
      v.transform((setup) => (typeof setup === 'string' ? [setup] : setup)),
    ),
    [],
  ),
  copy: v.optional(v.pipe(v.array(CopyPattern), v.maxLength(64)), []),
  port: v.optional(Port),
});

export type WorktreeConfig = v.InferOutput<typeof Schema>;

function invalid(detail: string): CoordError {
  return new CoordError('INVALID_STATE', `invalid ${WORKTREE_CONFIG_PATH}: ${detail}`);
}

export function parseWorktreeConfig(text: string): WorktreeConfig {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw invalid(error instanceof Error ? error.message : 'not JSON');
  }
  if (Array.isArray(raw)) throw invalid('expected an object');
  const parsed = v.safeParse(Schema, raw);
  if (parsed.success) return parsed.output;
  const [issue] = parsed.issues;
  throw invalid(`${v.getDotPath(issue) ?? '(root)'}: ${issue.message}`);
}
