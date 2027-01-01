import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveAnnotationEditorPorts } from '../src/dom-ports.ts';
import {
  ANNOTATION_IMAGE_LOAD_ERROR,
  bindEditorShortcuts,
  createAnnotationMarkId,
  exportAnnotationPng,
  loadAnnotationEditorImage,
  measureAnnotationCanvas,
  renderAnnotationCanvas,
  resolveEditorShortcut,
} from '../src/editor-logic.ts';
import type {
  CanvasLike,
  CanvasMeasurementPort,
  CanvasRendererPort,
  CanvasRenderRequest,
  EditorKeyboardEvent,
  IdGeneratorPort,
  ImageLoaderPort,
  KeyboardPort,
  PngEncodeRequest,
  PngEncoderPort,
  TimestampFormatterPort,
} from '../src/ports.ts';
import {
  type AnnotationAttachment,
  type AnnotationMark,
  type AnnotationSnapshot,
  type AnnotationSurfaceAdapter,
  annotationFileStamp,
  renderAnnotationContext,
} from '../src/types.ts';
import { fitContainSize } from '../src/use-canvas-measurement.ts';

const rectMark: AnnotationMark = {
  id: 'm1',
  type: 'rect',
  x: 10,
  y: 20,
  width: 30,
  height: 40,
  color: 'red',
  strokeWidth: 4,
};

function makeKeyEvent(partial: Partial<Omit<EditorKeyboardEvent, 'preventDefault'>> = {}): {
  event: EditorKeyboardEvent;
  prevented: () => number;
} {
  let count = 0;
  const event: EditorKeyboardEvent = {
    key: '',
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    target: null,
    ...partial,
    preventDefault() {
      count += 1;
    },
  };
  return { event, prevented: () => count };
}

test('annotation editor ports support fake image load, render, measure, export, and IDs', async () => {
  const loadedImage = { fake: 'image' };
  const loadCalls: { src: string; hasSignal: boolean }[] = [];
  const loader: ImageLoaderPort = {
    async load(src, options) {
      loadCalls.push({ src, hasSignal: options?.signal !== undefined });
      return loadedImage;
    },
  };
  const controller = new AbortController();
  assert.equal(await loadAnnotationEditorImage(loader, 'shot.png', controller.signal), loadedImage);
  assert.deepEqual(loadCalls, [{ src: 'shot.png', hasSignal: true }]);
  const failingLoader: ImageLoaderPort = {
    async load() {
      throw new Error('network down');
    },
  };
  await assert.rejects(
    () => loadAnnotationEditorImage(failingLoader, 'bad.png'),
    (error: unknown) => error instanceof Error && error.message === ANNOTATION_IMAGE_LOAD_ERROR,
  );

  const ids: IdGeneratorPort = {
    nextId(prefix) {
      return `${prefix}-fixed`;
    },
  };
  assert.equal(createAnnotationMarkId(ids, 'arrow'), 'arrow-fixed');

  const renderCalls: { canvas: CanvasLike; request: CanvasRenderRequest }[] = [];
  const renderer: CanvasRendererPort = {
    render(canvas, request) {
      renderCalls.push({ canvas, request });
    },
  };
  const canvas: CanvasLike = { width: 100, height: 80 };
  const size = { width: 640, height: 480 };
  renderAnnotationCanvas(renderer, canvas, loadedImage, [rectMark], size, 'm1');
  assert.equal(renderCalls.length, 1);
  assert.equal(renderCalls[0]?.canvas, canvas);
  assert.equal(renderCalls[0]?.request.image, loadedImage);
  assert.equal(renderCalls[0]?.request.selectedId, 'm1');
  assert.deepEqual(renderCalls[0]?.request.marks, [rectMark]);
  assert.deepEqual(renderCalls[0]?.request.size, size);

  let observed = false;
  let unsubscribed = false;
  const measurement: CanvasMeasurementPort = {
    measure(measured) {
      const box = measured.getBoundingClientRect();
      return { width: box.width, height: box.height };
    },
    observe(_measured, onChange) {
      observed = true;
      onChange();
      return () => {
        unsubscribed = true;
      };
    },
  };
  const measurable = {
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 320, height: 200 }),
  };
  assert.deepEqual(measureAnnotationCanvas(measurement, measurable), { width: 320, height: 200 });
  const unsubscribe = measurement.observe(measurable, () => {});
  assert.equal(observed, true);
  unsubscribe();
  assert.equal(unsubscribed, true);

  const encodeRequests: PngEncodeRequest[] = [];
  const blob = new Blob(['png-bytes'], { type: 'image/png' });
  const encoder: PngEncoderPort = {
    async encode(request) {
      encodeRequests.push(request);
      return blob;
    },
  };
  const exported = await exportAnnotationPng(encoder, loadedImage, [rectMark], size);
  assert.equal(exported, blob);
  assert.equal(encodeRequests[0]?.image, loadedImage);
  assert.deepEqual(encodeRequests[0]?.marks, [rectMark]);
  assert.deepEqual(encodeRequests[0]?.size, size);

  // Partial overrides stay lazy and never require DOM globals at construction time.
  const resolved = resolveAnnotationEditorPorts({ ids });
  const resolvedAgain = resolveAnnotationEditorPorts({ ids });
  assert.equal(createAnnotationMarkId(resolved.ids, 'text'), 'text-fixed');
  assert.equal(resolved.images, resolvedAgain.images);
  assert.equal(resolved.keyboard, resolvedAgain.keyboard);
});

