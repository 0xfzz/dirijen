import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  commitAndroidAnnotationHistory,
  createAndroidAnnotationHistory,
  hitTestAndroidAnnotationMarks,
  mapDisplayPointToSource,
  normalizeAndroidAnnotationMark,
  rectangleFromPoints,
  redoAndroidAnnotationHistory,
  translateAndroidAnnotationMark,
  undoAndroidAnnotationHistory,
} from '../src/annotation/geometry.ts';
import {
  type AndroidAnnotationAttachment,
  type AndroidAnnotationSnapshot,
  androidAnnotationFileName,
  buildAndroidAnnotationReference,
  describeAndroidAnnotationMark,
  renderAndroidAnnotationContext,
} from '../src/annotation/types.ts';
import { annotationReferenceInfoOf } from '@dirijen/plugin-annotation';

const attachment: AndroidAnnotationAttachment = {
  id: 'att_124',
  name: 'android-annotation-emulator-5554-Pixel-8.png',
  mediaType: 'image/png',
  size: 2048,
  path: '.ansambel/attachments/att_124-android-annotation-emulator-5554-Pixel-8.png',
  uri: 'file:///workspace/.ansambel/attachments/att_124-android-annotation-emulator-5554-Pixel-8.png',
  previewUrl: '/api/attachments/att_124',
};

test('android annotation geometry, hit testing, and history', () => {
  assert.deepEqual(
    mapDisplayPointToSource({
      x: 100,
      y: 100,
      displayWidth: 200,
      displayHeight: 200,
      imageWidth: 400,
      imageHeight: 800,
    }),
    { x: 200, y: 400 },
  );
  const rect = normalizeAndroidAnnotationMark(
    {
      id: 'r1',
      type: 'rect',
      x: 500,
      y: 900,
      width: -100,
      height: -100,
      color: 'red',
      strokeWidth: 4,
    },
    { width: 400, height: 800 },
  );
  assert.equal(rect.type, 'rect');
  if (rect.type === 'rect') {
    assert.equal(rect.x, 400);
    assert.equal(rect.y, 800);
    assert.equal(rect.width, 0);
    assert.equal(rect.height, 0);
  }
  const arrow = {
    id: 'a1',
    type: 'arrow' as const,
    from: { x: 10, y: 10 },
    to: { x: 90, y: 10 },
    color: 'blue' as const,
    strokeWidth: 3,
  };
  assert.equal(hitTestAndroidAnnotationMarks([arrow], { x: 50, y: 14 })?.id, 'a1');
  assert.deepEqual(rectangleFromPoints({ x: 10, y: 20 }, { x: 2, y: 4 }), {
    x: 2,
    y: 4,
    width: 8,
    height: 16,
  });
  const moved = translateAndroidAnnotationMark(arrow, 5, -5);
  assert.equal(moved.type, 'arrow');
  if (moved.type === 'arrow') assert.deepEqual(moved.from, { x: 15, y: 5 });

  let history = createAndroidAnnotationHistory<readonly string[]>([]);
  history = commitAndroidAnnotationHistory(history, ['a'], 2);
  history = commitAndroidAnnotationHistory(history, ['a', 'b'], 2);
  history = undoAndroidAnnotationHistory(history);
  assert.deepEqual(history.present, ['a']);
  history = redoAndroidAnnotationHistory(history);
  assert.deepEqual(history.present, ['a', 'b']);
});

