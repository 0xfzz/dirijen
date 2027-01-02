/**
 * Property-based tests (`fast-check`) for OpenUI config normalization, fence
 * gating, and URL safety validation.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { isSafeOpenUiUrl, openUiIntent } from '../src/client/lib/engines/openui-actions.ts';
import { shouldRenderOpenUiFence } from '../src/client/lib/openui-config.ts';
import { isOpenUiFenceLanguage } from '../src/client/lib/openui-language.ts';
import {
  decodeStoredOpenUiConfigJson,
  normalizeOpenUiConfig,
  sanitizeStoredOpenUiConfig,
} from '../src/server/state/openui-config.ts';

test('normalizeOpenUiConfig and sanitizeStoredOpenUiConfig are idempotent and crash-free', async () => {
  await fc.assert(
    fc.property(fc.anything(), (raw) => {
      const sanitized = sanitizeStoredOpenUiConfig(raw);
      assert.equal(typeof sanitized.enabled, 'boolean');
      assert.deepEqual(normalizeOpenUiConfig(sanitized), sanitized);
      assert.deepEqual(sanitizeStoredOpenUiConfig(sanitized), sanitized);
    }),
  );
});

test('decodeStoredOpenUiConfigJson round-trips valid OpenUiConfig values', async () => {
  await fc.assert(
    fc.property(fc.boolean(), (enabled) => {
      const encoded = JSON.stringify({ enabled });
      assert.deepEqual(decodeStoredOpenUiConfigJson(encoded), {
        ok: true,
        value: { enabled },
      });
    }),
  );
});

test('shouldRenderOpenUiFence never enables when toggle is false and is case-insensitive', async () => {
  await fc.assert(
    fc.property(fc.boolean(), fc.string(), (enabled, lang) => {
      const decision = shouldRenderOpenUiFence(enabled, lang);
      if (!enabled) assert.equal(decision, false);
      assert.equal(decision, enabled && isOpenUiFenceLanguage(lang.trim().toLowerCase()));
    }),
  );
});

test('isSafeOpenUiUrl rejects javascript:, data:, vbscript:, and file: URLs', async () => {
  await fc.assert(
    fc.property(
      fc.constantFrom('javascript:', 'data:', 'vbscript:', 'file:', 'ftp:'),
      fc.string(),
      (scheme, rest) => {
        assert.equal(isSafeOpenUiUrl(`${scheme}${rest}`), false);
      },
    ),
  );
});

test('a click never opens anything but a web URL, whatever the agent wrote', async () => {
  await fc.assert(
    fc.property(fc.string(), fc.anything(), (type, url) => {
      const intent = openUiIntent({ type, params: { url }, humanFriendlyMessage: '' });
      if (intent !== null) assert.ok(intent.kind === 'open' && /^https?:/i.test(intent.url));
    }),
  );
});
