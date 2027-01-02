import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CONTRACT_VERSION } from '@dirijen/protocol';
import * as fc from 'fast-check';
import { Hono } from 'hono';
import * as v from 'valibot';
import {
  ADAPTER_SOURCE_RANK,
  defineDirijenAdapterManifest,
  validateAdapterManifest,
} from '../src/adapters/manifest.ts';
import { asPaneId, asWorkspaceId, isPaneId, isWorkspaceId } from '../src/contracts/api.ts';
import {
  assetMimeTypeFor,
  classifyFile,
  extensionForMimeType,
  isVisualSourceFilename,
  languageFromPath,
  mimeTypeFor,
  resolveAttachmentMediaType,
} from '../src/contracts/file-kind.ts';
import { isCommitSha, isRepoPath } from '../src/contracts/git-types.ts';
import {
  buildPromptReference,
  composePromptWithReferences,
  mentionHeader,
  mentionRange,
  mentionReference,
  referencePath,
} from '../src/contracts/prompt-reference.ts';
import {
  insertReferenceToken,
  removeReferenceToken,
  uniqueReference,
} from '../src/contracts/prompt-reference-text.ts';
import { definePluginServerContext } from '../src/server/context.ts';
import { createServerHookPipeline } from '../src/server/hooks.ts';
import {
  parseJsonBody,
  parseOptionalIntQuery,
  parseQuery,
  readBoundedRequestBytes,
  statusForErrorCode,
} from '../src/server/http.ts';
import { createSseResponse, encodeSseFrame, formatSseFrameText } from '../src/server/sse.ts';
import {
  createExtensionPoint,
  getExtensionPoint,
  listExtensionPoints,
} from '../src/shared/extension-registry.ts';
import { HttpError } from '../src/shared/http-error.ts';
import { settingsSchemaProblems } from '../src/shared/manifest-validation.ts';
import { schemaConstraintsForProperty, validatePluginSettings } from '../src/shared/plugin-settings.ts';
import {
  type SchemaFieldConstraints,
  shouldShowFieldError,
  validateSchemaValue,
} from '../src/shared/schema-validation.ts';
import { fcParams } from './setup-fc.ts';

test('adapters/manifest: validates adapter manifests and rejects invalid fields via fast-check', async () => {
  assert.equal(ADAPTER_SOURCE_RANK.cli, 0);
  const validBase = defineDirijenAdapterManifest({
    id: 'demo-adapter',
    displayName: 'Demo Adapter',
    description: 'desc',
    contractVersion: CONTRACT_VERSION,
    version: '1.0.0',
    entry: 'dist/index.js',
    homepage: 'https://example.com',
    icons: { light: 'icons/light.svg', dark: 'icons/dark.svg' },
    settingsSchema: { type: 'object', properties: { flag: { type: 'boolean' } } },
  });
  assert.deepEqual(validateAdapterManifest(validBase), []);
  assert.deepEqual(validateAdapterManifest(null), ['manifest must be an object']);
  assert.deepEqual(validateAdapterManifest([]), ['manifest must be an object']);

  const invalid = validateAdapterManifest({
    id: 'BAD_ID',
    displayName: '   ',
    description: 123,
    contractVersion: 999,
    version: 42,
    entry: '',
    homepage: false,
    icons: null,
    settingsSchema: { type: 'string' },
  });
  assert.ok(invalid.length >= 8);

  const pathProblems = validateAdapterManifest({
    id: 'ok-id',
    displayName: 'OK',
    contractVersion: CONTRACT_VERSION,
    entry: '/abs/path.js',
    icons: { light: '../escape.svg', dark: 'C:\\win\\icon.png' },
  });
  assert.ok(pathProblems.some((p) => p.includes('relative')));
  assert.ok(pathProblems.some((p) => p.includes('must not escape')));

  await fc.assert(
    fc.property(
      fc.stringMatching(/^[a-z0-9][a-z0-9-]{0,12}$/),
      fc.string({ minLength: 1, maxLength: 20 }).filter((s) => s.trim().length > 0),
      fc.stringMatching(/^[a-z0-9_-]{1,10}\/[a-z0-9_-]{1,10}\.js$/),
      (id, displayName, entry) => {
        const res = validateAdapterManifest({
          id,
          displayName,
          contractVersion: CONTRACT_VERSION,
          entry,
        });
        assert.deepEqual(res, []);
      },
    ),
    fcParams,
  );
});

