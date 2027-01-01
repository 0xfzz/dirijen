import { isProtectedSurface } from '../../contracts/surfaces.ts';
import type { SdkFactoryContext } from './sdk-build.ts';

const SURFACE_PREFIX_BY_POINT: Readonly<Record<string, string>> = {
  'ui.page': 'page',
  'settings.section': 'settings',
};

/** The protected surface a contribution would take over by reusing its id, if any. */
export function protectedContributionSurface(pointId: string, id: string | undefined): string | undefined {
  const prefix = SURFACE_PREFIX_BY_POINT[pointId];
  if (prefix === undefined || id === undefined) return undefined;
  const surfaceId = `${prefix}.${id}`;
  return isProtectedSurface(surfaceId) ? surfaceId : undefined;
}

/** Report the refusal against the plugin and hand back a no-op disposer. */
export function rejectProtectedSurface(ctx: SdkFactoryContext, surfaceId: string): () => void {
  ctx.runtime.errors.report({
    pluginId: ctx.pluginId,
    error: new Error(
      `"${surfaceId}" is protected: plugins can add beside it with slots, not wrap, replace or disable it`,
    ),
  });
  return ctx.gate.withheld;
}
