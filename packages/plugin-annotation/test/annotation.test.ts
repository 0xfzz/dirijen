import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type AnnotationAttachment,
  type AnnotationMark,
  type AnnotationSnapshot,
  type AnnotationSurfaceAdapter,
  annotationFileStamp,
  annotationMarkBounds,
  annotationReferenceInfoOf,
  assertAnnotationAttachmentPath,
  buildAnnotationMention,
  commitAnnotationHistory,
  createAnnotationHistory,
  describeAnnotationMark,
  hitTestAnnotationMarks,
  mapDisplayPointToSource,
  normalizeAnnotationMark,
  pinNumberMap,
  rectangleFromPoints,
  redoAnnotationHistory,
  renderAnnotationContext,
  safeAnnotationFilePart,
  translateAnnotationMark,
  undoAnnotationHistory,
} from '../src/index.ts';

const attachment: AnnotationAttachment = {
  id: 'att_123',
  name: 'demo-annotation.png',
  mediaType: 'image/png',
  size: 1024,
  path: '.ansambel/attachments/att_123-demo-annotation.png',
  uri: 'file:///workspace/.ansambel/attachments/att_123-demo-annotation.png',
};

test('generic annotation geometry normalizes, translates, and hit-tests marks', () => {
  assert.deepEqual(
    mapDisplayPointToSource({
      x: 50,
      y: 68.75,
      displayWidth: 200,
      displayHeight: 200,
      imageWidth: 1280,
      imageHeight: 800,
    }),
    { x: 320, y: 200 },
  );
  const rect = normalizeAnnotationMark(
    {
      id: 'r1',
      type: 'rect',
      x: 300,
      y: 260,
      width: -120,
      height: -100,
      color: 'red',
      strokeWidth: 0.2,
      note: 'clipped',
    },
    { width: 200, height: 200 },
  );
  assert.deepEqual(rect, {
    id: 'r1',
    type: 'rect',
    x: 180,
    y: 160,
    width: 20,
    height: 40,
    color: 'red',
    strokeWidth: 1,
    note: 'clipped',
  });
  const moved = translateAnnotationMark(rect, 10, -20);
  assert.equal(moved.type, 'rect');
  if (moved.type === 'rect') {
    assert.equal(moved.x, 190);
    assert.equal(moved.y, 140);
  }
  const arrow: AnnotationMark = {
    id: 'a1',
    type: 'arrow',
    from: { x: 10, y: 10 },
    to: { x: 90, y: 10 },
    color: 'blue',
    strokeWidth: 3,
  };
  assert.equal(hitTestAnnotationMarks([arrow], { x: 50, y: 14 })?.id, 'a1');
  assert.equal(hitTestAnnotationMarks([arrow], { x: 50, y: 60 }), null);
  assert.deepEqual(rectangleFromPoints({ x: 10, y: 20 }, { x: -5, y: 4 }), {
    x: -5,
    y: 4,
    width: 15,
    height: 16,
  });
  assert.equal(describeAnnotationMark(arrow), 'Arrow from 10,10 to 90,10');
  assert.deepEqual(annotationMarkBounds(arrow), { x: 10, y: 10, width: 80, height: 0 });
  assert.deepEqual(annotationMarkBounds(rect), { x: 180, y: 160, width: 20, height: 40 });
  assert.deepEqual(
    annotationMarkBounds({
      id: 'f1',
      type: 'freehand',
      points: [
        { x: 30, y: 10 },
        { x: 5, y: 40 },
        { x: 20, y: 25 },
      ],
      color: 'green',
      strokeWidth: 2,
    }),
    { x: 5, y: 10, width: 25, height: 30 },
  );
  assert.deepEqual(
    annotationMarkBounds({
      id: 't1',
      type: 'text',
      x: 100,
      y: 60,
      text: 'hi',
      color: 'neutral',
      strokeWidth: 4,
    }),
    { x: 100, y: 40, width: 40, height: 20 },
  );
});

test('generic annotation history supports bounded undo and redo', () => {
  let history = createAnnotationHistory<readonly string[]>([]);
  history = commitAnnotationHistory(history, ['a'], 2);
  history = commitAnnotationHistory(history, ['a', 'b'], 2);
  history = commitAnnotationHistory(history, ['a', 'b', 'c'], 2);
  assert.deepEqual(history.past, [['a'], ['a', 'b']]);
  history = undoAnnotationHistory(history);
  assert.deepEqual(history.present, ['a', 'b']);
  history = undoAnnotationHistory(history);
  history = redoAnnotationHistory(history);
  assert.deepEqual(history.present, ['a', 'b']);
  history = commitAnnotationHistory(history, ['a', 'd'], 2);
  assert.deepEqual(history.future, []);
});

