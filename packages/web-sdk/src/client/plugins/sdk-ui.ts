import type { ReactNode } from 'react';
import { isProtectedSurface } from '../../contracts/surfaces.ts';
import type {
  DisplayNodeRenderer,
  DisplayNodeRendererRegistrationOptions,
  DisplayTranslator,
} from '../../display/types.ts';
import { contributeInspectorPanel, type InspectorPanelRegistration } from './inspector-panels.ts';
import { rejectProtectedSurface } from './protected-surfaces.ts';
import type { SdkFactoryContext } from './sdk-build.ts';
import type { ClientPluginSdk } from './sdk-types.ts';
import type { DirijenTheme } from './theme-registry.ts';

export type DisplayApi = ClientPluginSdk['display'];

/** Display translator + node renderer namespace factory. */
export function createDisplayApi(ctx: SdkFactoryContext): DisplayApi {
  const { runtime, displayAdapter, pluginId, gate, track } = ctx;
  return {
    adapter: displayAdapter,
    registerTranslator: <TPayload = unknown>(translator: DisplayTranslator<TPayload>) => {
      if (!gate.requireFeature('display.registerTranslator')) return gate.withheld;
      const sdk = ctx.getSdk();
      const wrapped: DisplayTranslator = {
        ...(translator as DisplayTranslator),
        translate: (input, next) =>
          translator.translate(input as Parameters<DisplayTranslator<TPayload>['translate']>[0], next, sdk),
      };
      return track(displayAdapter.register(wrapped));
    },
    registerNodeRenderer: (
      type: string,
      renderer: DisplayNodeRenderer,
      registrationOptions?: DisplayNodeRendererRegistrationOptions,
    ) => {
      if (!gate.requireFeature('display.registerNodeRenderer')) return gate.withheld;
      return track(
        runtime.display.registerNodeRenderer(type, renderer, {
          ...registrationOptions,
          pluginId: registrationOptions?.pluginId ?? pluginId,
        }),
      );
    },
  };
}

export type UiApi = ClientPluginSdk['ui'];

type ComponentOverrideInput = Parameters<UiApi['registerComponentOverride']>[0];
type SlotItemInput = Omit<Parameters<UiApi['registerSlotItem']>[0], 'id'> & { readonly id?: string };

function createUiRegistrars(ctx: SdkFactoryContext): {
  registerComponentOverrideInternal: (registration: ComponentOverrideInput) => () => void;
  registerSlotItemInternal: (item: SlotItemInput) => () => void;
} {
  const { runtime, pluginId, layer, gate, track } = ctx;
  const registerComponentOverrideInternal = (registration: ComponentOverrideInput): (() => void) => {
    if (!gate.requireFeature('ui.registerComponentOverride')) return gate.withheld;
    const owner = registration.pluginId ?? pluginId;
    if (isProtectedSurface(registration.targetId)) return rejectProtectedSurface(ctx, registration.targetId);
    return track(
      runtime.ui.registerComponentOverride({
        id: runtime.nextId(`${owner}:${registration.targetId}`),
        targetId: registration.targetId,
        mode: registration.mode,
        priority: registration.priority ?? 0,
        pluginId: owner,
        layer,
        sdk: ctx.getSdk(),
        ...(registration.component !== undefined ? { component: registration.component } : {}),
        ...(registration.wrapper !== undefined ? { wrapper: registration.wrapper } : {}),
      }),
    );
  };
  const registerSlotItemInternal = (item: SlotItemInput): (() => void) => {
    if (!gate.requireFeature('ui.registerSlotItem')) return gate.withheld;
    const owner = item.pluginId ?? pluginId;
    const id = item.id ?? runtime.nextId(`${owner}:${item.slotId}`);
    return track(
      runtime.ui.registerSlotItem({
        id,
        slotId: item.slotId,
        order: item.order ?? 0,
        pluginId: owner,
        sdk: ctx.getSdk(),
        ...(item.when !== undefined ? { when: item.when } : {}),
        render: item.render,
      }),
    );
  };
  return { registerComponentOverrideInternal, registerSlotItemInternal };
}

/**
 * Props are typed at the plugin's call site only; the registry stores every
 * override untyped and `<Overridable>` or the surface supplies the real props.
 */
function eraseProps<P extends Record<string, unknown>>(
  component: (props: P) => ReactNode,
): (props: Record<string, unknown>) => ReactNode {
  return component as (props: Record<string, unknown>) => ReactNode;
}

/** UI overrides, slots, wrappers, and inspector panels namespace factory. */
export function createUiApi(ctx: SdkFactoryContext): UiApi {
  const points = ctx.runtime.extensions.points;
  const { registerComponentOverrideInternal, registerSlotItemInternal } = createUiRegistrars(ctx);
  return {
    registerComponentOverride: registerComponentOverrideInternal,
    registerSlotItem: (item) => registerSlotItemInternal(item as SlotItemInput),
    wrap: (targetId, wrapper, opts) =>
      registerComponentOverrideInternal({
        targetId,
        mode: 'wrap',
        wrapper: eraseProps(wrapper),
        ...(opts?.priority !== undefined ? { priority: opts.priority } : {}),
      }),
    replace: (targetId, component, opts) =>
      registerComponentOverrideInternal({
        targetId,
        mode: 'replace',
        component: eraseProps(component),
        ...(opts?.priority !== undefined ? { priority: opts.priority } : {}),
      }),
    disable: (targetId, opts) =>
      registerComponentOverrideInternal({
        targetId,
        mode: 'disable',
        ...(opts?.priority !== undefined ? { priority: opts.priority } : {}),
      }),
    slot: (slotId, item) => registerSlotItemInternal({ ...item, slotId }),
    panel: (registration: Omit<InspectorPanelRegistration, 'pluginId'>) => {
      if (!ctx.gate.requireFeature('ui.panel')) return ctx.gate.withheld;
      return ctx.track(
        contributeInspectorPanel(points.inspectorPanel, {
          ...registration,
          pluginId: ctx.pluginId,
          sdk: ctx.getSdk(),
        }),
      );
    },
  };
}

export type ThemeApi = ClientPluginSdk['theme'];

/** Theme registration + CSS layer injection namespace factory. */
export function createThemeApi(ctx: SdkFactoryContext): ThemeApi {
  const { runtime, pluginId, gate, track } = ctx;
  return {
    registerTheme: (theme: DirijenTheme) => {
      if (!gate.requireFeature('theme.registerTheme')) return gate.withheld;
      return track(runtime.theme.registerTheme(theme));
    },
    injectCssLayer: (css, layerId) => {
      if (!gate.requireFeature('theme.injectCssLayer')) return gate.withheld;
      return track(runtime.theme.injectCssLayer(css, layerId ?? runtime.nextId(`${pluginId}:layer`)));
    },
  };
}