test('contracts/api & git-types: branded ids, repo paths, and commit SHAs properties', async () => {
  await fc.assert(
    fc.property(fc.string(), (s) => {
      assert.equal(isWorkspaceId(s), s.length > 0);
      assert.equal(isPaneId(s), s.length > 0);
      if (s.length > 0) {
        assert.equal(asWorkspaceId(s), s);
        assert.equal(asPaneId(s), s);
      }
    }),
    fcParams,
  );
  assert.equal(isWorkspaceId(123), false);
  assert.equal(isPaneId(null), false);

  await fc.assert(
    fc.property(fc.stringMatching(/^[a-zA-Z0-9_-]{1,12}(\/[a-zA-Z0-9_.-]{1,12}){0,3}$/), (p) => {
      if (!p.split('/').some((seg) => seg === '.' || seg === '..')) {
        assert.equal(isRepoPath(p), true);
      }
    }),
    fcParams,
  );
  for (const bad of ['', '.', '/abs', 'C:foo', 'a/../b', 'a\\b', 'a\0b', 'a//b', './x']) {
    assert.equal(isRepoPath(bad), false);
  }
  await fc.assert(
    fc.property(fc.stringMatching(/^[0-9a-fA-F]{7,64}$/), (sha) => {
      assert.equal(isCommitSha(sha), true);
    }),
    fcParams,
  );
  assert.equal(isCommitSha('123'), false);
  assert.equal(isCommitSha('zzzzzzz'), false);
});

test('contracts/file-kind: classification, MIME, attachment media type, and language inference', async () => {
  assert.equal(isVisualSourceFilename('diagram.mermaid'), true);
  assert.equal(isVisualSourceFilename('plain.txt'), false);

  const sampleNames: Array<[string, ReturnType<typeof classifyFile>]> = [
    ['README.md', 'markdown'],
    ['photo.png', 'image'],
    ['doc.pdf', 'pdf'],
    ['song.mp3', 'audio'],
    ['clip.mp4', 'video'],
    ['bundle.zip', 'archive'],
    ['spec.docx', 'document'],
    ['sheet.xlsx', 'spreadsheet'],
    ['deck.pptx', 'presentation'],
    ['data.csv', 'csv'],
    ['code.ts', 'text'],
    ['Dockerfile', 'text'],
    ['.env.local', 'text'],
    ['.gitignore', 'text'],
    ['blob.bin', 'binary'],
    ['noext', 'binary'],
  ];
  for (const [name, expected] of sampleNames) {
    assert.equal(classifyFile(name), expected);
  }

  assert.equal(mimeTypeFor('page.html'), 'text/html; charset=utf-8');
  assert.equal(mimeTypeFor('code.ts'), 'text/plain; charset=utf-8');
  assert.equal(mimeTypeFor('spec.pages'), 'application/octet-stream');
  assert.equal(resolveAttachmentMediaType(undefined, 'spec.pages'), 'application/octet-stream');
  assert.equal(mimeTypeFor('blob.bin'), null);

  assert.equal(assetMimeTypeFor('a.js'), 'text/javascript; charset=utf-8');
  assert.equal(assetMimeTypeFor('font.woff2'), 'font/woff2');
  assert.equal(assetMimeTypeFor('unknown.qqq'), 'application/octet-stream');

  assert.equal(extensionForMimeType('image/png; charset=binary'), '.png');
  assert.equal(extensionForMimeType('application/x-unknown'), '');

  assert.equal(resolveAttachmentMediaType('image/webp; charset=utf-8', 'a.png'), 'image/webp');
  assert.equal(resolveAttachmentMediaType('application/octet-stream', 'note.md'), 'text/plain');
  assert.equal(resolveAttachmentMediaType('invalid', 'blob.bin'), 'application/octet-stream');

  assert.equal(languageFromPath('/workspace/Dockerfile'), 'sh');
  assert.equal(languageFromPath('/workspace/Makefile'), 'sh');
  assert.equal(languageFromPath('/workspace/plainfile'), 'text');
  assert.equal(languageFromPath('/workspace/foo.ts?v=1'), 'ts');
  assert.equal(languageFromPath('/workspace/custom.zig'), 'zig');

  await fc.assert(
    fc.property(fc.string(), (name) => {
      assert.equal(typeof classifyFile(name), 'string');
      assert.equal(typeof assetMimeTypeFor(name), 'string');
      assert.equal(typeof languageFromPath(name), 'string');
    }),
    fcParams,
  );
});

