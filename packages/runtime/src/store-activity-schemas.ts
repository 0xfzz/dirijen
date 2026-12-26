/**
 * Valibot schemas for transient event-side `ToolActivityInput` payloads carried
 * by `tool.call` / `tool.result` agent events.
 */
import { TOOL_OPERATIONS, type ToolOperation } from '@dirijen/protocol';
import * as v from 'valibot';

const finiteNumber = v.pipe(v.number(), v.finite());
const stringArray = v.array(v.string());

const toolOperationSchema = v.picklist(TOOL_OPERATIONS satisfies readonly ToolOperation[]);
const toolFileChangeSchema = v.looseObject({
  path: v.string(),
  previousPath: v.exactOptional(v.string()),
  change: v.picklist(['create', 'edit', 'delete', 'move']),
  unified: v.exactOptional(v.string()),
  addedLines: v.exactOptional(finiteNumber),
  removedLines: v.exactOptional(finiteNumber),
});
const toolFactSchema = v.looseObject({
  label: v.string(),
  value: v.string(),
  mono: v.exactOptional(v.boolean()),
});
const toolSubjectSchema = v.variant('type', [
  v.looseObject({
    type: v.literal('file'),
    path: v.string(),
    line: v.exactOptional(finiteNumber),
    endLine: v.exactOptional(finiteNumber),
  }),
  v.looseObject({ type: v.literal('files'), paths: stringArray }),
  v.looseObject({
    type: v.literal('command'),
    command: v.string(),
    cwd: v.exactOptional(v.string()),
  }),
  v.looseObject({
    type: v.literal('search'),
    query: v.string(),
    path: v.exactOptional(v.string()),
    glob: v.exactOptional(v.string()),
  }),
  v.looseObject({ type: v.literal('url'), url: v.string() }),
  v.looseObject({ type: v.literal('question'), question: v.string() }),
  v.looseObject({
    type: v.literal('agent'),
    agentId: v.exactOptional(v.string()),
    title: v.exactOptional(v.string()),
  }),
  v.looseObject({ type: v.literal('text'), text: v.string() }),
  v.looseObject({ type: v.literal('none') }),
]);
const toolMediaRefFields = {
  mediaId: v.string(),
  mediaType: v.string(),
  name: v.exactOptional(v.string()),
  width: v.exactOptional(finiteNumber),
  height: v.exactOptional(finiteNumber),
  bytes: v.exactOptional(finiteNumber),
};
const toolChecklistItemSchema = v.looseObject({
  label: v.string(),
  status: v.picklist(['pending', 'in_progress', 'done', 'failed', 'skipped']),
  detail: v.exactOptional(v.string()),
});
const toolContentRefSchema = v.variant('type', [
  v.looseObject({ type: v.literal('text'), text: v.string(), label: v.exactOptional(v.string()) }),
  v.looseObject({ type: v.literal('markdown'), markdown: v.string(), label: v.exactOptional(v.string()) }),
  v.looseObject({
    type: v.literal('code'),
    code: v.string(),
    language: v.exactOptional(v.string()),
    filename: v.exactOptional(v.string()),
    label: v.exactOptional(v.string()),
  }),
  v.looseObject({
    type: v.literal('checklist'),
    items: v.array(toolChecklistItemSchema),
    label: v.exactOptional(v.string()),
  }),
  v.looseObject({
    type: v.literal('table'),
    columns: stringArray,
    rows: v.array(stringArray),
    label: v.exactOptional(v.string()),
  }),
  v.looseObject({ type: v.literal('diff'), change: toolFileChangeSchema }),
  v.looseObject({ type: v.literal('media'), ...toolMediaRefFields }),
]);
const toolMediaInputSchema = v.looseObject({
  mediaType: v.string(),
  name: v.exactOptional(v.string()),
  data: v.string(),
});
const toolContentInputSchema = v.union([
  v.looseObject({ type: v.literal('media'), media: toolMediaInputSchema }),
  toolContentRefSchema,
]);
const toolActivityInputSchema = v.looseObject({
  operation: v.exactOptional(toolOperationSchema),
  label: v.exactOptional(v.string()),
  subject: v.exactOptional(toolSubjectSchema),
  input: v.exactOptional(v.unknown()),
  facts: v.exactOptional(v.array(toolFactSchema)),
  changes: v.exactOptional(v.array(toolFileChangeSchema)),
  content: v.exactOptional(v.array(toolContentInputSchema)),
  error: v.exactOptional(v.string()),
  nativeName: v.exactOptional(v.string()),
});

export { toolActivityInputSchema };
