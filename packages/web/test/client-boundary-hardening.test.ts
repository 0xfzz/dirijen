import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanClientBoundary } from '../../../scripts/check-client-boundary.ts';

test('commented-out and string-like module syntax is ignored without losing lines', () => {
  const sources = {
    'packages/web/src/client/comments.ts': `
// import { missing } from '@dirijen/protocol';
/* require('@dirijen/platform'); */
const one = "from '@dirijen/runtime'";
const two = 'import("@dirijen/coordination")';
const three = \`require('@dirijen/harness-kit')\`;
const allowed = "https://example.com/@dirijen/runtime";
`,
  };
  assert.deepEqual(scanClientBoundary(sources), []);
});

test('real static, dynamic, export, require, and interpolated imports are detected', () => {
  const specifier = '@dirijen/exec';
  const sources = {
    'packages/web/src/client/actual.tsx': `import type { X } from '@dirijen/protocol/adapter';
export { runtime } from '@dirijen/runtime';
const platform = require('@dirijen/platform');
const dynamicModule = await import(/* chunk */ '@dirijen/harness-kit');
const template = \`${'${'}import('${specifier}')}\`;
const allowed = await import('@dirijen/web-sdk');
`,
  };
  // Passing source text to the scanner must not resolve or execute these imports.
  const findings = scanClientBoundary(sources);
  assert.deepEqual(
    findings.map(({ specifier }) => specifier),
    ['@dirijen/protocol/adapter', '@dirijen/runtime', '@dirijen/platform', '@dirijen/harness-kit', specifier],
  );
  assert.deepEqual(
    findings.map(({ line }) => line),
    [1, 2, 3, 4, 5],
  );
});

test('only forbidden package roots fail, not names that merely share a prefix', () => {
  const sources = {
    'packages/web/src/client/allowed.ts': `import { sdk } from '@dirijen/protocol-compatible';
import { runtime } from '@dirijen/runtime-helpers';
const allowed = require('@dirijen/web-sdk');
`,
  };
  assert.deepEqual(scanClientBoundary(sources), []);
});
