import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  commitBrowserAnnotationHistory,
  createBrowserAnnotationHistory,
  hitTestBrowserAnnotationMarks,
  mapDisplayPointToSource,
  normalizeBrowserAnnotationMark,
  rectangleFromPoints,
  redoBrowserAnnotationHistory,
  translateBrowserAnnotationMark,
  undoBrowserAnnotationHistory,
} from '../src/annotation/geometry.ts';
import {
  type BrowserAnnotationAttachment,
  type BrowserAnnotationSnapshot,
  browserAnnotationFileName,
  buildBrowserAnnotationReference,
  describeBrowserAnnotationMark,
  renderBrowserAnnotationContext,
} from '../src/annotation/types.ts';
import { annotationReferenceInfoOf } from '@dirijen/plugin-annotation';

const attachment: BrowserAnnotationAttachment = {
  id: 'att_123',
  name: 'browser-annotation-localhost.png',
  mediaType: 'image/png',
  size: 1024,
  path: '.ansambel/attachments/att_123-browser-annotation-localhost.png',
  uri: 'file:///workspace/.ansambel/attachments/att_123-browser-annotation-localhost.png',
  previewUrl: '/api/attachments/att_123',
};

test('browser annotation geometry maps contained coordinates and clamps marks', () => {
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
  assert.deepEqual(
    mapDisplayPointToSource({
      x: 500,
      y: -20,
      displayWidth: 200,
      displayHeight: 100,
      imageWidth: 400,
      imageHeight: 400,
    }),
    { x: 400, y: 0 },
  );
  const rect = normalizeBrowserAnnotationMark(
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
  const moved = translateBrowserAnnotationMark(rect, 10, -20);
  assert.equal(moved.type, 'rect');
  if (moved.type === 'rect') {
    assert.equal(moved.x, 190);
    assert.equal(moved.y, 140);
  }
  const arrow = {
    id: 'a1',
    type: 'arrow' as const,
    from: { x: 10, y: 10 },
    to: { x: 90, y: 10 },
    color: 'blue' as const,
    strokeWidth: 3,
  };
  assert.equal(hitTestBrowserAnnotationMarks([arrow], { x: 50, y: 14 })?.id, 'a1');
  assert.equal(hitTestBrowserAnnotationMarks([arrow], { x: 50, y: 60 }), null);
  assert.deepEqual(rectangleFromPoints({ x: 10, y: 20 }, { x: -5, y: 4 }), {
    x: -5,
    y: 4,
    width: 15,
    height: 16,
  });
});

test('browser annotation history supports bounded undo and redo', () => {
  let history = createBrowserAnnotationHistory<readonly string[]>([]);
  history = commitBrowserAnnotationHistory(history, ['a'], 2);
  history = commitBrowserAnnotationHistory(history, ['a', 'b'], 2);
  history = commitBrowserAnnotationHistory(history, ['a', 'b', 'c'], 2);
  assert.deepEqual(history.past, [['a'], ['a', 'b']]);
  history = undoBrowserAnnotationHistory(history);
  assert.deepEqual(history.present, ['a', 'b']);
  history = undoBrowserAnnotationHistory(history);
  history = undoBrowserAnnotationHistory(history);
  assert.deepEqual(history.present, ['a']);
  history = redoBrowserAnnotationHistory(history);
  assert.deepEqual(history.present, ['a', 'b']);
  history = commitBrowserAnnotationHistory(history, ['a', 'd'], 2);
  assert.deepEqual(history.future, []);
});

test('browser annotation serializer embeds source metadata, marks, notes, and annotated image path', () => {
  const snapshot: BrowserAnnotationSnapshot = {
    surface: 'virtual-browser',
    target: {
      surface: 'virtual-browser',
      url: 'http://localhost:5173/checkout?step=2',
      title: 'Checkout <draft> & pay',
      viewport: { width: 1280, height: 800 },
      capturedAt: Date.parse('2026-01-15T10:30:00.000Z'),
    },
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
      {
        id: 'm2',
        type: 'rect',
        x: 100,
        y: 200,
        width: 300,
        height: 80,
        color: 'amber',
        strokeWidth: 3,
      },
      {
        id: 'm3',
        type: 'freehand',
        points: [
          { x: 1, y: 2 },
          { x: 3, y: 4 },
        ],
        color: 'blue',
        strokeWidth: 2,
      },
      { id: 'm4', type: 'text', x: 40, y: 60, text: 'fix <this> & that', color: 'green', strokeWidth: 3 },
    ],
    generalNote: 'Fix the mobile layout <before> release & test.',
  };
  const rendered = renderBrowserAnnotationContext(snapshot, attachment);
  assert.match(rendered, /^<dirijen_annotation /);
  assert.ok(rendered.includes('surface="virtual-browser"'));
  assert.ok(rendered.includes('image="browser-annotation-localhost.png"'));
  assert.ok(rendered.includes('url="http://localhost:5173/checkout?step=2"'));
  assert.ok(rendered.includes('title="Checkout &lt;draft&gt; &amp; pay"'));
  assert.ok(rendered.includes('viewport="1280x800"'));
  assert.ok(rendered.includes('captured-at="2026-01-15T10:30:00.000Z"'));
  assert.ok(
    rendered.includes(
      '<annotated-image name="browser-annotation-localhost.png" path=".ansambel/attachments/att_123-browser-annotation-localhost.png" attachment-id="att_123" media-type="image/png"',
    ),
  );
  assert.ok(
    rendered.includes(
      '<mark type="arrow" color="red" stroke-width="4" note="Submit button is &quot;clipped&quot;" from="820,330" to="980,430"',
    ),
  );
  assert.ok(rendered.includes('points="1,2 3,4"'));
  assert.ok(rendered.includes('text="fix &lt;this&gt; &amp; that"'));
  assert.ok(rendered.includes('  <note>\n  Fix the mobile layout &lt;before&gt; release &amp; test.\n  </note>'));
  assert.equal(
    describeBrowserAnnotationMark(snapshot.marks[0] as BrowserAnnotationSnapshot['marks'][number]),
    'Arrow from 820,330 to 980,430',
  );
  assert.match(browserAnnotationFileName(snapshot.target), /^browser-annotation-localhost-.*\.png$/);

  const reference = buildBrowserAnnotationReference(snapshot, attachment);
  assert.ok(reference);
  const info = annotationReferenceInfoOf(reference);
  assert.ok(info);
  assert.equal(reference.kind, 'annotation');
  assert.equal(reference.name, 'Checkout <draft> & pay');
  assert.equal(reference.detail, 'Checkout <draft> & pay · http://localhost:5173/checkout?step=2');
  assert.equal(reference.path, attachment.path);
  assert.equal(reference.serialized, rendered);
  assert.match(reference.token, /^@annotation:/);
  assert.equal(info.surface, 'virtual-browser');
  assert.equal(info.target, 'Checkout <draft> & pay');
  assert.equal(info.url, 'http://localhost:5173/checkout?step=2');
  assert.deepEqual(info.image, { width: 1280, height: 800 });
  assert.equal(info.markCount, 4);
  assert.deepEqual(info.notes, [
    'Submit button is "clipped"',
    'Fix the mobile layout <before> release & test.',
  ]);
  assert.equal(info.previewUrl, '/api/attachments/att_123');
  assert.equal(info.attachmentId, 'att_123');
});

test('browser annotation serializer rejects fabricated or missing attachment paths', () => {
  const snapshot: BrowserAnnotationSnapshot = {
    surface: 'virtual-browser',
    target: {
      surface: 'virtual-browser',
      url: 'http://localhost:3000/',
      title: 'Test',
      viewport: { width: 1280, height: 800 },
      capturedAt: 1,
    },
    image: { width: 1280, height: 800 },
    marks: [],
  };
  assert.throws(
    () => renderBrowserAnnotationContext(snapshot, { ...attachment, path: '' }),
    /stored under \.ansambel\/attachments/,
  );
  assert.throws(
    () => renderBrowserAnnotationContext(snapshot, { ...attachment, path: 'tmp/browser.png' }),
    /stored under \.ansambel\/attachments/,
  );
  assert.throws(
    () => renderBrowserAnnotationContext(snapshot, { ...attachment, path: '.ansambel/attachments/../secret.png' }),
    /cannot escape/,
  );
});
