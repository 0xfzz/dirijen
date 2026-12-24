/**
 * DIRECT — exercises `packages/plugin-annotation/src/reference.ts`
 * (`parseAnnotationReferenceData`, `annotationReferenceInfoOf`,
 * `annotationReferenceData`, `buildAnnotationReference`,
 * `recoverAnnotationReferenceFromBlock`). The wire sanitizer is private and is
 * reached through `parseAnnotationReferenceData`; trusted display reads reach
 * it through `annotationReferenceInfoOf` and `buildAnnotationReference`.
 *
 * State: `caseId` selects one sanitization or legacy-block recovery case.
 * Bounds: 17 sanitizer/builder cases; 13 recovery cases; fixed inputs.
 * No constraints or symmetry reductions.
 * Exclusions: legacy label fallback through `hostnameOf(url)` and the
 * image-name/surface fallbacks behind it (TLA-ts rejects host `URL`), registration/formatting in
 * `@dirijen/web-sdk` (`annotationPromptReferenceKind` context wiring), preview
 * rendering in `reference-ui.tsx`.
 */
import type { DirijenCustomBlockData, DirijenPromptBlockData, PromptReferenceData } from '@dirijen/web-sdk';
import {
  annotationReferenceInfoOf,
  buildAnnotationReference,
  parseAnnotationReferenceData,
  recoverAnnotationReferenceFromBlock,
} from '../src/reference.ts';

type ReferenceCase =
  | 'not_record'
  | 'missing_surface'
  | 'blank_surface'
  | 'surface_trim_slice'
  | 'mark_count_rules'
  | 'target_url_bounds'
  | 'blank_optional'
  | 'image_valid_round'
  | 'image_invalid'
  | 'notes_filter_limit_and_slice'
  | 'attachment_valid_ignores_untrusted_preview'
  | 'attachment_invalid_ignores_untrusted_preview'
  | 'legacy_and_data_precedence'
  | 'trusted_preview_rules'
  | 'build_valid_reference'
  | 'build_rejects_empty_inputs'
  | 'recovery_wrong_slug'
  | 'recovery_missing_surface'
  | 'recovery_missing_image'
  | 'recovery_bad_path_traversal'
  | 'recovery_bad_path_prefix'
  | 'recovery_valid_full'
  | 'recovery_label_model_resolution'
  | 'recovery_label_serial'
  | 'recovery_detail_android'
  | 'recovery_notes_limit_after_parse'
  | 'recovery_attachment_invalid_filtered'
  | 'recovery_dimension_invalid'
  | 'recovery_detail_title_url';

let caseId: ReferenceCase = 'not_record';

export const chooseCase = (next: ReferenceCase) => {
  caseId = next;
};

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
}

function dataField(data: PromptReferenceData | undefined, key: string): unknown {
  return data === undefined ? undefined : data[key];
}

function hasImage(data: PromptReferenceData | undefined, width: number, height: number): boolean {
  const image = recordOf(dataField(data, 'image'));
  return image !== undefined && image['width'] === width && image['height'] === height;
}

function child(
  tag: string,
  attributes: Readonly<Record<string, string>>,
  body?: string,
): DirijenCustomBlockData {
  const base: DirijenCustomBlockData = {
    kind: 'custom',
    tag,
    parentTag: 'dirijen_annotation',
    attributes,
  };
  return body === undefined ? base : { ...base, body };
}

function block(
  slug: string,
  attributes: Readonly<Record<string, string>>,
  children: readonly DirijenCustomBlockData[],
): DirijenPromptBlockData {
  return {
    kind: 'block',
    slug,
    tag: `dirijen_${slug}`,
    attributes,
    children,
  };
}

const ATTACHMENT_PATH = '.ansambel/attachments/att_1-shot.png';

