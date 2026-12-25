import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as v from 'valibot';
import {
  composerBackdropContextSchema,
  composerSlotContextSchema,
  decodeComposerBackdropContext,
  decodeComposerSlotContext,
  decodeGenericSlotContext,
  decodeSidebarSessionOverlayContext,
  decodeSlotContext,
  decodeTranscriptSlotContext,
  parseComposerBackdropContext,
  parseComposerSlotContext,
  parseGenericSlotContext,
  parseSidebarSessionOverlayContext,
  parseSlotContext,
  parseTranscriptSlotContext,
  SLOT_IDS,
  type SlotContextIssue,
  sidebarSessionOverlayContextSchema,
  slotContextDecoderFor,
  slotSessionContextSchema,
  transcriptSlotContextSchema,
} from '../src/contracts/slot-context.ts';

test('slot ids and schemas match the host payloads bundled plugins consume', () => {
  assert.equal(SLOT_IDS.composerBackdrop, 'composer.backdrop');
  assert.equal(SLOT_IDS.composerTray, 'composer.tray');
  assert.equal(SLOT_IDS.composerActionsRight, 'composer.actions.right');
  assert.equal(SLOT_IDS.transcriptAbove, 'transcript.above');
  assert.equal(SLOT_IDS.sidebarSessionOverlay, 'sidebar.session.overlay');

  assert.equal(
    v.safeParse(composerBackdropContextSchema, { sessionId: 'ses_1', session: { id: 'ses_1' }, busy: true })
      .success,
    true,
  );
  assert.equal(
    v.safeParse(slotSessionContextSchema, {
      id: 'ses_1',
      workspaceId: 'ws_1',
      state: 'working',
      title: 'Demo',
      cwd: '/workspace',
    }).success,
    true,
  );
  assert.equal(v.safeParse(slotSessionContextSchema, { id: '' }).success, false);
  assert.equal(
    v.safeParse(composerSlotContextSchema, { surface: 'onboarding', workspaceId: 'ws_1' }).success,
    true,
  );
  assert.equal(
    v.safeParse(transcriptSlotContextSchema, { session: { id: 'ses_1', state: 'working' } }).success,
    true,
  );
  assert.equal(
    v.safeParse(sidebarSessionOverlayContextSchema, {
      session: { id: 'ses_1' },
      workspace: { id: 'ws_1', name: 'Workspace' },
    }).success,
    true,
  );
});

test('composer/transcript/sidebar decoders preserve valid contiguous fields and drop unknown keys', () => {
  const backdrop = parseComposerBackdropContext({
    sessionId: 'ses_1',
    session: { id: 'ses_1', workspaceId: 'ws_1', extra: 'dropped' },
    busy: false,
    extra: 'dropped',
  });
  assert.deepEqual(backdrop, {
    sessionId: 'ses_1',
    session: { id: 'ses_1', workspaceId: 'ws_1' },
    busy: false,
  });

  const tray = parseComposerSlotContext({
    workspaceId: 'ws_1',
    surface: 'onboarding',
    busy: true,
    showStats: true,
  });
  assert.deepEqual(tray, {
    workspaceId: 'ws_1',
    surface: 'onboarding',
    busy: true,
    showStats: true,
  });

  const transcript = parseTranscriptSlotContext({
    session: { id: 'ses_1', state: 'working', title: 'Task' },
    busy: true,
    messages: [{ id: 'msg_1' }],
  });
  assert.equal(transcript.session?.id, 'ses_1');
  assert.equal(transcript.session?.state, 'working');
  assert.equal(transcript.busy, true);
  assert.deepEqual(transcript.messages, [{ id: 'msg_1' }]);

  const sidebar = parseSidebarSessionOverlayContext({
    session: { id: 'ses_1', state: 'working' },
    workspace: { id: 'ws_1', name: 'Workspace' },
  });
  assert.deepEqual(sidebar, {
    session: { id: 'ses_1', state: 'working' },
    workspace: { id: 'ws_1', name: 'Workspace' },
  });

  const nullSession = parseComposerBackdropContext({ sessionId: 'ses_1', session: null });
  assert.deepEqual(nullSession, { sessionId: 'ses_1', session: null });
});