test('renderAnnotationContext uses the surface adapter and escapes notes and attachment attributes', () => {
  const snapshot: AnnotationSnapshot<{ readonly url: string; readonly capturedAt: number }, 'demo'> = {
    surface: 'demo',
    target: { url: 'http://localhost:3000/checkout', capturedAt: Date.parse('2026-01-15T10:30:00.000Z') },
    image: { width: 1280, height: 800 },
    marks: [
      {
        id: 'm1',
        type: 'arrow',
        from: { x: 820, y: 330 },
        to: { x: 980, y: 430 },
        color: 'red',
        strokeWidth: 4,
        note: 'Submit button is "clipped"',
      },
      { id: 'm2', type: 'text', x: 40, y: 60, text: 'fix <this> & that', color: 'green', strokeWidth: 3 },
    ],
    generalNote: 'Fix the mobile layout <before> release & test.',
  };
  const adapter: AnnotationSurfaceAdapter<{ readonly url: string; readonly capturedAt: number }> = {
    label: 'Demo',
    capturedAt: (target) => target.capturedAt,
    promptAttributes: (target) => ({ url: target.url }),
  };
  const rendered = renderAnnotationContext(snapshot, attachment, adapter);
  assert.match(rendered, /^<dirijen_annotation /);
  assert.ok(rendered.includes('surface="demo"'));
  assert.ok(rendered.includes('url="http://localhost:3000/checkout"'));
  assert.ok(rendered.includes('captured-at="2026-01-15T10:30:00.000Z"'));
  assert.ok(
    rendered.includes(
      '<annotated-image name="demo-annotation.png" path=".ansambel/attachments/att_123-demo-annotation.png" attachment-id="att_123" media-type="image/png"',
    ),
  );
  assert.ok(rendered.includes('note="Submit button is &quot;clipped&quot;"'));
  assert.ok(rendered.includes('text="fix &lt;this&gt; &amp; that"'));
  assert.ok(
    rendered.includes('  <note>\n  Fix the mobile layout &lt;before&gt; release &amp; test.\n  </note>'),
  );
});

test('annotation attachment paths and filename helpers stay contained', () => {
  assert.equal(
    assertAnnotationAttachmentPath(' .ansambel\\attachments\\att_123-shot.png ', 'Demo'),
    '.ansambel/attachments/att_123-shot.png',
  );
  assert.throws(() => assertAnnotationAttachmentPath('', 'Demo'), /stored under \.ansambel\/attachments/);
  assert.throws(
    () => assertAnnotationAttachmentPath('tmp/shot.png', 'Demo'),
    /stored under \.ansambel\/attachments/,
  );
  assert.throws(
    () => assertAnnotationAttachmentPath('.ansambel/attachments/../secret.png', 'Demo'),
    /cannot escape/,
  );
  assert.equal(safeAnnotationFilePart(' Pixel 8 / test ', 'device', 48), 'Pixel-8-test');
  assert.equal(annotationFileStamp(Date.parse('2026-01-15T10:30:00.000Z')), '2026-01-15T10-30-00-000Z');
});

test('pin marks number dynamically, renumber after deletion, and serialize index + numbered mention notes', () => {
  const pin1: AnnotationMark = {
    id: 'p1',
    type: 'pin',
    x: 100,
    y: 120,
    color: 'red',
    strokeWidth: 4,
    note: 'Make button smaller',
  };
  const arrowMark: AnnotationMark = {
    id: 'a1',
    type: 'arrow',
    from: { x: 10, y: 10 },
    to: { x: 50, y: 50 },
    color: 'blue',
    strokeWidth: 3,
  };
  const pin2: AnnotationMark = {
    id: 'p2',
    type: 'pin',
    x: 240,
    y: 300,
    color: 'amber',
    strokeWidth: 4,
    note: 'Fix contrast',
  };
  assert.deepEqual(
    [...pinNumberMap([pin1, arrowMark, pin2]).entries()],
    [
      ['p1', 1],
      ['p2', 2],
    ],
  );
  assert.deepEqual([...pinNumberMap([arrowMark, pin2]).entries()], [['p2', 1]]);
  assert.equal(hitTestAnnotationMarks([pin1], { x: 108, y: 125 })?.id, 'p1');
  assert.equal(hitTestAnnotationMarks([pin1], { x: 200, y: 200 }), null);

  const snapshot: AnnotationSnapshot<{ readonly url: string; readonly capturedAt: number }, 'demo'> = {
    surface: 'demo',
    target: { url: 'http://example.com', capturedAt: Date.parse('2026-01-15T10:30:00.000Z') },
    image: { width: 1280, height: 800 },
    marks: [pin1, arrowMark, pin2],
    generalNote: 'Overall summary',
  };
  const adapter: AnnotationSurfaceAdapter<{ readonly url: string; readonly capturedAt: number }> = {
    label: 'Demo',
    capturedAt: (target) => target.capturedAt,
    promptAttributes: (target) => ({ url: target.url }),
  };
  const rendered = renderAnnotationContext(snapshot, attachment, adapter);
  assert.ok(rendered.includes('type="pin"'));
  assert.ok(rendered.includes('index="1"'));
  assert.ok(rendered.includes('index="2"'));
  const mention = buildAnnotationMention(snapshot, attachment, {
    label: 'Demo annotation',
    serialized: rendered,
  });
  assert.ok(mention !== null);
  assert.deepEqual(annotationReferenceInfoOf(mention)?.notes, [
    '1. Make button smaller',
    '2. Fix contrast',
    'Overall summary',
  ]);
});