function recoveryBlockFor(selected: ReferenceCase): DirijenPromptBlockData | null {
  if (selected === 'recovery_wrong_slug') {
    return block('file', { surface: 'example-surface' }, []);
  }
  if (selected === 'recovery_missing_surface') {
    return block('annotation', {}, []);
  }
  if (selected === 'recovery_missing_image') {
    return block('annotation', { surface: 'example-surface' }, []);
  }
  if (selected === 'recovery_bad_path_traversal') {
    return block('annotation', { surface: 'example-surface' }, [
      child('annotated-image', { path: '.ansambel/attachments/../secret.png' }),
    ]);
  }
  if (selected === 'recovery_bad_path_prefix') {
    return block('annotation', { surface: 'example-surface' }, [
      child('annotated-image', { path: 'tmp/shot.png' }),
    ]);
  }
  if (selected === 'recovery_valid_full') {
    return block(
      'annotation',
      {
        surface: 'example-surface',
        title: 'Checkout',
        url: 'https://example.com/checkout',
        viewport: '1280x800',
      },
      [
        child('annotated-image', {
          name: 'shot.png',
          path: ATTACHMENT_PATH,
          'attachment-id': ' att_1 ',
        }),
        child('mark', { note: ' first ' }),
        child('mark', { note: '   ' }),
        child('note', {}, ' second '),
      ],
    );
  }
  if (selected === 'recovery_label_model_resolution') {
    return block('annotation', { surface: 'example-surface', model: 'gpt-5', resolution: '640 x 480' }, [
      child('annotated-image', { name: 'ignored.png', path: '.ansambel/attachments/att_2.png' }),
      child('mark', {}),
    ]);
  }
  if (selected === 'recovery_label_serial') {
    return block('annotation', { surface: 'example-surface', serial: 'SN-9' }, [
      child('annotated-image', {
        name: ' shot.png ',
        path: '.ansambel/attachments/att_3.png',
      }),
    ]);
  }
  if (selected === 'recovery_detail_android') {
    return block(
      'annotation',
      { surface: 'example-surface-2', model: 'Pixel', serial: 'SN1', 'android-version': '14' },
      [child('annotated-image', { path: '.ansambel/attachments/att_4.png' })],
    );
  }
  if (selected === 'recovery_notes_limit_after_parse') {
    const children: DirijenCustomBlockData[] = [];
    for (let index = 1; index <= 13; index += 1) {
      children.push(child('mark', { note: `note ${index}` }));
    }
    children.push(child('annotated-image', { path: '.ansambel/attachments/att_5.png' }));
    return block('annotation', { surface: 'example-surface', title: 'Fixture' }, children);
  }
  if (selected === 'recovery_attachment_invalid_filtered') {
    return block('annotation', { surface: 'example-surface', title: 'Fixture' }, [
      child('annotated-image', {
        path: '.ansambel/attachments/att_6.png',
        'attachment-id': 'not-valid',
      }),
    ]);
  }
  if (selected === 'recovery_dimension_invalid') {
    return block(
      'annotation',
      { surface: 'example-surface', title: 'Fixture', viewport: 'bad', resolution: '1x' },
      [child('annotated-image', { path: '.ansambel/attachments/att_7.png' })],
    );
  }
  if (selected === 'recovery_detail_title_url') {
    return block('annotation', { surface: 'example-surface', title: 'A', url: 'https://a.test' }, [
      child('annotated-image', { path: '.ansambel/attachments/att_8.png' }),
    ]);
  }
  return null;
}

