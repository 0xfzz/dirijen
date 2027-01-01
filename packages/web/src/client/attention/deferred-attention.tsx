/** Attention cards, fetched when a session first asks for something. */
import { deferredView } from '../lib/deferred.tsx';

export const DeferredAttentionCard = deferredView(() =>
  import('./dispatcher.tsx').then((mod) => mod.AttentionCard),
);

export const BuiltInAttention = deferredView(() =>
  import('./dispatcher.tsx').then((mod) => mod.BuiltInAttentionView),
);
