import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  formatPromptReferencesContext,
  getPromptReferenceKind,
  orderPromptReferences,
  parsePromptReferenceWire,
  registerPromptReferenceKind,
} from '@dirijen/web-sdk';
import {
  annotationPromptReferenceKind,
  annotationReferenceInfoOf,
  buildAnnotationReference,
} from '../src/reference.ts';
import { annotationPromptReferencePresentation } from '../src/reference-ui.tsx';

test('annotation kind spec is plugin-registered and sanitizes wire payloads', () => {
  const dispose = registerPromptReferenceKind(annotationPromptReferenceKind, {
    pluginId: 'test-annotation',
    order: 10,
  });
  try {
    assert.equal(getPromptReferenceKind('annotation')?.label, 'Annotation');
    const block = '<dirijen_annotation surface="virtual-browser" image="shot.png">\n</dirijen_annotation>';
    const parsed = parsePromptReferenceWire({
      id: 'annotation:1',
      kind: 'annotation',
      name: 'Checkout',
      detail: 'Checkout · https://example.com/checkout',
      token: '@annotation:Checkout',
      path: '.ansambel/attachments/att_123-shot.png',
      serialized: block,
      data: {
        surface: 'virtual-browser',
        target: 'Checkout',
        url: 'https://example.com/checkout',
        image: { width: 1280, height: 800 },
        markCount: 2,
        notes: ['Fix button spacing', ' ', 'Fix button spacing'],
        attachmentId: 'att_123',
        previewUrl: 'https://untrusted.example/preview.png',
      },
    });
    assert.ok(parsed);
    assert.equal(parsed.kind, 'annotation');
    assert.equal(parsed.serialized, block);
    assert.deepEqual(annotationReferenceInfoOf(parsed), {
      surface: 'virtual-browser',
      target: 'Checkout',
      url: 'https://example.com/checkout',
      image: { width: 1280, height: 800 },
      markCount: 2,
      notes: ['Fix button spacing', 'Fix button spacing'],
      attachmentId: 'att_123',
      previewUrl: '/api/attachments/att_123',
    });
    assert.equal(
      parsePromptReferenceWire({
        id: 'annotation:bad-path',
        kind: 'annotation',
        name: 'Bad',
        path: 'tmp/shot.png',
        serialized: block,
        data: { surface: 'virtual-browser', markCount: 0 },
      }),
      null,
    );
    assert.equal(
      parsePromptReferenceWire({
        id: 'annotation:bad-block',
        kind: 'annotation',
        name: 'Bad',
        path: '.ansambel/attachments/att_123-shot.png',
        serialized: '<dirijen_other />',
        data: { surface: 'virtual-browser', markCount: 0 },
      }),
      null,
    );
  } finally {
    dispose();
  }
});

test('annotation reference builder uses generic data and generic kind labels', () => {
  const reference = buildAnnotationReference({
    label: 'Checkout',
    detail: 'Checkout · https://example.com/checkout',
    path: '.ansambel/attachments/att_1-shot.png',
    serialized:
      '<dirijen_annotation surface="virtual-browser" image="shot.png"><mark type="rect" color="red" x="1" y="2" width="3" height="4" /></dirijen_annotation>',
    annotation: {
      surface: 'virtual-browser',
      target: 'Checkout',
      url: 'https://example.com/checkout',
      image: { width: 1280, height: 800 },
      markCount: 2,
      notes: ['Fix button spacing', 'Keep copy short'],
      attachmentId: 'att_1',
      previewUrl: '/api/attachments/att_1',
    },
  });
  assert.ok(reference);
  assert.equal(reference.kind, 'annotation');
  assert.equal(reference.name, 'Checkout');
  assert.equal(reference.token, '@annotation:Checkout');
  assert.equal(reference.path, '.ansambel/attachments/att_1-shot.png');
  assert.equal(annotationReferenceInfoOf(reference)?.markCount, 2);
  assert.equal(annotationReferenceInfoOf(reference)?.previewUrl, '/api/attachments/att_1');
});

test('annotation presentation stays an inline, movable mention like built-in references', () => {
  assert.equal(annotationPromptReferencePresentation.kind, 'annotation');
  assert.equal(annotationPromptReferencePresentation.draggable, true);
  assert.equal(annotationPromptReferencePresentation.placeable, true);
});

test('annotation context blocks follow inline mention order in the composer prompt', () => {
  const dispose = registerPromptReferenceKind(annotationPromptReferenceKind, {
    pluginId: 'test-annotation-order',
  });
  try {
    const block = (surface: string, target: string) =>
      `<dirijen_annotation surface="${surface}" target="${target}" />`;
    const first = buildAnnotationReference({
      label: 'First',
      path: '.ansambel/attachments/att_1-first.png',
      serialized: block('virtual-browser', 'First'),
      annotation: { surface: 'virtual-browser', target: 'First', markCount: 1, attachmentId: 'att_1' },
    });
    const second = buildAnnotationReference({
      label: 'Second',
      path: '.ansambel/attachments/att_2-second.png',
      serialized: block('virtual-browser', 'Second'),
      annotation: { surface: 'virtual-browser', target: 'Second', markCount: 1, attachmentId: 'att_2' },
    });
    assert.ok(first);
    assert.ok(second);
    const ordered = orderPromptReferences(`${second.token} then ${first.token}`, [first, second]);
    assert.deepEqual(
      ordered.map((ref) => ref.name),
      ['Second', 'First'],
    );
    const context = formatPromptReferencesContext(ordered);
    assert.ok(context);
    assert.ok(context.indexOf('target="Second"') < context.indexOf('target="First"'));
  } finally {
    dispose();
  }
});
