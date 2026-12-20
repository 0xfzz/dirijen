import assert from 'node:assert/strict';
import { test } from 'node:test';
import { languageFromPath } from '@dirijen/web-sdk';
import {
  createBrowserStorage,
  createMemoryStorage,
  readJsonStorage,
  removeStorageItem,
  writeJsonStorage,
} from '@dirijen/web-sdk/client';
import { gitToneBadgeVariant } from '../src/client/git/git-panel-view.ts';
import { clampFloatingAnchor } from '../src/client/lib/mention-anchor.ts';

test('KeyValueStorage helpers round-trip JSON and tolerate failing backends', () => {
  const mem = createMemoryStorage();
  writeJsonStorage(mem, 'k1', { count: 2 });
  assert.deepEqual(readJsonStorage(mem, 'k1'), { count: 2 });
  const decodeCount = (value: unknown): { count: number } => {
    if (typeof value !== 'object' || value === null || Array.isArray(value))
      throw new Error('expected object');
    const count = Reflect.get(value, 'count');
    if (typeof count !== 'number') throw new Error('expected numeric count');
    return { count };
  };
  assert.deepEqual(readJsonStorage(mem, 'k1', decodeCount), { count: 2 });
  writeJsonStorage(mem, 'wrong-shape', { count: 'two' });
  assert.equal(readJsonStorage(mem, 'wrong-shape', decodeCount), null);
  removeStorageItem(mem, 'k1');
  assert.equal(readJsonStorage(mem, 'k1'), null);
  assert.equal(readJsonStorage(mem, 'k1', decodeCount), null);

  mem.setItem('bad', '{not-json');
  assert.equal(readJsonStorage(mem, 'bad'), null);
  assert.equal(readJsonStorage(mem, 'bad', decodeCount), null);

  const throwing = {
    getItem() {
      throw new Error('denied');
    },
    setItem() {
      throw new Error('quota');
    },
    removeItem() {
      throw new Error('denied');
    },
  };
  assert.equal(readJsonStorage(throwing, 'k'), null);
  assert.doesNotThrow(() => writeJsonStorage(throwing, 'k', { ok: true }));
  assert.doesNotThrow(() => removeStorageItem(throwing, 'k'));

  // In Node without window.localStorage, browser adapter falls back to in-memory storage.
  const browser = createBrowserStorage();
  writeJsonStorage(browser, 'dirijen:test:fallback', { ok: true });
  assert.deepEqual(readJsonStorage(browser, 'dirijen:test:fallback'), { ok: true });
  removeStorageItem(browser, 'dirijen:test:fallback');
});

test('languageFromPath resolves extensions and extensionless build files', () => {
  assert.equal(languageFromPath('src/index.tsx'), 'tsx');
  assert.equal(languageFromPath('scripts/Dockerfile'), 'sh');
  assert.equal(languageFromPath('Makefile'), 'sh');
  assert.equal(languageFromPath('config.yml?raw=1'), 'yaml');
  assert.equal(languageFromPath('README'), 'text');
});

test('gitToneBadgeVariant maps git panel tones consistently', () => {
  assert.equal(gitToneBadgeVariant('added'), 'success-subtle');
  assert.equal(gitToneBadgeVariant('untracked'), 'success-subtle');
  assert.equal(gitToneBadgeVariant('deleted'), 'destructive-subtle');
  assert.equal(gitToneBadgeVariant('conflict'), 'destructive-subtle');
  assert.equal(gitToneBadgeVariant('renamed'), 'info-subtle');
  assert.equal(gitToneBadgeVariant('hidden'), 'warning-subtle');
  assert.equal(gitToneBadgeVariant('modified'), 'secondary');
  assert.equal(gitToneBadgeVariant('binary'), 'secondary');
});

test('clampFloatingAnchor stays inside margins using Node fallback dimensions', () => {
  const clamped = clampFloatingAnchor({ top: 100, bottom: 120, left: -10 }, { maxWidth: 280, height: 48 });
  assert.equal(clamped.left, 12);
  assert.equal(clamped.top, 128);
});
