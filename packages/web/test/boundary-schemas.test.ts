import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  FormValuesSchema,
  NotebookSchema,
  PolicyRulesSchema,
  parseJsonWith,
} from '../src/client/lib/boundary-schemas.ts';
import { readDraggedSession } from '../src/client/sidebar/session-drag.ts';

function dragOf(raw: string): DataTransfer {
  return { getData: () => raw } as unknown as DataTransfer;
}

test('parseJsonWith returns null for broken JSON and for the wrong shape', () => {
  assert.equal(parseJsonWith('{', PolicyRulesSchema), null);
  assert.equal(parseJsonWith('{}', PolicyRulesSchema), null);
  assert.equal(parseJsonWith('[]', FormValuesSchema), null);
});

test('form values are returned with every key the user typed', () => {
  const values = parseJsonWith('{"constructor":1,"prototype":2}', FormValuesSchema);
  assert.deepEqual(Object.keys(values ?? {}), ['constructor', 'prototype']);
});

test('a dragged session needs both ids and drops non-string extras', () => {
  assert.deepEqual(readDraggedSession(dragOf('{"sessionId":"s","sourceWorkspaceId":"w","title":3}')), {
    sessionId: 's',
    sourceWorkspaceId: 'w',
  });
  assert.equal(readDraggedSession(dragOf('{"sessionId":"s"}')), null);
});

test('a notebook with malformed cells still previews, one without cells does not', () => {
  const notebook = parseJsonWith(
    '{"cells":[5,{"cell_type":1,"outputs":"x","source":["a"]}]}',
    NotebookSchema,
  );
  assert.equal(notebook?.cells.length, 2);
  assert.equal(notebook?.cells[1]?.cell_type, undefined);
  assert.equal(notebook?.cells[1]?.outputs, undefined);
  assert.deepEqual(notebook?.cells[1]?.source, ['a']);
  assert.equal(parseJsonWith('{"metadata":{}}', NotebookSchema), null);
  assert.equal(parseJsonWith('null', NotebookSchema), null);
});
