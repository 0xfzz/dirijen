import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  decodePendingAnnotationSnapshot,
  encodePendingAnnotationDescriptor,
  formatPendingAnnotationLabel,
} from '../src/pending-descriptor.ts';
import type { AnnotationSnapshot } from '../src/types.ts';

interface FakeTarget {
  readonly surface: 'fake-surface';
  readonly title: string;
  readonly url: string;
}

test('pending annotation descriptor round-trips through JSON without losing marks or notes', () => {
  const snapshot: AnnotationSnapshot<FakeTarget, 'fake-surface'> = {
    surface: 'fake-surface',
    target: { surface: 'fake-surface', title: 'Checkout', url: 'https://example.com/checkout' },
    image: { width: 1280, height: 720 },
    marks: [{ id: 'p1', type: 'pin', color: 'red', strokeWidth: 4, x: 100, y: 200, note: 'Fix spacing' }],
    generalNote: 'Header looks cramped',
  };

  const descriptor = encodePendingAnnotationDescriptor('fake-surface', snapshot);
  const jsonRoundTripped = JSON.parse(JSON.stringify(descriptor)) as typeof descriptor;
  const decoded = decodePendingAnnotationSnapshot<FakeTarget, 'fake-surface'>(
    jsonRoundTripped,
    'fake-surface',
  );

  assert.deepEqual(decoded, snapshot);
  assert.equal(decodePendingAnnotationSnapshot(jsonRoundTripped, 'other-surface'), null);
  assert.equal(
    decodePendingAnnotationSnapshot({ kind: 'fake-surface', data: { snapshot: null } }, 'fake-surface'),
    null,
  );
});

test('formatPendingAnnotationLabel summarizes mark and general note counts clearly', () => {
  assert.equal(formatPendingAnnotationLabel('Browser annotation', 0, false), 'Browser annotation');
  assert.equal(formatPendingAnnotationLabel('Browser annotation', 0, true), 'Browser annotation (1 note)');
  assert.equal(formatPendingAnnotationLabel('Browser annotation', 1, false), 'Browser annotation (1 note)');
  assert.equal(formatPendingAnnotationLabel('Android annotation', 3, true), 'Android annotation (3 notes)');
});