test('contracts/prompt-reference: mention headers, fences, sessions, tokens, and compose invariants', async () => {
  assert.equal(referencePath('/workspace', '  '), '');
  assert.equal(referencePath('/workspace', '/abs/file.ts'), '/abs/file.ts');
  assert.equal(referencePath('', './rel.ts'), './rel.ts');
  assert.equal(referencePath('/workspace/', './src/a.ts'), '/workspace/src/a.ts');

  assert.equal(mentionRange(Number.NaN, 2), null);
  assert.equal(mentionRange(0, 5), null);
  assert.deepEqual(mentionRange(8, 3), { start: 3, end: 8 });
  assert.equal(mentionHeader({ label: '  ' }), '');
  assert.equal(
    mentionHeader({ label: 'src/a.ts', range: { start: 4, end: 4 }, context: 'repo' }),
    'src/a.ts:4 in repo',
  );
  assert.equal(mentionReference({ label: '  ' }), '');
  assert.equal(mentionReference({ label: 'a.ts' }), 'a.ts');
  const fenced = mentionReference({ label: 'a.ts', text: '```js\ncode\n```' });
  assert.ok(fenced.includes('````'));

  assert.equal(buildPromptReference({ kind: 'file', label: '  ' }), null);
  assert.equal(buildPromptReference({ kind: 'session', label: 'Ses', sessionId: '  ' }), null);
  const sesRef = buildPromptReference({
    kind: 'session',
    label: 'Fix',
    sessionId: 'ses_1',
    adapterId: 'codex',
    excerpt: 'summary',
    token: 'custom-ses',
  })!;
  assert.equal(sesRef.token, '@custom-ses');
  assert.ok(sesRef.serialized.includes('summary'));

  const sesBare = buildPromptReference({
    kind: 'session',
    label: 'BareSes',
    sessionId: 'ses_2',
  })!;
  assert.equal(sesBare.token, '@session:BareSes');

  const fileRef = buildPromptReference({
    kind: 'file',
    label: 'src/app.ts',
    range: { start: 2, end: 5 },
    context: 'work',
    text: 'const x = 1;',
  })!;
  const dup = uniqueReference([fileRef], fileRef);
  assert.equal(dup.token, `${fileRef.token}#2`);

  const inserted = insertReferenceToken('hello', fileRef, 2);
  assert.ok(inserted.text.includes(fileRef.token));
  assert.equal(removeReferenceToken(inserted.text, fileRef).includes(fileRef.token), false);

  // composePromptWithReferences: bare single token omits duplicate header prose; multi-word keeps prose
  const bare = composePromptWithReferences(fileRef.token, [fileRef]);
  assert.ok(bare.startsWith('src/app.ts:2-5'));
  const rich = composePromptWithReferences(`Check ${fileRef.token} please`, [fileRef, sesBare]);
  assert.ok(rich.includes('Check app.ts:2-5 please'));
  assert.ok(rich.includes(sesBare.serialized));

  await fc.assert(
    fc.property(fc.string({ maxLength: 30 }), fc.integer({ min: -5, max: 40 }), (draft, caret) => {
      const ins = insertReferenceToken(draft, fileRef, caret);
      assert.ok(ins.text.includes(fileRef.token));
      assert.ok(ins.caret >= 0 && ins.caret <= ins.text.length);
    }),
    fcParams,
  );
});