test('malformed slot contexts fall back safely and report diagnostics', () => {
  for (const raw of [null, undefined, 'bad', 42, []]) {
    const issues: SlotContextIssue[] = [];
    const value = parseComposerSlotContext(raw, (issue) => issues.push(issue));
    assert.deepEqual(value, {});
    assert.equal(issues.length, 1);
    assert.equal(issues[0]?.path, '');
  }

  const issues: SlotContextIssue[] = [];
  const partial = parseComposerSlotContext(
    {
      sessionId: 'ses_1',
      busy: 'yes',
      session: { id: 7 },
      workspaceId: 42,
    },
    (issue) => issues.push(issue),
  );
  assert.deepEqual(partial, { sessionId: 'ses_1' });
  assert.ok(
    issues.some((issue) => issue.path === 'busy'),
    'bad boolean reported',
  );
  assert.ok(
    issues.some((issue) => issue.path === 'session.id'),
    'nested session field reported',
  );
  assert.ok(
    issues.some((issue) => issue.path === 'workspaceId'),
    'bad string reported',
  );

  const transcriptIssues: SlotContextIssue[] = [];
  const transcript = parseTranscriptSlotContext({ messages: 'not-an-array' }, (issue) =>
    transcriptIssues.push(issue),
  );
  assert.deepEqual(transcript, {});
  assert.equal(transcriptIssues[0]?.path, 'messages');

  const decoded = decodeSidebarSessionOverlayContext({ workspace: { name: 'missing id' } });
  assert.equal(decoded.ok, false);
  assert.deepEqual(decoded.value, {});
  assert.ok(decoded.issues.some((issue) => issue.path === 'workspace.id'));
});

test('generic fallback decoder and slot-id dispatch handle plugin-defined slots', () => {
  const allowed = parseSlotContext(SLOT_IDS.composerBackdrop, {
    sessionId: 'ses_1',
    extra: 'kept-out',
  });
  assert.deepEqual(allowed, { sessionId: 'ses_1' });

  const generic = parseSlotContext('plugin.custom.slot', { custom: 1, nested: { ok: true } });
  assert.deepEqual(generic, { custom: 1, nested: { ok: true } });
  assert.deepEqual(parseGenericSlotContext('bad'), {});
  assert.equal(decodeGenericSlotContext(null).ok, false);

  const unknownSlotIssues: SlotContextIssue[] = [];
  const genericViaDecoder = slotContextDecoderFor('plugin.custom.slot')([], (issue) =>
    unknownSlotIssues.push(issue),
  );
  assert.deepEqual(genericViaDecoder, {});
  assert.equal(unknownSlotIssues.length, 1);

  const raw = { sessionId: 'ses_1', session: { id: 'ses_1' }, busy: false };
  const bySlot = decodeSlotContext(SLOT_IDS.composerBackdrop, raw);
  assert.equal(bySlot.ok, true);
  assert.deepEqual(bySlot.value, { sessionId: 'ses_1', session: { id: 'ses_1' }, busy: false });

  const unknown = decodeSlotContext('plugin.custom.slot', raw);
  assert.equal(unknown.ok, true);
  assert.deepEqual(unknown.value, raw);

  assert.equal(decodeComposerBackdropContext({ sessionId: 'ses_1' }).ok, true);
  assert.equal(decodeComposerSlotContext({ showStats: true }).ok, true);
  assert.equal(decodeTranscriptSlotContext({ busy: true }).ok, true);
  assert.equal(parseSlotContext(SLOT_IDS.composerTray, { surface: 'onboarding' }).surface, 'onboarding');
});
