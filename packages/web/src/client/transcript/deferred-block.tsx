/** The built-in block renderers, fetched with the conversation view. */
import { deferredView } from '../lib/deferred.tsx';
import type { BuiltinBlockProps } from './builtin-block.tsx';

export const BuiltinBlock = deferredView<BuiltinBlockProps>(() =>
  import('./builtin-block.tsx').then((mod) => mod.RenderedBlock),
);
