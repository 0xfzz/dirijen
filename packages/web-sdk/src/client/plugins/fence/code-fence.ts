/** Legacy (default-runtime) handle for the code-fence extension point, for plugin code outside React. */

import { createLegacyExtensionPoint } from '../legacy-point.ts';
import { getDefaultClientRuntime } from '../legacy-runtime.ts';

export type { CodeFenceRenderContext, CodeFenceRendererSpec } from './code-fence-core.ts';

export const codeFenceExtensionPoint = createLegacyExtensionPoint(
  () => getDefaultClientRuntime().extensions.points.codeFence,
);
