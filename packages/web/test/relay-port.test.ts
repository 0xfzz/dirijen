import assert from 'node:assert/strict';
import { test } from 'node:test';
import { disabledRelayAuthPort } from '../src/server/auth/relay-port.ts';

test('disabledRelayAuthPort fails closed on exchange and safely no-ops on revoke', async () => {
  assert.equal(disabledRelayAuthPort.enabled, false);
  assert.equal(disabledRelayAuthPort.id, 'disabled');
  await assert.rejects(
    () => disabledRelayAuthPort.exchangeToken({ assertion: 'x', clientId: 'phone-1' }),
    /not configured/,
  );
  await disabledRelayAuthPort.revokeSession('relay-1');
});
