import type { PaneTemplateSpec } from '../../contracts/api.ts';
import type { ExtensionContributionInput, ExtensionPoint } from '../../shared/extension-registry.ts';
import type { OverlayPageSpec } from './extension-points.ts';
import { isLegacyExtensionPoint } from './legacy-point.ts';
import { contributePaneTemplate } from './pane-templates.ts';
import type { SdkFactoryContext } from './sdk-build.ts';
import type { ClientPluginSdk } from './sdk-types.ts';
import type { SessionFilterExtension, SessionSortExtension } from './session-ext.ts';

export type SessionsApi = ClientPluginSdk['sessions'];

/** Session list filter/sort extension namespace factory. */
export function createSessionsApi(ctx: SdkFactoryContext): SessionsApi {
  const { runtime, pluginId, gate, track } = ctx;
  return {
    extendFilter: (filter: SessionFilterExtension, opts?: { readonly id?: string }) => {
      if (!gate.requireFeature('sessions.extendFilter')) return gate.withheld;
      return track(
        runtime.sessionExtensions.registerFilter({
          id: opts?.id ?? runtime.nextId(`${pluginId}:filter`),
          pluginId,
          filter,
        }),
      );
    },
    extendSort: (sort: SessionSortExtension, opts?: { readonly id?: string }) => {
      if (!gate.requireFeature('sessions.extendSort')) return gate.withheld;
      return track(
        runtime.sessionExtensions.registerSort({
          id: opts?.id ?? runtime.nextId(`${pluginId}:sort`),
          pluginId,
          sort,
        }),
      );
    },
  };
}

export type TranscriptApi = ClientPluginSdk['transcript'];

/** Transcript change-extractor namespace factory. */
export function createTranscriptApi(ctx: SdkFactoryContext): TranscriptApi {
  const { runtime, pluginId, layer, gate, track } = ctx;
  return {
    registerChangeExtractor: (extractor, opts) => {
      if (!gate.requireFeature('transcript.registerChangeExtractor')) return gate.withheld;
      return track(
        runtime.changeExtractors.register(
          {
            ...extractor,
            id: opts?.id ?? extractor.id ?? runtime.nextId(`${pluginId}:extractor`),
            ...(opts?.priority !== undefined ? { priority: opts.priority } : {}),
          },
          { pluginId, layer },
        ),
      );
    },
    registerToolRenderer: (spec, opts) => {
      if (!gate.requireFeature('transcript.registerToolRenderer')) return gate.withheld;
      return track(
        runtime.toolRenderers.register(
          {
            ...spec,
            id: opts?.id ?? spec.id ?? runtime.nextId(`${pluginId}:tool-renderer`),
            ...(opts?.priority !== undefined ? { priority: opts.priority } : {}),
          },
          { pluginId, layer },
        ),
      );
    },
  };
}

export type PanesApi = NonNullable<ClientPluginSdk['panes']>;

/** Custom pane-template namespace factory. */
export function createPanesApi(ctx: SdkFactoryContext): PanesApi {
  const { runtime, pluginId, gate, track } = ctx;
  const point = runtime.extensions.points.paneTemplate;
  return {
    registerTemplate: (spec: PaneTemplateSpec, opts?: { readonly order?: number }) => {
      if (!gate.requireFeature('panes.registerTemplate')) return gate.withheld;
      return track(
        contributePaneTemplate(point, {
          ...spec,
          pluginId,
          ...(opts?.order !== undefined ? { order: opts.order } : {}),
        }),
      );
    },
  };
}

export type PagesApi = ClientPluginSdk['pages'];

/** Overlay page registration namespace factory. */
export function createPagesApi(ctx: SdkFactoryContext): PagesApi {
  const { runtime, pluginId, gate, track } = ctx;
  const point = runtime.extensions.points.overlayPage;
  return {
    register: (spec: OverlayPageSpec, opts?: { readonly order?: number; readonly priority?: number }) => {
      if (!gate.requireFeature('pages.register')) return gate.withheld;
      return track(
        point.contribute({
          id: spec.id,
          pluginId,
          sdk: ctx.getSdk(),
          priority: opts?.priority ?? 0,
          order: opts?.order ?? 100,
          spec,
        }),
      );
    },
  };
}

export type ExtensionsApi = ClientPluginSdk['extensions'];

/** Generic typed extension-point contribution namespace factory. */
export function createExtensionsApi(ctx: SdkFactoryContext): ExtensionsApi {
  const { runtime, pluginId, gate, track } = ctx;
  return {
    contribute: <TSpec, TContext = unknown>(
      pointOrId: ExtensionPoint<TSpec, TContext> | string,
      input: Omit<ExtensionContributionInput<TSpec, TContext>, 'pluginId' | 'sdk'>,
    ) => {
      let point: ExtensionPoint<TSpec, TContext> | undefined;
      if (typeof pointOrId === 'string') {
        point = runtime.extensions.getPoint<TSpec, TContext>(pointOrId);
      } else if (isLegacyExtensionPoint(pointOrId)) {
        point = runtime.extensions.getPoint<TSpec, TContext>(pointOrId.descriptor.id) ?? pointOrId;
      } else {
        point = pointOrId;
      }
      if (!point) {
        gate.deny('extensions.contribute', 'unknown_extension_point', []);
        return gate.withheld;
      }
      const capReq = point.descriptor.capability;
      if (capReq !== undefined) {
        const list = Array.isArray(capReq) ? capReq : [capReq];
        if (!gate.requireCapabilities('extensions.contribute', list)) return gate.withheld;
      }
      return track(
        point.contribute({
          ...(input as ExtensionContributionInput<TSpec, TContext>),
          pluginId,
          sdk: ctx.getSdk(),
        } satisfies ExtensionContributionInput<TSpec, TContext>),
      );
    },
  };
}
