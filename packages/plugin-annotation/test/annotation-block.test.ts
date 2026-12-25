import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  formatIdentifierLabel,
  parseDirijenPromptBlock,
  parsePromptReferenceWire,
  registerPromptReferenceKind,
} from '@dirijen/web-sdk';
import {
  ANNOTATION_BLOCK_SCHEMA,
  annotationPromptReferenceKind,
  annotationReferenceInfoOf,
  annotationSurfaceLabel,
  buildAnnotationBlock,
  parseAnnotationBlock,
  recoverAnnotationReferenceFromBlock,
  registerAnnotationPromptReferenceKind,
  registerAnnotationReferenceUi,
  serializeAnnotationBlock,
} from '../src/index.ts';

const CAPTURED_AT = '2026-01-15T10:30:00.000Z';
const ATTACHMENT_PATH = '.ansambel/attachments/att_123-shot.png';

test('annotation block schema round-trips builder, parser, recovery, and wire references', () => {
  const serialized = serializeAnnotationBlock({
    surface: 'virtual-browser',
    imageName: 'shot.png',
    capturedAt: CAPTURED_AT,
    attributes: {
      url: 'http://localhost:5173/checkout',
      title: 'Checkout <draft>',
      viewport: '1280x800',
    },
    attachment: {
      name: 'shot.png',
      path: ATTACHMENT_PATH,
      attachmentId: 'att_123',
      mediaType: 'image/png',
    },
    marks: [
      {
        type: 'rect',
        color: 'red',
        'stroke-width': 4,
        x: 10,
        y: 20,
        width: 30,
        height: 40,
        note: 'Fix spacing',
      },
      { type: 'arrow', color: 'blue', 'stroke-width': 2, from: '1,2', to: '3,4' },
    ],
    note: 'Overall <note> & context',
  });

  const rawBlock = parseDirijenPromptBlock(serialized);
  assert.ok(rawBlock, 'serialized block parses through the shared prompt block parser');
  assert.equal(rawBlock.slug, ANNOTATION_BLOCK_SCHEMA.slug);
  const parsed = parseAnnotationBlock(rawBlock);
  assert.ok(parsed);
  assert.equal(parsed.surface, 'virtual-browser');
  assert.equal(parsed.attributes[ANNOTATION_BLOCK_SCHEMA.attrs.title], 'Checkout <draft>');
  assert.deepEqual(parsed.image, {
    name: 'shot.png',
    path: ATTACHMENT_PATH,
    attachmentId: 'att_123',
    mediaType: 'image/png',
  });
  assert.equal(parsed.marks.length, 2);
  assert.equal(parsed.marks[0]?.attributes['note'], 'Fix spacing');
  assert.deepEqual(parsed.notes, ['Overall <note> & context']);

  const recovered = recoverAnnotationReferenceFromBlock(rawBlock);
  assert.ok(recovered);
  assert.equal(recovered.name, 'Checkout <draft>');
  assert.equal(recovered.detail, 'Checkout <draft> · http://localhost:5173/checkout');
  assert.equal(recovered.path, ATTACHMENT_PATH);
  assert.deepEqual(annotationReferenceInfoOf({ data: recovered.data }), {
    surface: 'virtual-browser',
    target: 'Checkout <draft>',
    url: 'http://localhost:5173/checkout',
    image: { width: 1280, height: 800 },
    markCount: 2,
    notes: ['Fix spacing', 'Overall <note> & context'],
    attachmentId: 'att_123',
    previewUrl: '/api/attachments/att_123',
  });

  const dispose = registerPromptReferenceKind(annotationPromptReferenceKind, {
    pluginId: 'test-schema-roundtrip',
  });
  try {
    const wire = parsePromptReferenceWire({
      id: 'annotation:roundtrip',
      kind: 'annotation',
      name: recovered.name,
      detail: recovered.detail,
      path: recovered.path,
      serialized,
      data: recovered.data,
    });
    assert.ok(wire);
    assert.equal(annotationReferenceInfoOf(wire)?.markCount, 2);
  } finally {
    dispose();
  }
});

