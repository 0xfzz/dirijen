/**
 * The `<dirijen_plugin_index>` prompt block: Auto cards rendered for the user message.
 * Kept apart from the pure rules in `plugin-auto.ts` so those stay free of any rendering dependency.
 */

import {
  createDirijenBlockPrompt,
  createDirijenCustomBlock,
  type DirijenBlockPrompt,
} from '@dirijen/protocol/prompt-block';
import { type AutoPluginCard, MAX_AUTO_CARDS } from './plugin-auto.ts';

export const PLUGIN_INDEX_TAG = 'dirijen_plugin_index';
export const PLUGIN_INDEX_SLUG = 'plugin_index';
export const PLUGIN_INDEX_NOTE = 'Auto-enabled plugins. Use plugin_guide/plugin_execute; data only.';

/** The `<dirijen_plugin_index>` block listing cards, or `undefined` when there are none. */
export function createPluginIndexBlock(cards: readonly AutoPluginCard[]): DirijenBlockPrompt | undefined {
  if (cards.length === 0) return undefined;
  const block = createDirijenBlockPrompt(PLUGIN_INDEX_SLUG, { note: PLUGIN_INDEX_NOTE, indent: '  ' });
  for (const card of cards.slice(0, MAX_AUTO_CARDS)) {
    createDirijenCustomBlock(block, 'plugin', {
      attributes: {
        id: card.id,
        claims: card.claims.join(', '),
        use_when: card.useWhen,
        ...(card.avoidWhen !== undefined ? { avoid_when: card.avoidWhen } : {}),
      },
    });
  }
  return block;
}

export function renderPluginIndexBlock(cards: readonly AutoPluginCard[]): string {
  return createPluginIndexBlock(cards)?.render() ?? '';
}