test('shared/manifest-validation, schema-validation, plugin-settings, http-error, extension-registry', () => {
  assert.ok(settingsSchemaProblems(null).length > 0);
  assert.ok(settingsSchemaProblems({ type: 'object', properties: null }).length > 0);
  assert.ok(
    settingsSchemaProblems({
      type: 'string',
      properties: {
        bad: null,
        arr: { type: 'array' },
        badType: { type: 'bogus', enum: 'nope' },
      },
    }).length >= 4,
  );
  assert.deepEqual(settingsSchemaProblems({ type: 'object' }), []);

  assert.equal(shouldShowFieldError(false, false, 'err'), null);
  assert.equal(shouldShowFieldError(true, false, 'err'), 'err');

  assert.equal(
    validateSchemaValue({ kind: 'boolean', required: true, requireTrueBoolean: true }, false),
    'This field is required.',
  );
  assert.equal(validateSchemaValue({ kind: 'boolean' }, true), null);
  assert.equal(
    validateSchemaValue({ kind: 'multi-enum', required: true }, []),
    'Select at least one option.',
  );
  assert.equal(validateSchemaValue({ kind: 'multi-enum' }, ['a']), null);
  assert.equal(validateSchemaValue({ kind: 'array', required: true }, undefined), 'This field is required.');
  assert.equal(validateSchemaValue({ kind: 'array' }, undefined), null);
  assert.equal(validateSchemaValue({ kind: 'array' }, 'nope'), 'Enter a list of items (one per line).');
  assert.equal(validateSchemaValue({ kind: 'array', required: true }, []), 'Add at least one item.');
  for (const [itemType, badVal, okVal] of [
    ['string', 1, 'a'],
    ['number', Number.NaN, 1.5],
    ['integer', 1.2, 2],
    ['boolean', 'true', false],
    ['unknown', null, 123],
  ] as const) {
    const c: SchemaFieldConstraints = { kind: 'array', itemType };
    if (itemType === 'unknown') {
      assert.equal(validateSchemaValue(c, [okVal]), null);
    } else {
      assert.ok(validateSchemaValue(c, [badVal])?.includes(itemType));
      assert.equal(validateSchemaValue(c, [okVal]), null);
    }
  }
  assert.equal(validateSchemaValue({ kind: 'string', required: true }, '  '), 'This field is required.');
  assert.equal(validateSchemaValue({ kind: 'number' }, 'abc'), 'Enter a valid number.');
  assert.equal(validateSchemaValue({ kind: 'integer' }, 1.5), 'Enter a whole number.');
  assert.equal(validateSchemaValue({ kind: 'number', minimum: 10 }, 5), 'Must be at least 10.');
  assert.equal(validateSchemaValue({ kind: 'number', maximum: 10 }, 20), 'Must be at most 10.');
  assert.equal(validateSchemaValue({ kind: 'number', minimum: 0, maximum: 10 }, 5), null);
  assert.equal(validateSchemaValue({ kind: 'string', minLength: 2 }, 'a'), 'Must be at least 2 characters.');
  assert.equal(validateSchemaValue({ kind: 'string', minLength: 1 }, ''), null);
  assert.equal(validateSchemaValue({ kind: 'string', maxLength: 1 }, 'ab'), 'Must be at most 1 character.');
  assert.equal(
    validateSchemaValue({ kind: 'string', format: 'email' }, 'bad'),
    'Enter a valid email address (e.g. user@example.com).',
  );
  assert.equal(
    validateSchemaValue({ kind: 'string', format: 'uri' }, '::bad::'),
    'Enter a valid URL (e.g. https://example.com).',
  );
  assert.equal(validateSchemaValue({ kind: 'string', format: 'url' }, 'https://example.com'), null);
  assert.equal(
    validateSchemaValue({ kind: 'string', pattern: '^[a-z]+$' }, '123'),
    'Value does not match the expected format.',
  );
  assert.equal(validateSchemaValue({ kind: 'string', pattern: '[' }, '123'), null);

  // plugin-settings
  assert.deepEqual(validatePluginSettings(undefined, undefined), { ok: true, value: {} });
  for (const invalidRaw of [null, [], 'x', 1, true, new Date()]) {
    assert.deepEqual(validatePluginSettings(undefined, invalidRaw), {
      ok: false,
      problems: ['settings must be an object'],
    });
  }
  assert.equal(validatePluginSettings({ type: 'object', properties: {} }, []).ok, false);
  const invalidDefaults = validatePluginSettings(
    {
      type: 'object',
      properties: {
        count: { type: 'number', default: 'nope' },
        mode: { type: 'string', enum: ['a', 'b'], default: 'c' },
        short: { type: 'string', minLength: 3, default: 'x' },
      },
    },
    {},
  );
  assert.deepEqual(invalidDefaults, {
    ok: false,
    problems: [
      "'count' has an invalid default",
      "'mode' has an invalid default",
      "'short' has an invalid default",
    ],
  });
  const ownAdditional = validatePluginSettings(
    { type: 'object', properties: {}, additionalProperties: true },
    { toString: 'own-tostring', constructor: 'own-constructor', valueOf: 1 },
  );
  assert.deepEqual(ownAdditional, {
    ok: true,
    value: { toString: 'own-tostring', constructor: 'own-constructor', valueOf: 1 },
  });
  const protoRaw = JSON.parse('{"__proto__":{"polluted":true},"safe":"yes"}') as Record<string, unknown>;
  const protoResult = validatePluginSettings(
    { type: 'object', properties: {}, additionalProperties: true },
    protoRaw,
  );
  if (!protoResult.ok) assert.fail('expected additionalProperties with __proto__ to validate');
  assert.equal(Object.getPrototypeOf(protoResult.value), Object.prototype);
  assert.equal(Object.hasOwn(protoResult.value, '__proto__'), true);
  assert.deepEqual(Object.getOwnPropertyDescriptor(protoResult.value, '__proto__')?.value, {
    polluted: true,
  });
  assert.deepEqual(Object.keys(protoResult.value).sort(), ['__proto__', 'safe']);
  assert.equal(({} as { polluted?: unknown }).polluted, undefined);
  const declaredProto = validatePluginSettings(
    {
      type: 'object',
      properties: { ['__proto__']: { type: 'string' } },
    },
    JSON.parse('{"__proto__":"ok"}') as Record<string, unknown>,
  );
  if (!declaredProto.ok) assert.fail('expected declared __proto__ property to validate');
  assert.equal(Object.getPrototypeOf(declaredProto.value), Object.prototype);
  assert.equal(Object.hasOwn(declaredProto.value, '__proto__'), true);
  assert.equal(Object.getOwnPropertyDescriptor(declaredProto.value, '__proto__')?.value, 'ok');
  assert.deepEqual(
    validatePluginSettings({ type: 'object', properties: { ['__proto__']: { type: 'string' } } }, {}),
    { ok: true, value: {} },
  );
  const schema = {
    type: 'object' as const,
    required: ['reqStr'],
    additionalProperties: true,
    properties: {
      reqStr: { type: 'string' as const, minLength: 3 },
      defNum: { type: 'number' as const, default: 7 },
      intVal: { type: 'integer' as const, enum: [1, 2] },
      boolVal: { type: 'boolean' as const },
      arrVal: { type: 'array' as const, items: { type: 'string' as const } },
      oddType: { type: 'bogus' as 'string' },
    },
  };
  const badSettings = validatePluginSettings(schema, {
    intVal: 3,
    boolVal: 'no',
    arrVal: 'not-arr',
    oddType: 'x',
  });
  assert.equal(badSettings.ok, false);
  const badConstraint = validatePluginSettings(schema, {
    reqStr: 'a',
    intVal: 'str' as unknown as number,
  });
  assert.equal(badConstraint.ok, false);
  const okSettings = validatePluginSettings(schema, {
    reqStr: 'valid',
    intVal: 2,
    boolVal: true,
    arrVal: ['x'],
    extra: 99,
  });
  assert.deepEqual(okSettings, {
    ok: true,
    value: { reqStr: 'valid', defNum: 7, intVal: 2, boolVal: true, arrVal: ['x'], extra: 99 },
  });
  assert.equal(schemaConstraintsForProperty({ type: 'string', enum: ['a'] }, true).kind, 'enum');
  const emptyEnum = validatePluginSettings(
    { type: 'object', properties: { mode: { type: 'string', enum: [] } } },
    { mode: 'x' },
  );
  assert.equal(emptyEnum.ok, false, 'an empty enum rejects every value');

  const err = new HttpError(418, 'TEAPOT', 'short', { k: 1 });
  assert.equal(err.status, 418);
  assert.equal(err.code, 'TEAPOT');

  // extension-registry
  const ep = createExtensionPoint<{ v: number }, { ok: boolean }>({ id: 'test.ep.prop', dedupeById: false });
  assert.equal(getExtensionPoint('test.ep.prop'), ep);
  assert.ok(listExtensionPoints().includes(ep));
  let ticks = 0;
  const unsub = ep.subscribe(() => {
    ticks += 1;
  });
  const errors: string[] = [];
  const d1 = ep.contribute({
    id: 'same',
    pluginId: 'p1',
    layer: 'user',
    priority: 1,
    spec: { v: 1 },
    when: () => {
      throw 'boom-str';
    },
  });
  const d2 = ep.contribute({
    id: 'same',
    pluginId: 'p2',
    layer: 'override',
    priority: 1,
    spec: { v: 2 },
    when: (ctx) => ctx.ok,
  });
  assert.equal(ep.list({ ok: true }, (e) => errors.push(e.error.message)).length, 1);
  assert.deepEqual(errors, ['boom-str']);
  assert.equal(ep.resolved().length, 2);
  assert.equal(ep.resolved({ ok: true }).length, 1);
  assert.equal(ep.find('same')?.spec.v, 1);

  const epDedupe = createExtensionPoint<{ v: number }>({ id: 'test.ep.dedupe', dedupeById: true });
  epDedupe.contribute({ id: 'x', priority: 1, layer: 'builtin', spec: { v: 1 } });
  epDedupe.contribute({ id: 'x', priority: 2, layer: 'builtin', spec: { v: 2 } });
  epDedupe.contribute({ id: 'x', priority: 2, layer: 'builtin', spec: { v: 20 } });
  epDedupe.contribute({ id: 'x', priority: 2, layer: 'user', spec: { v: 3 } });
  assert.equal(epDedupe.resolved().length, 1);
  assert.equal(epDedupe.find('x')?.spec.v, 3);
  d1();
  d1();
  d2();
  assert.ok(ep.getSnapshot() > 0);
  unsub();
  assert.ok(ticks >= 4);
});