test('annotation editor shortcut logic and keyboard port work with fake events', () => {
  let listener: ((event: EditorKeyboardEvent) => void) | undefined;
  let unsubscribed = false;
  const keyboard: KeyboardPort = {
    subscribeKeyDown(next) {
      listener = next;
      return () => {
        unsubscribed = true;
      };
    },
    isEditableTarget(target) {
      return target === 'editable';
    },
  };
  const baseState = {
    noteEditorOpen: false,
    busy: false,
    exporting: false,
    hasSelection: true,
  };

  const escapeNote = makeKeyEvent({ key: 'Escape' });
  assert.deepEqual(
    resolveEditorShortcut(escapeNote.event, { ...baseState, noteEditorOpen: true }, keyboard),
    {
      preventDefault: true,
      action: { kind: 'close-note' },
    },
  );
  const escapeCancel = makeKeyEvent({ key: 'Escape' });
  assert.deepEqual(resolveEditorShortcut(escapeCancel.event, baseState, keyboard), {
    preventDefault: true,
    action: { kind: 'cancel' },
  });
  const escapeBusy = makeKeyEvent({ key: 'Escape' });
  assert.deepEqual(resolveEditorShortcut(escapeBusy.event, { ...baseState, busy: true }, keyboard), {
    preventDefault: true,
    action: null,
  });

  const editableUndo = makeKeyEvent({ key: 'z', ctrlKey: true, target: 'editable' });
  assert.equal(resolveEditorShortcut(editableUndo.event, baseState, keyboard), null);
  const undo = makeKeyEvent({ key: 'z', ctrlKey: true });
  assert.deepEqual(resolveEditorShortcut(undo.event, baseState, keyboard), {
    preventDefault: true,
    action: { kind: 'undo' },
  });
  const redo = makeKeyEvent({ key: 'z', metaKey: true, shiftKey: true });
  assert.deepEqual(resolveEditorShortcut(redo.event, baseState, keyboard), {
    preventDefault: true,
    action: { kind: 'redo' },
  });
  const deleteKey = makeKeyEvent({ key: 'Delete' });
  assert.deepEqual(resolveEditorShortcut(deleteKey.event, baseState, keyboard), {
    preventDefault: true,
    action: { kind: 'delete' },
  });
  const toolKey = makeKeyEvent({ key: 'a' });
  assert.deepEqual(resolveEditorShortcut(toolKey.event, baseState, keyboard), {
    preventDefault: true,
    action: { kind: 'select-tool', tool: 'arrow' },
  });
  const busyToolKey = makeKeyEvent({ key: 'a' });
  assert.equal(resolveEditorShortcut(busyToolKey.event, { ...baseState, busy: true }, keyboard), null);

  const actions: string[] = [];
  const dispose = bindEditorShortcuts(keyboard, () => baseState, {
    closeNote: () => actions.push('close-note'),
    cancel: () => actions.push('cancel'),
    undo: () => actions.push('undo'),
    redo: () => actions.push('redo'),
    deleteSelected: () => actions.push('delete'),
    selectTool: (tool) => actions.push(`tool:${tool}`),
  });
  assert.ok(listener);
  const eventDelete = makeKeyEvent({ key: 'Delete' });
  listener(eventDelete.event);
  const eventUndo = makeKeyEvent({ key: 'z', ctrlKey: true });
  listener(eventUndo.event);
  const eventTool = makeKeyEvent({ key: 'r' });
  listener(eventTool.event);
  assert.deepEqual(actions, ['delete', 'undo', 'tool:rect']);
  assert.equal(eventDelete.prevented(), 1);
  assert.equal(eventUndo.prevented(), 1);
  assert.equal(eventTool.prevented(), 1);
  dispose();
  assert.equal(unsubscribed, true);
});

test('annotation serialization accepts a timestamp formatter port', () => {
  const formatter: TimestampFormatterPort = {
    toIsoString: (timestamp) => `iso:${timestamp}`,
    toFileStamp: (timestamp) => `stamp:${timestamp}`,
  };
  assert.equal(annotationFileStamp(1700000000000, formatter), 'stamp:1700000000000');
  const attachment: AnnotationAttachment = {
    id: 'att_123',
    name: 'demo.png',
    mediaType: 'image/png',
    size: 10,
    path: '.ansambel/attachments/att_123-demo.png',
    uri: 'file:///workspace/.ansambel/attachments/att_123-demo.png',
  };
  const snapshot: AnnotationSnapshot<{ readonly title: string }, 'demo'> = {
    surface: 'demo',
    target: { title: 'Demo' },
    image: { width: 100, height: 80 },
    marks: [rectMark],
  };
  const adapter: AnnotationSurfaceAdapter<{ readonly title: string }> = {
    label: 'Demo',
    capturedAt: () => 1700000000000,
    promptAttributes: () => ({}),
  };
  const rendered = renderAnnotationContext(snapshot, attachment, adapter, formatter);
  assert.ok(rendered.includes('captured-at="iso:1700000000000"'));
});

test('fitContainSize scales portrait and landscape images inside the stage without clipping', () => {
  // Tall portrait phone screenshot inside wide desktop stage
  assert.deepEqual(fitContainSize({ width: 1392, height: 692 }, { width: 720, height: 1600 }), {
    width: 311,
    height: 692,
  });
  // Landscape desktop screenshot inside wide desktop stage
  assert.deepEqual(fitContainSize({ width: 1392, height: 692 }, { width: 1280, height: 800 }), {
    width: 1107,
    height: 692,
  });
  // Landscape screenshot inside narrow phone stage
  assert.deepEqual(fitContainSize({ width: 366, height: 680 }, { width: 1280, height: 800 }), {
    width: 366,
    height: 228,
  });
  assert.equal(fitContainSize({ width: 0, height: 680 }, { width: 720, height: 1600 }), null);
});
