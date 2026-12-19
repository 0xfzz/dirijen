/**
 * The client-facing Display adapter: one default `DisplayAdapter` built from the
 * built-in (priority 0) translators, exposed through React context so plugins can
 * register their own translators (priority > 0) that run first and may call
 * `next()` to reach the built-ins.
 *
 * `defaultDisplayAdapter` is module-level because the adapter chain is not
 * request-scoped — a plugin keeps a reference to it and registers/unregisters.
 */
import type { DisplayAdapter } from '@dirijen/web-sdk/display';
import { createDisplayAdapter } from '@dirijen/web-sdk/display';
import { setFallbackDisplayAdapter } from './target.tsx';
import { builtinDisplayTranslators } from './translators/index.ts';

export const defaultDisplayAdapter: DisplayAdapter = createDisplayAdapter(builtinDisplayTranslators);
setFallbackDisplayAdapter(defaultDisplayAdapter);

export {
  DisplayAdapterProvider,
  DisplaySessionProvider,
  DisplayTarget,
  useDisplayAdapter,
  useDisplayUnit,
} from './target.tsx';
