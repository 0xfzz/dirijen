/** The in-app mark and the installed-app icon draw the same logo as `assets/dirijen-icon.svg`. */
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

const REPO = join(import.meta.dirname, '..', '..', '..');

const read = (path: string): Promise<string> => readFile(join(REPO, path), 'utf8');
const pathData = (source: string): string[] => (source.match(/M [0-9][^'"]*? Z/g) ?? []).sort();

test('every copy of the logo has the geometry of the repository asset', async () => {
  const asset = pathData(await read('assets/dirijen-icon.svg'));
  assert.equal(asset.length, 4);
  assert.deepEqual(pathData(await read('packages/web-sdk/src/ui/components/ui/dirijen-mark.tsx')), asset);
  assert.deepEqual(pathData(await read('packages/web/src/client/pwa/icons/icon.svg')), asset);
});