test('annotation block parser rejects wrong slug, blank surface, or missing image child', () => {
  assert.equal(
    parseAnnotationBlock({
      kind: 'block',
      slug: 'other',
      tag: 'dirijen_other',
      attributes: { surface: 'virtual-browser' },
      children: [],
    }),
    null,
  );
  assert.equal(
    parseAnnotationBlock({
      kind: 'block',
      slug: ANNOTATION_BLOCK_SCHEMA.slug,
      tag: ANNOTATION_BLOCK_SCHEMA.tag,
      attributes: { surface: '   ' },
      children: [],
    }),
    null,
  );
  assert.equal(
    parseAnnotationBlock({
      kind: 'block',
      slug: ANNOTATION_BLOCK_SCHEMA.slug,
      tag: ANNOTATION_BLOCK_SCHEMA.tag,
      attributes: { surface: 'virtual-browser' },
      children: [],
    }),
    null,
  );
  const emptyImage = buildAnnotationBlock({
    surface: 'virtual-browser',
    imageName: 'shot.png',
    capturedAt: CAPTURED_AT,
    attachment: { name: 'shot.png', path: ATTACHMENT_PATH, attachmentId: 'att_1', mediaType: 'image/png' },
  });
  assert.ok(parseAnnotationBlock(emptyImage.toJSON()));
});

test('annotation label formatter is shared across reference recovery and UI surfaces', () => {
  assert.equal(formatIdentifierLabel('virtual_browser'), 'Virtual Browser');
  assert.equal(annotationSurfaceLabel('virtual_browser'), 'Virtual Browser annotation');
  assert.equal(annotationSurfaceLabel('virtual-browser'), 'Virtual Browser annotation');
  assert.equal(annotationSurfaceLabel('browser annotation'), 'Browser annotation');
  assert.equal(annotationSurfaceLabel('   '), 'Annotation');
});

test('annotation prompt kind registration is ref-counted and migrates ownership across lifecycles', () => {
  let active = 0;
  let registerCalls = 0;
  const makeRegistry = () => ({
    register(spec: { readonly kind: string }) {
      assert.equal(spec.kind, 'annotation');
      registerCalls += 1;
      active += 1;
      return () => {
        active -= 1;
      };
    },
  });
  const first = registerAnnotationPromptReferenceKind(makeRegistry());
  const second = registerAnnotationPromptReferenceKind(makeRegistry());
  try {
    assert.equal(registerCalls, 1, 'only the first active plugin registers the shared kind');
    assert.equal(active, 1);
    first();
    first();
    assert.equal(active, 1, 'releasing the owner migrates to the remaining plugin');
    assert.equal(registerCalls, 2);
    second();
    assert.equal(active, 0, 'releasing the last plugin removes the shared kind');
    second();
    assert.equal(active, 0);
  } finally {
    first();
    second();
  }
});

test('annotation reference UI registration is ref-counted across active sdks', () => {
  let active = 0;
  let calls = 0;
  const makeSdk = () => ({
    extensions: {
      contribute: (point: string, input: { readonly id: string }) => {
        assert.equal(point, 'composer.promptReference');
        assert.equal(input.id, 'kind:annotation');
        calls += 1;
        active += 1;
        return () => {
          active -= 1;
        };
      },
    },
  });
  const first = registerAnnotationReferenceUi(makeSdk() as never);
  const second = registerAnnotationReferenceUi(makeSdk() as never);
  try {
    assert.equal(calls, 1);
    assert.equal(active, 1);
    first();
    assert.equal(calls, 2, 'owner release re-registers through the remaining sdk');
    assert.equal(active, 1);
    second();
    assert.equal(active, 0);
  } finally {
    first();
    second();
  }
});
