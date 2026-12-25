import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildAnnotationSnapshot } from '../src/editor-logic.ts';
import {
  annotationEditorReducer,
  createAnnotationEditorState,
  resolveEffectiveMarks,
  resolveSelectedMark,
} from '../src/editor-state.ts';
import type {
  AnnotationArrowMark,
  AnnotationMark,
  AnnotationRectMark,
  AnnotationTextMark,
} from '../src/types.ts';

const rect: AnnotationRectMark = {
  id: 'r1',
  type: 'rect',
  x: 10,
  y: 20,
  width: 30,
  height: 40,
  color: 'red',
  strokeWidth: 4,
};

const text: AnnotationTextMark = {
  id: 't1',
  type: 'text',
  x: 50,
  y: 60,
  text: 'Initial',
  color: 'green',
  strokeWidth: 2,
};

const arrow: AnnotationArrowMark = {
  id: 'a1',
  type: 'arrow',
  from: { x: 0, y: 0 },
  to: { x: 10, y: 10 },
  color: 'blue',
  strokeWidth: 3,
};

test('annotation editor reducer keeps history, selection, notes, preview, and styles in sync', () => {
  let state = createAnnotationEditorState([rect]);
  assert.equal(state.tool, 'arrow');
  assert.equal(state.color, 'red');
  assert.equal(state.strokeWidth, 4);
  assert.equal(state.selectedId, null);
  assert.equal(state.noteEditorId, null);
  assert.equal(state.generalNote, '');
  assert.equal(state.preview, null);

  state = annotationEditorReducer(state, {
    type: 'commit-marks',
    marks: [rect, text],
    selectedId: 't1',
    tool: 'select',
    noteEditorId: null,
  });
  assert.deepEqual(state.history.present, [rect, text]);
  assert.deepEqual(state.history.past, [[rect]]);
  assert.equal(state.selectedId, 't1');
  assert.equal(state.tool, 'select');

  state = annotationEditorReducer(state, { type: 'open-note', markId: 't1' });
  assert.equal(state.selectedId, 't1');
  assert.equal(state.noteEditorId, 't1');
  assert.equal(state.tool, 'select');

  state = annotationEditorReducer(state, { type: 'choose-tool', tool: 'rect' });
  assert.equal(state.tool, 'rect');
  assert.equal(state.noteEditorId, null);

  state = annotationEditorReducer(state, { type: 'open-note', markId: 't1' });
  state = annotationEditorReducer(state, { type: 'select-hit', markId: null });
  assert.equal(state.selectedId, null);
  assert.equal(state.noteEditorId, null);

  state = annotationEditorReducer(state, { type: 'open-note', markId: 't1' });
  state = annotationEditorReducer(state, { type: 'select-hit', markId: 't1' });
  assert.equal(state.selectedId, 't1');
  assert.equal(state.noteEditorId, 't1');

  state = annotationEditorReducer(state, { type: 'select-mark', markId: 't1' });
  assert.equal(state.selectedId, 't1');
  assert.equal(state.noteEditorId, 't1');
  assert.equal(state.tool, 'select');

  state = annotationEditorReducer(state, { type: 'select-mark', markId: 'r1' });
  assert.equal(state.selectedId, 'r1');
  assert.equal(state.noteEditorId, null);
  assert.equal(state.tool, 'select');

  assert.equal(annotationEditorReducer(state, { type: 'update-text-mark', markId: 'r1', text: 'x' }), state);
  state = annotationEditorReducer(state, { type: 'update-text-mark', markId: 't1', text: 'Updated' });
  assert.equal((state.history.present[1] as AnnotationTextMark).text, 'Updated');

  state = annotationEditorReducer(state, { type: 'update-mark-note', markId: 't1', note: ' note ' });
  assert.equal(state.history.present[1]?.note, ' note ');
  state = annotationEditorReducer(state, { type: 'update-mark-note', markId: 't1', note: '   ' });
  assert.equal(state.history.present[1]?.note, undefined);

  state = annotationEditorReducer(state, { type: 'update-selected-color', color: 'blue' });
  assert.equal(state.color, 'blue');
  assert.equal(state.history.present[0]?.color, 'blue');
  state = annotationEditorReducer(state, { type: 'update-selected-stroke', width: 6 });
  assert.equal(state.strokeWidth, 6);
  assert.equal(state.history.present[0]?.strokeWidth, 6);

  state = annotationEditorReducer(state, { type: 'set-general-note', note: 'Fix layout' });
  assert.equal(state.generalNote, 'Fix layout');

  const previewRect: AnnotationMark = { ...rect, color: 'green' };
  state = annotationEditorReducer(state, {
    type: 'set-preview',
    preview: { mark: previewRect, replaceId: 'r1' },
  });
  const effective = resolveEffectiveMarks(state.history.present, state.preview);
  assert.deepEqual(effective, [previewRect, state.history.present[1]]);
  assert.equal(resolveSelectedMark(effective, 'r1')?.color, 'green');
  const appended = resolveEffectiveMarks(state.history.present, { mark: arrow });
  assert.deepEqual(appended, [...state.history.present, arrow]);
  state = annotationEditorReducer(state, { type: 'set-preview', preview: null });

  const beforeUndo = state.history.present;
  state = annotationEditorReducer(state, { type: 'undo' });
  assert.equal(state.history.future.length, 1);
  state = annotationEditorReducer(state, { type: 'redo' });
  assert.deepEqual(state.history.present, beforeUndo);

  state = annotationEditorReducer(state, { type: 'open-note', markId: 'r1' });
  state = annotationEditorReducer(state, { type: 'delete-selected' });
  assert.equal(
    state.history.present.some((mark) => mark.id === 'r1'),
    false,
  );
  assert.equal(state.selectedId, null);
  assert.equal(state.noteEditorId, null);

  const beforeDelete = state;
  assert.equal(annotationEditorReducer(state, { type: 'delete-mark', markId: 'missing' }), beforeDelete);
  state = annotationEditorReducer(state, { type: 'delete-mark', markId: 't1' });
  assert.deepEqual(state.history.present, []);
  assert.equal(state.selectedId, null);

  state = annotationEditorReducer(state, { type: 'commit-marks', marks: [rect, arrow] });
  state = annotationEditorReducer(state, { type: 'undo' });
  assert.deepEqual(state.history.present, []);
  assert.equal(state.selectedId, null);

  state = annotationEditorReducer(state, { type: 'clear-marks' });
  assert.deepEqual(state.history.present, []);

  state = annotationEditorReducer(state, { type: 'reset', marks: [rect] });
  assert.deepEqual(state.history.present, [rect]);
  assert.equal(state.history.past.length, 0);
  assert.equal(state.selectedId, null);
  assert.equal(state.noteEditorId, null);
  assert.equal(state.tool, 'arrow');
  assert.equal(state.color, 'red');
  assert.equal(state.strokeWidth, 4);
  assert.equal(state.generalNote, '');
  assert.equal(state.preview, null);
});

