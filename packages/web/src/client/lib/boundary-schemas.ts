/**
 * `valibot` schemas for untrusted JSON the browser parses itself: typed form
 * input, drag payloads, and previewed files. Wire responses are validated by
 * `@dirijen/web-sdk`.
 */
import { isRecord } from '@dirijen/web-sdk';
import * as v from 'valibot';

/** Parse `raw` as JSON and validate it; `null` when either step fails. */
export function parseJsonWith<TSchema extends v.GenericSchema>(
  raw: string,
  schema: TSchema,
): v.InferOutput<TSchema> | null {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const result = v.safeParse(schema, json);
  return result.success ? result.output : null;
}

/** Policy rule shapes are validated by the server; the client only needs a list. */
export const PolicyRulesSchema = v.array(v.unknown());

/** Free-form answer values. Returned as parsed, with no key filtered out. */
export const FormValuesSchema = v.custom<Record<string, unknown>>(isRecord);

const OptionalString = v.fallback(v.optional(v.string()), undefined);

export const DraggedSessionSchema = v.object({
  sessionId: v.string(),
  sourceWorkspaceId: v.string(),
  adapterId: OptionalString,
  title: OptionalString,
  cwd: OptionalString,
  archived: v.optional(v.boolean()),
});

// Notebooks are hand-editable, so a malformed field degrades to empty instead of
// rejecting the whole file.
const NotebookOutputSchema = v.object({
  text: v.optional(v.unknown()),
  data: v.fallback(v.optional(v.record(v.string(), v.unknown())), undefined),
});

const NotebookCellSchema = v.object({
  cell_type: OptionalString,
  source: v.optional(v.unknown()),
  outputs: v.fallback(v.optional(v.array(v.fallback(NotebookOutputSchema, {}))), undefined),
});

export const NotebookSchema = v.object({
  cells: v.array(v.fallback(NotebookCellSchema, {})),
});

export type NotebookOutput = v.InferOutput<typeof NotebookOutputSchema>;