export const sanitizationRulesHold = () => {
  if (caseId === 'not_record') {
    return parseAnnotationReferenceData('nope') === undefined;
  }
  if (caseId === 'missing_surface') {
    return parseAnnotationReferenceData({ markCount: 2 }) === undefined;
  }
  if (caseId === 'blank_surface') {
    return parseAnnotationReferenceData({ surface: '   ', markCount: 2 }) === undefined;
  }
  if (caseId === 'surface_trim_slice') {
    const info = parseAnnotationReferenceData({ surface: `  ${'s'.repeat(80)}  ` });
    return info !== undefined && info.surface === 's'.repeat(64) && info.surface.length === 64;
  }
  if (caseId === 'mark_count_rules') {
    const high = parseAnnotationReferenceData({ surface: 's', markCount: 12345.9 });
    const low = parseAnnotationReferenceData({ surface: 's', markCount: -4 });
    const nonNumber = parseAnnotationReferenceData({ surface: 's', markCount: '9' });
    const fraction = parseAnnotationReferenceData({ surface: 's', markCount: 2.9 });
    return (
      high !== undefined &&
      high.markCount === 9999 &&
      low !== undefined &&
      low.markCount === 0 &&
      nonNumber !== undefined &&
      nonNumber.markCount === 0 &&
      fraction !== undefined &&
      fraction.markCount === 2
    );
  }
  if (caseId === 'target_url_bounds') {
    const info = parseAnnotationReferenceData({
      surface: 's',
      target: ` ${'t'.repeat(300)} `,
      url: ` ${'u'.repeat(2100)} `,
    });
    return info !== undefined && info.target === 't'.repeat(240) && info.url === 'u'.repeat(2048);
  }
  if (caseId === 'blank_optional') {
    const info = parseAnnotationReferenceData({ surface: 's', target: '   ', url: '   ' });
    return info !== undefined && info.target === undefined && info.url === undefined;
  }
  if (caseId === 'image_valid_round') {
    const info = parseAnnotationReferenceData({
      surface: 's',
      image: { width: 12.6, height: 7.4 },
    });
    return (
      info !== undefined && info.image !== undefined && info.image.width === 13 && info.image.height === 7
    );
  }
  if (caseId === 'image_invalid') {
    const zero = parseAnnotationReferenceData({ surface: 's', image: { width: 0, height: 5 } });
    const stringWidth = parseAnnotationReferenceData({
      surface: 's',
      image: { width: '12', height: 5 },
    });
    const negative = parseAnnotationReferenceData({ surface: 's', image: { width: -1, height: 5 } });
    const missingHeight = parseAnnotationReferenceData({ surface: 's', image: { width: 5 } });
    return (
      zero !== undefined &&
      zero.image === undefined &&
      stringWidth !== undefined &&
      stringWidth.image === undefined &&
      negative !== undefined &&
      negative.image === undefined &&
      missingHeight !== undefined &&
      missingHeight.image === undefined
    );
  }
  if (caseId === 'notes_filter_limit_and_slice') {
    const info = parseAnnotationReferenceData({
      surface: 's',
      notes: [' a ', '   ', 7, 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n'],
    });
    const long = parseAnnotationReferenceData({
      surface: 's',
      notes: ['n'.repeat(1500)],
    });
    if (info === undefined || info.notes === undefined) return false;
    if (info.notes.length !== 12 || info.notes[0] !== 'a') return false;
    for (const note of info.notes) {
      if (note.trim() === '') return false;
    }
    return (
      long !== undefined &&
      long.notes !== undefined &&
      long.notes.length === 1 &&
      long.notes[0]?.length === 1000
    );
  }
  if (caseId === 'attachment_valid_ignores_untrusted_preview') {
    const info = parseAnnotationReferenceData({
      surface: 's',
      attachmentId: ' att_ab-12 ',
      previewUrl: 'https://evil.example/x',
    });
    return (
      info !== undefined &&
      info.attachmentId === 'att_ab-12' &&
      info.previewUrl === '/api/attachments/att_ab-12'
    );
  }
  if (caseId === 'attachment_invalid_ignores_untrusted_preview') {
    const info = parseAnnotationReferenceData({
      surface: 's',
      attachmentId: 'bad id',
      previewUrl: 'https://evil.example/x',
    });
    return info !== undefined && info.attachmentId === undefined && info.previewUrl === undefined;
  }
  if (caseId === 'legacy_and_data_precedence') {
    const legacy = parseAnnotationReferenceData(undefined, {
      annotation: { surface: 'legacy', markCount: 1 },
    });
    const rawWins = parseAnnotationReferenceData({ surface: '   ' }, { annotation: { surface: 'legacy' } });
    const dataWins = annotationReferenceInfoOf({
      data: { surface: 'data' },
      annotation: { surface: 'legacy' },
    });
    const legacyDisplay = annotationReferenceInfoOf({ annotation: { surface: 'legacy' } });
    return (
      legacy !== undefined &&
      legacy.surface === 'legacy' &&
      legacy.markCount === 1 &&
      rawWins === undefined &&
      dataWins !== undefined &&
      dataWins.surface === 'data' &&
      legacyDisplay !== undefined &&
      legacyDisplay.surface === 'legacy'
    );
  }
  if (caseId === 'trusted_preview_rules') {
    const kept = annotationReferenceInfoOf({
      data: {
        surface: 's',
        previewUrl: ' https://trusted.example/p.png ',
        attachmentId: 'att_1',
      },
    });
    const blankDirect = annotationReferenceInfoOf({
      data: { surface: 's', previewUrl: '   ', attachmentId: 'att_9' },
    });
    const rawWithBadAttachment = annotationReferenceInfoOf({
      data: { surface: 's', previewUrl: ' https://t.example/p.png ', attachmentId: 'bad id' },
    });
    return (
      kept !== undefined &&
      kept.previewUrl === 'https://trusted.example/p.png' &&
      kept.attachmentId === 'att_1' &&
      blankDirect !== undefined &&
      blankDirect.previewUrl === '/api/attachments/att_9' &&
      rawWithBadAttachment !== undefined &&
      rawWithBadAttachment.previewUrl === 'https://t.example/p.png' &&
      rawWithBadAttachment.attachmentId === undefined
    );
  }
  if (caseId === 'build_valid_reference') {
    const reference = buildAnnotationReference({
      label: ' Checkout ',
      path: ` ${ATTACHMENT_PATH} `,
      serialized: ' <dirijen_annotation surface="x" /> ',
      annotation: {
        surface: ' x ',
        markCount: 2,
        target: ' Checkout ',
        url: ' https://example.com ',
        image: { width: 10, height: 20 },
        notes: [' note '],
        attachmentId: ' att_1 ',
        previewUrl: ' https://trusted/preview.png ',
      },
    });
    if (reference === null) return false;
    const data = reference.data;
    return (
      reference.kind === 'annotation' &&
      reference.name === 'Checkout' &&
      reference.path === ATTACHMENT_PATH &&
      reference.token === '@annotation:Checkout' &&
      dataField(data, 'surface') === 'x' &&
      dataField(data, 'target') === 'Checkout' &&
      dataField(data, 'url') === 'https://example.com' &&
      dataField(data, 'markCount') === 2 &&
      dataField(data, 'attachmentId') === 'att_1' &&
      dataField(data, 'previewUrl') === 'https://trusted/preview.png' &&
      hasImage(data, 10, 20)
    );
  }
  if (caseId === 'build_rejects_empty_inputs') {
    const blankLabel = buildAnnotationReference({
      label: '   ',
      path: ATTACHMENT_PATH,
      serialized: '<dirijen_annotation surface="x" />',
      annotation: { surface: 'x', markCount: 1 },
    });
    const blankPath = buildAnnotationReference({
      label: 'Checkout',
      path: '   ',
      serialized: '<dirijen_annotation surface="x" />',
      annotation: { surface: 'x', markCount: 1 },
    });
    const blankSerialized = buildAnnotationReference({
      label: 'Checkout',
      path: ATTACHMENT_PATH,
      serialized: '   ',
      annotation: { surface: 'x', markCount: 1 },
    });
    const badAnnotation = buildAnnotationReference({
      label: 'Checkout',
      path: ATTACHMENT_PATH,
      serialized: '<dirijen_annotation surface="x" />',
      annotation: { surface: '   ', markCount: 1 },
    });
    return blankLabel === null && blankPath === null && blankSerialized === null && badAnnotation === null;
  }
  return true;
};

export const recoveryRulesHold = () => {
  if (
    caseId === 'recovery_wrong_slug' ||
    caseId === 'recovery_missing_surface' ||
    caseId === 'recovery_missing_image' ||
    caseId === 'recovery_bad_path_traversal' ||
    caseId === 'recovery_bad_path_prefix'
  ) {
    const candidate = recoveryBlockFor(caseId);
    return candidate === null || recoverAnnotationReferenceFromBlock(candidate) === null;
  }
  if (caseId === 'recovery_valid_full') {
    const candidate = recoveryBlockFor(caseId);
    if (candidate === null) return false;
    const recovered = recoverAnnotationReferenceFromBlock(candidate);
    if (recovered === null || recovered.data === undefined) return false;
    const parsed = parseAnnotationReferenceData(recovered.data);
    const rawNotes = Array.isArray(dataField(recovered.data, 'notes'))
      ? (dataField(recovered.data, 'notes') as readonly unknown[])
      : [];
    return (
      recovered.name === 'Checkout' &&
      recovered.path === ATTACHMENT_PATH &&
      recovered.detail === 'Checkout · https://example.com/checkout' &&
      dataField(recovered.data, 'surface') === 'example-surface' &&
      dataField(recovered.data, 'target') === 'Checkout' &&
      dataField(recovered.data, 'markCount') === 2 &&
      dataField(recovered.data, 'attachmentId') === 'att_1' &&
      hasImage(recovered.data, 1280, 800) &&
      rawNotes.length === 2 &&
      rawNotes[0] === 'first' &&
      rawNotes[1] === 'second' &&
      parsed !== undefined &&
      parsed.surface === 'example-surface' &&
      parsed.attachmentId === 'att_1' &&
      parsed.previewUrl === '/api/attachments/att_1' &&
      parsed.notes !== undefined &&
      parsed.notes.length === 2
    );
  }
  if (caseId === 'recovery_label_model_resolution') {
    const candidate = recoveryBlockFor(caseId);
    if (candidate === null) return false;
    const recovered = recoverAnnotationReferenceFromBlock(candidate);
    if (recovered === null || recovered.data === undefined) return false;
    return (
      recovered.name === 'gpt-5' &&
      recovered.detail === 'gpt-5' &&
      dataField(recovered.data, 'target') === 'gpt-5' &&
      dataField(recovered.data, 'markCount') === 1 &&
      hasImage(recovered.data, 640, 480)
    );
  }
  if (caseId === 'recovery_label_serial') {
    const candidate = recoveryBlockFor(caseId);
    if (candidate === null) return false;
    const recovered = recoverAnnotationReferenceFromBlock(candidate);
    if (recovered === null) return false;
    const parsed = parseAnnotationReferenceData(recovered.data);
    return (
      recovered.name === 'SN-9' &&
      recovered.detail === 'SN-9' &&
      dataField(recovered.data, 'target') === 'SN-9' &&
      dataField(recovered.data, 'markCount') === 0 &&
      dataField(recovered.data, 'image') === undefined &&
      parsed !== undefined &&
      parsed.target === 'SN-9' &&
      parsed.notes === undefined &&
      parsed.image === undefined
    );
  }
  if (caseId === 'recovery_detail_android') {
    const candidate = recoveryBlockFor(caseId);
    if (candidate === null) return false;
    const recovered = recoverAnnotationReferenceFromBlock(candidate);
    if (recovered === null || recovered.data === undefined) return false;
    return (
      recovered.name === 'Pixel' &&
      recovered.detail === 'SN1 · Android 14' &&
      dataField(recovered.data, 'target') === 'Pixel' &&
      dataField(recovered.data, 'url') === undefined &&
      dataField(recovered.data, 'markCount') === 0
    );
  }
  if (caseId === 'recovery_notes_limit_after_parse') {
    const candidate = recoveryBlockFor(caseId);
    if (candidate === null) return false;
    const recovered = recoverAnnotationReferenceFromBlock(candidate);
    if (recovered === null || recovered.data === undefined) return false;
    const rawNotes = dataField(recovered.data, 'notes');
    if (!Array.isArray(rawNotes) || rawNotes.length !== 13) return false;
    const parsed = parseAnnotationReferenceData(recovered.data);
    return (
      parsed !== undefined &&
      parsed.notes !== undefined &&
      parsed.notes.length === 12 &&
      parsed.markCount === 13
    );
  }
  if (caseId === 'recovery_attachment_invalid_filtered') {
    const candidate = recoveryBlockFor(caseId);
    if (candidate === null) return false;
    const recovered = recoverAnnotationReferenceFromBlock(candidate);
    if (recovered === null || recovered.data === undefined) return false;
    const parsed = parseAnnotationReferenceData(recovered.data);
    return (
      dataField(recovered.data, 'attachmentId') === 'not-valid' &&
      parsed !== undefined &&
      parsed.attachmentId === undefined &&
      parsed.previewUrl === undefined
    );
  }
  if (caseId === 'recovery_dimension_invalid') {
    const candidate = recoveryBlockFor(caseId);
    if (candidate === null) return false;
    const recovered = recoverAnnotationReferenceFromBlock(candidate);
    return recovered !== null && dataField(recovered.data, 'image') === undefined;
  }
  if (caseId === 'recovery_detail_title_url') {
    const candidate = recoveryBlockFor(caseId);
    if (candidate === null) return false;
    const recovered = recoverAnnotationReferenceFromBlock(candidate);
    return (
      recovered !== null &&
      recovered.name === 'A' &&
      recovered.detail === 'A · https://a.test' &&
      dataField(recovered.data, 'url') === 'https://a.test'
    );
  }
  return true;
};

export const recoveredParsedInfoNeverExceedsSanitizerLimits = () => {
  if (caseId === 'recovery_valid_full' || caseId === 'recovery_notes_limit_after_parse') {
    const candidate = recoveryBlockFor(caseId);
    if (candidate === null) return false;
    const recovered = recoverAnnotationReferenceFromBlock(candidate);
    if (recovered === null) return false;
    const parsed = parseAnnotationReferenceData(recovered.data);
    if (parsed === undefined) return false;
    if (parsed.surface.length === 0 || parsed.surface.length > 64) return false;
    if (parsed.markCount < 0 || parsed.markCount > 9999) return false;
    if (parsed.notes !== undefined) {
      if (parsed.notes.length > 12) return false;
      for (const note of parsed.notes) {
        if (note.length > 1000) return false;
      }
    }
    return true;
  }
  return true;
};

export const sanitizedDataRoundTripsDisplayFields = () => {
  if (caseId !== 'build_valid_reference') return true;
  const reference = buildAnnotationReference({
    label: 'Checkout',
    path: ATTACHMENT_PATH,
    serialized: '<dirijen_annotation surface="x" />',
    annotation: { surface: 'x', markCount: 1, notes: [' first '] },
  });
  if (reference === null) return false;
  const info = annotationReferenceInfoOf(reference);
  return (
    info !== undefined &&
    info.surface === 'x' &&
    info.markCount === 1 &&
    info.notes !== undefined &&
    info.notes.length === 1 &&
    info.notes[0] === 'first'
  );
};
