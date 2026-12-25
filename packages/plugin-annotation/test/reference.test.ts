import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ATTACHMENT_WORKSPACE_DIR,
  attachmentPreviewUrl,
  formatPromptReferencesContext,
  getPromptReferenceKind,
  isAttachmentId,
  isWorkspaceAttachmentPath,
  normalizeAttachmentId,
  orderPromptReferences,
  parsePromptReferenceWire,
  recoverPromptReferencesFromText,
  registerPromptReferenceKind,
} from '@dirijen/web-sdk';
import {
  annotationPromptReferenceKind,
  annotationReferenceInfoOf,
  buildAnnotationReference,
} from '../src/reference.ts';
import { annotationPromptReferencePresentation } from '../src/reference-ui.tsx';

test('generic attachment helpers own ids, preview URLs, and workspace containment', () => {
  assert.equal(isAttachmentId('att_6afa8c2e-4f63'), true);
  assert.equal(isAttachmentId('bad id'), false);
  assert.equal(normalizeAttachmentId(' att_ab-12 '), 'att_ab-12');
  assert.equal(normalizeAttachmentId('tmp/shot.png'), undefined);
  assert.equal(attachmentPreviewUrl('att_ab-12'), '/api/attachments/att_ab-12');
  assert.equal(ATTACHMENT_WORKSPACE_DIR, '.ansambel/attachments');
  assert.equal(isWorkspaceAttachmentPath(`${ATTACHMENT_WORKSPACE_DIR}/att_1-shot.png`), true);
  assert.equal(isWorkspaceAttachmentPath(`${ATTACHMENT_WORKSPACE_DIR}/../shot.png`), false);
});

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

test('legacy inline annotation blocks recover into structured annotation chips', () => {
  const dispose = registerPromptReferenceKind(annotationPromptReferenceKind, {
    pluginId: 'test-annotation-recovery',
  });
  try {
    const block = [
      '<dirijen_annotation surface="virtual-browser" image="browser-annotation-www.google.com-2026-12-19T16-35-32-442Z.png" url="https://www.google.com/" title="Google" viewport="1280x800" captured-at="2026-12-19T16:35:32.442Z">',
      '  <annotated-image name="browser-annotation-www.google.com-2026-12-19T16-35-32-442Z.png" path=".ansambel/attachments/att_6afa8c2e-4f63-4d22-ab41-ad414ab605da-browser-annotation-www.google.com-2026-12-19T16-35-32-442Z.png" attachment-id="att_6afa8c2e-4f63-4d22-ab41-ad414ab605da" media-type="image/png" />',
      '  <mark type="rect" color="red" stroke-width="4" note="ANJAY MABAR" x="481.22" y="191.97" width="302.9" height="105.85" />',
      '  <mark type="arrow" color="red" stroke-width="4" from="1109.82,289.68" to="873.69,341.79" />',
      '</dirijen_annotation>',
    ].join('\n');
    const recovered = recoverPromptReferencesFromText(`WHAT IS THIS\n\n${block}`);
    assert.equal(recovered.text, 'WHAT IS THIS');
    assert.equal(recovered.references.length, 1);
    const reference = recovered.references[0];
    assert.ok(reference);
    assert.equal(reference.kind, 'annotation');
    assert.equal(reference.name, 'Google');
    assert.equal(reference.detail, 'Google · https://www.google.com/');
    assert.equal(reference.token, '');
    const info = annotationReferenceInfoOf(reference);
    assert.ok(info);
    assert.equal(info.surface, 'virtual-browser');
    assert.equal(info.target, 'Google');
    assert.equal(info.url, 'https://www.google.com/');
    assert.deepEqual(info.image, { width: 1280, height: 800 });
    assert.equal(info.markCount, 2);
    assert.deepEqual(info.notes, ['ANJAY MABAR']);
    assert.equal(info.attachmentId, 'att_6afa8c2e-4f63-4d22-ab41-ad414ab605da');
    assert.equal(info.previewUrl, '/api/attachments/att_6afa8c2e-4f63-4d22-ab41-ad414ab605da');

    const untouched = recoverPromptReferencesFromText('keep <dirijen_unknown />');
    assert.equal(untouched.text, 'keep <dirijen_unknown />');
    assert.equal(untouched.references.length, 0);
  } finally {
    dispose();
  }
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
