import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatFileSize } from '../src/ui/lib/format.ts';

test('formatFileSize keeps both KB styles and handles missing or invalid sizes', () => {
  assert.equal(formatFileSize(undefined), null);
  assert.equal(formatFileSize(Number.NaN), null);
  assert.equal(formatFileSize(-1), null);
  assert.equal(formatFileSize(undefined, { empty: '—' }), '—');
  assert.equal(formatFileSize(512), '512 B');
  assert.equal(formatFileSize(2048), '2 KB');
  assert.equal(formatFileSize(2048, { preciseKb: true }), '2.0 KB');
  assert.equal(formatFileSize(3 * 1024 * 1024), '3.0 MB');
});
