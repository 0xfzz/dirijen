/**
 * Built-in attention-request translator (priority 0).
 *
 * Delegates to the existing `AttentionCard` dispatcher/vocabulary by rendering
 * `BuiltInAttentionView` as a `custom` node. The answer callback, capabilities,
 * and busy flag travel in the input payload so a plugin translator can read them
 * and wrap or replace the built-in card.
 */
import type { DisplayTranslator } from '@dirijen/web-sdk/display';
import { BuiltInAttention } from '../../attention/deferred-attention.tsx';
import type { AttentionCardProps } from '../../attention/dispatcher.tsx';
import { attentionPayloadClaimed } from './logic.ts';

export const attentionTranslator: DisplayTranslator = {
  id: 'builtin:attention',
  pluginId: 'builtin',
  priority: 0,
  domains: ['attention.request'],
  translate(input) {
    if (!attentionPayloadClaimed(input.payload)) return null;
    const payload = input.payload as Partial<AttentionCardProps>;

    const props: AttentionCardProps = {
      request: payload.request as NonNullable<AttentionCardProps['request']>,
      capabilities: payload.capabilities,
      answer: payload.answer as NonNullable<AttentionCardProps['answer']>,
      busy: payload.busy ?? false,
    };
    return {
      id: input.id,
      sourcePluginId: 'builtin',
      body: { type: 'custom', render: () => <BuiltInAttention {...props} /> },
    };
  },
};