test('annotation editor reducer reconciles missing selection and note targets', () => {
  let state = createAnnotationEditorState([rect, text]);
  state = annotationEditorReducer(state, { type: 'open-note', markId: 't1' });
  state = annotationEditorReducer(state, { type: 'delete-mark', markId: 't1' });
  assert.deepEqual(state.history.present, [rect]);
  assert.equal(state.selectedId, null);
  assert.equal(state.noteEditorId, null);

  state = annotationEditorReducer(state, { type: 'select-mark', markId: 'r1' });
  state = annotationEditorReducer(state, { type: 'open-note', markId: 'r1' });
  assert.ok(state.selectedId === 'r1');

  const previewState = annotationEditorReducer(
    annotationEditorReducer(state, { type: 'commit-marks', marks: [rect, arrow] }),
    { type: 'set-preview', preview: { mark: { ...arrow, color: 'amber' }, replaceId: 'a1' } },
  );
  assert.equal(
    resolveSelectedMark(resolveEffectiveMarks(previewState.history.present, previewState.preview), 'a1')?.id,
    'a1',
  );
  const reconciled = annotationEditorReducer(
    { ...previewState, selectedId: 'missing', noteEditorId: 'also-missing' },
    { type: 'drop-missing-targets' },
  );
  assert.equal(reconciled.selectedId, null);
  assert.equal(reconciled.noteEditorId, null);
  assert.equal(annotationEditorReducer(reconciled, { type: 'drop-missing-targets' }), reconciled);
});

test('buildAnnotationSnapshot trims the general note and omits blank notes', () => {
  const snapshot = buildAnnotationSnapshot({
    surface: 'demo',
    target: { title: 'Demo' },
    image: { width: 100, height: 80 },
    marks: [rect],
    generalNote: '  fix layout  ',
  });
  assert.deepEqual(snapshot, {
    surface: 'demo',
    target: { title: 'Demo' },
    image: { width: 100, height: 80 },
    marks: [rect],
    generalNote: 'fix layout',
  });
  const blank = buildAnnotationSnapshot({
    surface: 'demo',
    target: { title: 'Demo' },
    image: { width: 100, height: 80 },
    marks: [rect],
    generalNote: '   ',
  });
  assert.equal('generalNote' in blank, false);
});
