import type { SidebarViewSpec } from '@dirijen/web-sdk/client';
import type { ReactNode } from 'react';
import type { SidebarViewHostRenderContext, SidebarViewHostSpec } from './builtin-views.ts';

/**
 * Host-side view of a sidebar view contribution.
 *
 * Plugin specs only rely on the public `SidebarViewSpec` (filter/loading/error),
 * while built-in contributions may attach host-only metadata such as a toolbar.
 * The sidebar shell always supplies the richer host render context, so the cast
 * is confined to this boundary.
 */
export function sidebarViewHostSpec(spec: SidebarViewSpec): SidebarViewHostSpec {
  return spec as SidebarViewHostSpec;
}

export function renderSidebarViewToolbar(
  spec: SidebarViewSpec,
  ctx: SidebarViewHostRenderContext,
): ReactNode {
  return sidebarViewHostSpec(spec).toolbar?.(ctx) ?? null;
}
