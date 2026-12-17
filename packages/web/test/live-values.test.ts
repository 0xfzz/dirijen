import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Session } from '@dirijen/web-sdk';
import {
  declaredDefaultMode,
  HARNESS_DEFAULT_LABEL,
  liveModeLabel,
  liveModelLabel,
} from '../src/client/lib/live-values.ts';

const session = (over: Partial<Session> = {}): Session =>
  ({ id: 's', availableModes: [], ...over }) as Session;

test('model label shows the selection, then what the harness reported, then a real default', () => {
  assert.equal(liveModelLabel(session({ activeModel: 'opus-5' })), 'opus-5');
  assert.equal(liveModelLabel(session({ model: 'swift-1', activeModel: 'opus-5' })), 'swift-1');
  assert.equal(liveModelLabel(session({ model: 'swift-1' })), 'swift-1');
  assert.equal(liveModelLabel(session(), 'Sonnet 4.6'), 'Sonnet 4.6');
  assert.equal(liveModelLabel(null), HARNESS_DEFAULT_LABEL);
});

test('mode label shows the reported current mode, resolved to its advertised name', () => {
  assert.equal(liveModeLabel(session({ modeCurrent: 'plan' })), 'plan');
  assert.equal(
    liveModeLabel(
      session({
        modeCurrent: 'default',
        availableModes: [{ id: 'default', name: 'Ask before edits' }],
      }),
    ),
    'Ask before edits',
  );
  assert.equal(
    liveModeLabel(
      session({
        permissionMode: 'accept-edits',
        modeCurrent: 'default',
        availableModes: [
          { id: 'default', name: 'Ask before edits' },
          { id: 'accept-edits', name: 'Accept edits' },
        ],
      }),
    ),
    'Accept edits',
    'the pending selection wins; the reported value is shown separately in the picker',
  );
});

test('declared default mode is concrete whenever the harness declared modes', () => {
  assert.equal(declaredDefaultMode(undefined), undefined);
  assert.equal(
    declaredDefaultMode([
      { id: 'plan', name: 'Plan' },
      { id: 'ask', name: 'Ask before edits' },
    ]),
    'Ask before edits',
  );
  assert.equal(declaredDefaultMode([{ id: 'accept', name: 'Accept edits' }]), 'Accept edits');
  assert.equal(
    declaredDefaultMode([
      { id: 'ask', name: 'Ask before edits' },
      { id: 'bypass', name: 'Bypass' },
    ]),
    'Bypass',
  );
  assert.equal(liveModeLabel(session(), declaredDefaultMode([{ id: 'ask', name: 'Ask' }])), 'Ask');
  assert.equal(liveModeLabel(session()), HARNESS_DEFAULT_LABEL);
});
