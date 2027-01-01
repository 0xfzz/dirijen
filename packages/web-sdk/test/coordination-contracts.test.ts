import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PluginWireClientSlices } from '../src/client/plugins/context.ts';
import {
  coordinationEventFormatterExtensionPoint,
  ExtensionPoints,
} from '../src/client/plugins/extension-points.ts';
import { channelSlug, isChannelAddress } from '../src/contracts/coordination.ts';
import { renderCoordinationMentionBlock } from '../src/contracts/coordination-mentions.ts';

test('coordination formatter point, channel addresses, mention block, and wire slices', () => {
  assert.equal(ExtensionPoints.coordinationEventFormatter, coordinationEventFormatterExtensionPoint);

  assert.equal(isChannelAddress('channel:council'), true);
  assert.equal(channelSlug('channel:council'), 'council');
  const mentionXml = renderCoordinationMentionBlock([
    {
      kind: 'spawn',
      profile: 'reviewer',
      workspace: 'readonly',
      fromParticipantId: 'p_coder',
      dependsOn: ['p_coder'],
    },
  ]);
  assert.match(mentionXml, /workspace="readonly"/);
  assert.match(mentionXml, /from-participant="p_coder"/);
  assert.match(mentionXml, /depends-on="p_coder"/);

  // Compile-time check that PluginWireClientSlices includes coordination.
  type HasCoordinationSlice = PluginWireClientSlices['coordination'] extends object ? true : false;
  const hasSlice: HasCoordinationSlice = true;
  assert.equal(hasSlice, true);
});