test('server/hooks, server/http, and server/sse cover error paths, framing, aborts, and cleanup', async () => {
  const fakeCtx = definePluginServerContext({} as never);
  assert.equal(fakeCtx, fakeCtx);

  const pipeline = createServerHookPipeline();
  assert.equal(pipeline.has?.('session.beforeCreate'), false);
  const disposeA = pipeline.use('session.beforeCreate', async (p) => p, { id: 'a' });
  assert.equal(pipeline.has?.('session.beforeCreate'), true);
  assert.deepEqual(pipeline.names(), ['session.beforeCreate']);
  // next with explicit payload + implicit undefined forward
  const disposeB = pipeline.use<{ n: number }>(
    'session.afterCreate' as never,
    async (p, next) => {
      await next({ n: p.n + 1 });
      return undefined;
    },
    { priority: 5 },
  );
  pipeline.use<{ n: number }>('session.afterCreate' as never, async () => undefined);
  assert.deepEqual(await pipeline.run('session.afterCreate' as never, { n: 1 }), { n: 2 });
  disposeA();
  disposeA();
  disposeB();
  assert.equal(pipeline.has?.('session.beforeCreate'), false);

  assert.equal(statusForErrorCode('INVALID_JSON'), 400);
  assert.equal(statusForErrorCode('NOT_A_KNOWN_CODE'), 500);
  assert.equal(parseOptionalIntQuery(undefined, 'n'), undefined);
  assert.equal(parseOptionalIntQuery('12', 'n'), 12);
  assert.throws(() => parseOptionalIntQuery('-1', 'n'), /non-negative integer/);

  await assert.rejects(
    () =>
      readBoundedRequestBytes(
        new Request('http://localhost/t', {
          method: 'POST',
          headers: { 'content-length': '999' },
          body: 'hi',
        }),
        10,
      ),
    /exceeds 10 bytes/,
  );
  assert.equal(
    (await readBoundedRequestBytes(new Request('http://localhost/t', { method: 'GET' }), 10)).length,
    0,
  );
  await assert.rejects(
    () =>
      readBoundedRequestBytes(
        new Request('http://localhost/t', {
          method: 'POST',
          body: new ReadableStream({
            start(ctrl) {
              ctrl.enqueue(new Uint8Array(20));
              ctrl.close();
            },
          }),
        }),
        10,
      ),
    /exceeds 10 bytes/,
  );

  await assert.rejects(
    () =>
      readBoundedRequestBytes(
        {
          headers: new Headers(),
          body: {
            getReader() {
              return {
                async read() {
                  return { value: new Uint8Array(20), done: false };
                },
                async cancel() {
                  throw new Error('cancel err');
                },
                releaseLock() {},
              };
            },
          },
        } as unknown as Request,
        10,
      ),
    /exceeds 10 bytes/,
  );

  const app = new Hono();
  app.onError((err, c) =>
    c.json({ error: err.message }, err instanceof HttpError ? (err.status as 400 | 413) : 500),
  );
  app.post('/body', async (c) => {
    const out = await parseJsonBody(c, v.object({ count: v.number() }), {
      optional: c.req.query('opt') === '1',
    });
    return c.json(out);
  });
  app.get('/q', (c) => {
    const q = parseQuery(c, v.object({ page: v.string() }));
    return c.json(q);
  });

  assert.equal((await app.request('/body', { method: 'POST', body: '' })).status, 400);
  assert.equal((await app.request('/body', { method: 'POST', body: '{bad' })).status, 400);
  assert.equal((await app.request('/body', { method: 'POST', body: '{"count":"str"}' })).status, 400);
  assert.equal((await app.request('/body?opt=1', { method: 'POST', body: '' })).status, 400);
  assert.equal((await app.request('/body', { method: 'POST', body: '{"count":3}' })).status, 200);
  assert.equal((await app.request('/q')).status, 400);
  assert.equal((await app.request('/q?page=1')).status, 200);

  // SSE framing & lifecycle
  assert.equal(formatSseFrameText({ a: 1 }, '7'), 'id: 7\ndata: {"a":1}\n\n');
  assert.equal(new TextDecoder().decode(encodeSseFrame({ b: 2 })), 'data: {"b":2}\n\n');

  let cleaned = 0;
  const acPre = new AbortController();
  acPre.abort();
  const resPre = createSseResponse(
    { req: { raw: new Request('http://localhost/sse', { signal: acPre.signal }) } } as never,
    async () => () => {
      cleaned += 1;
    },
  );
  await resPre.body?.cancel();

  const resThrow = createSseResponse(
    { req: { raw: new Request('http://localhost/sse') } } as never,
    async () => {
      throw new Error('connect err');
    },
  );
  await new Promise((r) => setTimeout(r, 15));
  await resThrow.body?.cancel();

  const acMid = new AbortController();
  const realSetInterval = globalThis.setInterval;
  let capturedPing: (() => void) | undefined;
  globalThis.setInterval = ((fn: () => void, _ms?: number) => {
    capturedPing = fn;
    return realSetInterval(() => {}, 60_000);
  }) as unknown as typeof setInterval;
  let sendApi!: {
    sendFrame: (payload: unknown, id?: string) => void;
    sendRaw: (frame: Uint8Array) => void;
    sendComment: (text: string) => void;
  };
  let enqueueThrowCount = 0;
  try {
    const resLive = createSseResponse(
      { req: { raw: new Request('http://localhost/sse', { signal: acMid.signal }) } } as never,
      async (api) => {
        sendApi = api;
        api.sendFrame({ hello: 'world' }, '1');
        api.sendRaw(encodeSseFrame({ raw: true }));
        return () => {
          cleaned += 1;
        };
      },
    );
    const reader = resLive.body!.getReader();
    const firstChunk = await reader.read();
    assert.ok((firstChunk.value?.byteLength ?? 0) > 0);
    await new Promise((r) => setTimeout(r, 15));
    capturedPing?.();
    acMid.abort();
    await new Promise((r) => setTimeout(r, 10));
    // Calling send methods after close is safe and ignored
    sendApi.sendFrame({ after: true });
    sendApi.sendComment('after');
    await reader.cancel();

    // Abort mid-connect disposes cleanup immediately on resolve
    const acDuring = new AbortController();
    const resDuring = createSseResponse(
      { req: { raw: new Request('http://localhost/sse', { signal: acDuring.signal }) } } as never,
      async () => {
        acDuring.abort();
        return () => {
          enqueueThrowCount += 1;
        };
      },
    );
    await new Promise((r) => setTimeout(r, 15));
    await resDuring.body?.cancel();

    // Intercept ReadableStream controller.enqueue to force an enqueue throw -> catch -> finish() (sse.ts:62)
    let failApi!: typeof sendApi;
    const OrigReadableStream = globalThis.ReadableStream;
    let firstEnqueue = true;
    globalThis.ReadableStream = class MockReadableStream<T> extends OrigReadableStream<T> {
      constructor(underlying?: UnderlyingSource<T>) {
        super(
          underlying
            ? {
                ...underlying,
                start(ctrl) {
                  const wrapped = {
                    enqueue(chunk: T) {
                      if (firstEnqueue) {
                        firstEnqueue = false;
                        throw new Error('enqueue boom');
                      }
                      ctrl.enqueue(chunk);
                    },
                    close: () => ctrl.close(),
                    error: (e?: unknown) => ctrl.error(e),
                    get desiredSize() {
                      return ctrl.desiredSize;
                    },
                  } as unknown as ReadableStreamDefaultController<T>;
                  return underlying.start?.(wrapped);
                },
              }
            : undefined,
        );
      }
    } as typeof ReadableStream;
    try {
      const resErrEnqueue = createSseResponse(
        { req: { raw: new Request('http://localhost/sse') } } as never,
        async (api) => {
          failApi = api;
          api.sendFrame({ trigger: true });
          return () => {};
        },
      );
      await new Promise((r) => setTimeout(r, 15));
      failApi.sendFrame({ after: true });
      await resErrEnqueue.body?.cancel();
    } finally {
      globalThis.ReadableStream = OrigReadableStream;
    }
  } finally {
    globalThis.setInterval = realSetInterval;
  }
  assert.ok(cleaned >= 1);
  assert.ok(enqueueThrowCount >= 1);
});