test('android annotation serializer embeds device metadata and annotated image path', () => {
  const snapshot: AndroidAnnotationSnapshot = {
    surface: 'virtual-android',
    target: {
      surface: 'virtual-android',
      serial: 'emulator-5554',
      model: 'Pixel 8',
      androidVersion: '15',
      resolution: { width: 1080, height: 2400 },
      packageName: 'com.example.shop',
      capturedAt: Date.parse('2026-01-15T10:30:00.000Z'),
    },
    image: { width: 1080, height: 2400 },
    marks: [
      {
        id: 'm1',
        type: 'arrow',
        from: { x: 840, y: 1160 },
        to: { x: 840, y: 1320 },
        color: 'red',
        strokeWidth: 4,
        note: 'Tap target is too small',
      },
      {
        id: 'm2',
        type: 'ellipse',
        x: 100,
        y: 200,
        width: 220,
        height: 120,
        color: 'purple',
        strokeWidth: 5,
      },
    ],
    generalNote: 'Checkout button needs <padding> & contrast.',
  };
  const rendered = renderAndroidAnnotationContext(snapshot, attachment);
  assert.match(rendered, /^<dirijen_annotation /);
  assert.ok(rendered.includes('surface="virtual-android"'));
  assert.ok(rendered.includes('image="android-annotation-emulator-5554-Pixel-8.png"'));
  assert.ok(rendered.includes('serial="emulator-5554"'));
  assert.ok(rendered.includes('model="Pixel 8"'));
  assert.ok(rendered.includes('android="15"'));
  assert.ok(rendered.includes('resolution="1080x2400"'));
  assert.ok(rendered.includes('package-name="com.example.shop"'));
  assert.ok(
    rendered.includes(
      '<annotated-image name="android-annotation-emulator-5554-Pixel-8.png" path=".ansambel/attachments/att_124-android-annotation-emulator-5554-Pixel-8.png" attachment-id="att_124" media-type="image/png"',
    ),
  );
  assert.ok(
    rendered.includes(
      '<mark type="arrow" color="red" stroke-width="4" note="Tap target is too small" from="840,1160" to="840,1320"',
    ),
  );
  assert.ok(rendered.includes('<mark type="ellipse" color="purple" stroke-width="5" x="100" y="200" width="220" height="120"'));
  assert.ok(rendered.includes('  <note>\n  Checkout button needs &lt;padding&gt; &amp; contrast.\n  </note>'));
  assert.equal(
    describeAndroidAnnotationMark(snapshot.marks[0] as AndroidAnnotationSnapshot['marks'][number]),
    'Arrow from 840,1160 to 840,1320',
  );
  assert.match(
    androidAnnotationFileName(snapshot.target),
    /^android-annotation-emulator-5554-Pixel-8-.*\.png$/,
  );

  const reference = buildAndroidAnnotationReference(snapshot, attachment);
  assert.ok(reference);
  const info = annotationReferenceInfoOf(reference);
  assert.ok(info);
  assert.equal(reference.kind, 'annotation');
  assert.equal(reference.name, 'Pixel 8');
  assert.equal(reference.detail, 'emulator-5554 · Android 15');
  assert.equal(reference.path, attachment.path);
  assert.equal(reference.serialized, rendered);
  assert.equal(info.surface, 'virtual-android');
  assert.equal(info.target, 'Pixel 8');
  assert.deepEqual(info.image, { width: 1080, height: 2400 });
  assert.equal(info.markCount, 2);
  assert.deepEqual(info.notes, [
    'Tap target is too small',
    'Checkout button needs <padding> & contrast.',
  ]);
  assert.equal(info.previewUrl, '/api/attachments/att_124');
  assert.equal(info.attachmentId, 'att_124');
});

test('android annotation serializer rejects fabricated or missing paths', () => {
  const snapshot: AndroidAnnotationSnapshot = {
    surface: 'virtual-android',
    target: {
      surface: 'virtual-android',
      serial: 'emulator-5554',
      model: 'Pixel',
      androidVersion: '15',
      resolution: { width: 1080, height: 2400 },
      capturedAt: 1,
    },
    image: { width: 1080, height: 2400 },
    marks: [],
  };
  assert.throws(
    () => renderAndroidAnnotationContext(snapshot, { ...attachment, path: '' }),
    /stored under \.ansambel\/attachments/,
  );
  assert.throws(
    () => renderAndroidAnnotationContext(snapshot, { ...attachment, path: '.ansambel/attachments/../x.png' }),
    /cannot escape/,
  );
});
