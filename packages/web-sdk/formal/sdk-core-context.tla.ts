/**
 * DIRECT — exercises `packages/web-sdk/src/client/plugins/context.ts`
 * (`createClientPluginSdk`, `setClientPluginCapabilities`,
 * `getClientPluginCapabilities`, capability gating, layer normalization,
 * display translator wrapping, commands/keybindings/actions/pages/panes/theme/
 * session/thread/transcript extension registration, scoped capability
 * provide/resolve, composer prompt dispatch/attach queue-or-attach, raw wire
 * client/event slices (object-parameterized call plus positional compatibility),
 * capability denial diagnostics, `disposeAll`).
 *
 * State: `lastCase` selects one of 6 SDK scenarios; `caseHolds` records the
 * asynchronously evaluated result (one-time evaluation from the initial state).
 * Each scenario disposes its registrations (`disposeAll`/explicit disposers) and
 * clears composer queues.
 * Bounds: fixed capability presets (all/empty/selected), plugin ids, and one
 * fake wire client/event hub/capability per scenario.
 * Properties: denied capabilities return the withheld no-op disposer and never
 * register; granted capabilities register with pluginId/sdk scoping and
 * disposers remove entries; layer normalization passes kernel/builtin/harness/
 * override and maps unknown layers to user; the grant store falls back for
 * omitted explicit capabilities and its disposers restore the previous set;
 * translators receive the ambient SDK and gated points require capabilities;
 * scoped text buffer/composer attachment capabilities drive prompt/attach
 * behavior and queue when no composer matches; command interception executes
 * once; events/streams/registrations are tracked and `disposeAll` cleans in
 * reverse order, catches failing disposers, and is idempotent.
 * Exclusions: React context hooks (`react-context.ts` separate model), real
 * UI registry rendering (component override/slot registration is exercised via
 * SDK delegate calls without importing UI components), HTTP/SSE I/O (fake
 * client), browser Selector/DOM.
 */

import { createClientPluginSdk } from '../src/client/plugins/context.ts';
import { type ClientRuntime, createClientRuntime } from '../src/client/plugins/runtime.ts';
import {
  ComposerAttachmentCapabilityToken,
  type ScopeSnapshot,
  TextBufferCapabilityToken,
} from '../src/client/plugins/scope-tree.ts';
import type { StreamItem } from '../src/contracts/api.ts';
import { promptReferenceKindExtensionPoint } from '../src/contracts/prompt-reference-kinds.ts';
import { createDisplayAdapter } from '../src/display/registry.ts';
import type { PluginCapability } from '../src/plugins/manifest.ts';

type CaseId =
  | 'capability_gating'
  | 'layer_and_grants'
  | 'display_commands_pages'
  | 'composer_scopes_attach'
  | 'thread_sessions_theme_extensions'
  | 'client_api_dispose';

Date.now = () => 0;

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const ALL_CAPS: readonly PluginCapability[] = [
  'display:translate',
  'ui:slots',
  'ui:override',
  'ui:pages',
  'ui:contribute',
  'composer:providers',
  'theme:register',
  'commands:register',
  'storage:kv',
  'wire:routes',
  'events:publish',
];

const fakeUploaded = () => ({
  id: 'att-1',
  name: 'shot.png',
  mediaType: 'image/png',
  size: 3,
  uri: '/u',
  previewUrl: '/p',
});

const fakeDisplayTranslator = (seen: { sdk?: unknown }) =>
  ({
    id: 't:translator',
    pluginId: 'p-allowed',
    domains: ['plugin.custom'],
    translate: (input: { id: string }, _next: () => null, sdk?: unknown) => {
      seen.sdk = sdk;
      return { id: input.id, sourcePluginId: 'p-allowed', body: { type: 'text', text: 'ok' } };
    },
  }) as never;

const makeTextBuffer = () => {
  const log: string[] = [];
  return {
    log,
    buffer: {
      getSnapshot: () => ({ text: '', selectionStart: 0, selectionEnd: 0 }),
      replace: (text: string) => log.push(`replace:${text}`),
      insertAtCursor: (text: string) => log.push(`insert:${text}`),
      append: (text: string) => log.push(`append:${text}`),
      submit: (options?: { readonly onBusy?: 'queue' | 'steer' }) =>
        log.push(`submit:${options?.onBusy ?? 'default'}`),
      focus: () => log.push('focus'),
    },
  };
};

const makeComposerCap = () => {
  const log: string[] = [];
  const capability = {
    sessionId: 's1',
    uploadAttachment: async (input: { readonly name: string }) => {
      log.push(`upload:${input.name}`);
      return fakeUploaded();
    },
    addUploadedAttachment: () => {
      log.push('addUploaded');
      return true;
    },
    addPromptReference: () => {
      log.push('addPromptReference');
      return true;
    },
    appendContext: (text: string) => {
      log.push(`append:${text}`);
      return true;
    },
    removeUploadedAttachment: async (id: string) => {
      log.push(`remove:${id}`);
    },
  };
  return { log, capability: capability as never };
};

const makeClient = () => {
  let closes = 0;
  let binaryCalls = 0;
  const calls: Array<{ method: string; path: string; body: unknown; asText: boolean | undefined }> = [];
  const streams: unknown[] = [];
  const stream = {
    close: () => {
      closes += 1;
    },
    lastSeq: 0,
    closed: false,
  };
  const client = {
    sessions: () => undefined,
    workspaces: () => undefined,
    panes: () => undefined,
    call: async (request: { method: string; path: string; body?: unknown; asText?: boolean }) => {
      calls.push({
        method: request.method,
        path: request.path,
        body: request.body,
        asText: request.asText,
      });
      return { ok: true };
    },
    openSseStream: (opts: unknown) => {
      streams.push(opts);
      return stream;
    },
    openBinaryStream: async () => {
      binaryCalls += 1;
      return {} as Response;
    },
  };
  return {
    client,
    calls,
    streams,
    stream,
    get closes() {
      return closes;
    },
    get binaryCalls() {
      return binaryCalls;
    },
  };
};

const makeHub = () => {
  const listeners = new Set<(item: StreamItem) => void>();
  return {
    listeners,
    hub: {
      subscribe: (listener: (item: StreamItem) => void) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    },
    emit: (item: StreamItem) => {
      for (const listener of listeners) listener(item);
    },
  };
};

const evaluateWithRuntime = async (id: CaseId, runtime: ClientRuntime): Promise<boolean> => {
  const points = runtime.extensions.points;
  const inspectorPanels = () => points.inspectorPanel.resolved().map((entry) => entry.spec);
  const threadFolders = () => points.threadEventFolder.resolved().map((entry) => entry.spec);
  if (id === 'capability_gating') {
    const adapter = createDisplayAdapter();
    const denied = createClientPluginSdk({
      runtime,
      displayAdapter: adapter,
      pluginId: 'p-denied',
      capabilities: [],
    });
    const withheld = denied.commands.register({ id: 't:cmd', title: 'C', handler: () => undefined });
    const withheld2 = denied.actions.contribute({
      id: 't:act',
      location: 'toolbar',
      commandId: 't:cmd',
    });
    const deniedChecks =
      withheld === withheld2 &&
      denied.ui.registerComponentOverride({ targetId: 't', mode: 'disable' }) === withheld &&
      denied.ui.wrap('t', (() => null) as never) === withheld &&
      denied.ui.replace('t', (() => null) as never) === withheld &&
      denied.ui.disable('t') === withheld &&
      denied.ui.slot('s', { render: () => null }) === withheld &&
      denied.ui.panel({
        id: 'p',
        title: 'P',
        description: '',
        renderIcon: () => null,
        renderBody: () => null,
      } as never) === withheld &&
      denied.commands.intercept('c', (() => undefined) as never) === withheld &&
      denied.keybindings.register({ id: 'k', commandId: 'c', chord: 'K' } as never) === withheld &&
      denied.composer.interceptSubmit((() => undefined) as never) === withheld &&
      denied.composer.loadPrompt('hello') === false &&
      denied.theme.registerTheme({ id: 't:theme', name: 'T' }) === withheld &&
      denied.theme.injectCssLayer('.x{}', 't-layer') === withheld &&
      denied.transcript.registerChangeExtractor({ id: 't:ext', extract: () => [] }) === withheld &&
      denied.sessions.extendFilter(() => true) === withheld &&
      denied.sessions.extendSort(() => 0) === withheld &&
      denied.thread.addEventFolder(() => undefined) === withheld &&
      denied.pages.register({ id: 't:page', path: 'p', render: () => null } as never) === withheld &&
      denied.panes?.registerTemplate({ id: 't:pane', label: 'P', render: () => null } as never) ===
        withheld &&
      denied.scopes.provide(TextBufferCapabilityToken, {}, makeTextBuffer().buffer) === withheld &&
      denied.extensions.contribute('ui.page', { id: 't:x', spec: {} } as never) === withheld &&
      denied.display.registerTranslator(fakeDisplayTranslator({})) === withheld &&
      denied.store === runtime.hostStore;
    let attachDenied = false;
    try {
      await denied.composer.attachArtifact({
        blob: {} as Blob,
        fileName: 'x',
        scope: { surface: 'composer' },
      });
    } catch (error) {
      attachDenied =
        error instanceof Error && error.message.includes("Plugin lacks the 'composer:providers' capability");
    }
    const noRegistrations =
      runtime.commands.get('t:cmd') === undefined &&
      adapter.translators.length === 0 &&
      runtime.theme.getRegisteredThemes().filter((theme) => theme.id === 't:theme').length === 0 &&
      runtime.theme.getInjectedCssLayers().has('t-layer') === false;
    return deniedChecks && attachDenied && noRegistrations;
  }
  if (id === 'layer_and_grants') {
    const adapter = createDisplayAdapter();
    const restore1 = runtime.capabilities.set('p-store', ['commands:register']);
    const sdk1 = createClientPluginSdk({ runtime, displayAdapter: adapter, pluginId: 'p-store' });
    const commandsAllowed = sdk1.commands.register({ id: 't:cmd1', title: 'C', handler: () => undefined });
    const actionsDenied1 = sdk1.actions.contribute({
      id: 't:act1',
      location: 'toolbar',
      commandId: 't:cmd1',
    });
    const themeDenied1 = sdk1.theme.registerTheme({ id: 't:theme-denied', name: 'D' });
    const restore2 = runtime.capabilities.set('p-store', ['theme:register']);
    const sdk2 = createClientPluginSdk({ runtime, displayAdapter: adapter, pluginId: 'p-store' });
    const commandsDenied2 = sdk2.commands.register({ id: 't:cmd2', title: 'C', handler: () => undefined });
    const keyDenied2 = sdk2.keybindings.register({
      id: 't:key2',
      commandId: 't:cmd2',
      chord: 'Mod+K',
    } as never);
    const themeAllowed2 = sdk2.theme.registerTheme({ id: 't:theme-allowed2', name: 'T' });
    restore2();
    const grantedBeforeRestore = [...(runtime.capabilities.get('p-store') ?? [])].join(',');
    const sdk3 = createClientPluginSdk({ runtime, displayAdapter: adapter, pluginId: 'p-store' });
    const commandsRestored = sdk3.commands.register({ id: 't:cmd3', title: 'C', handler: () => undefined });
    const actionsDenied3 = sdk3.actions.contribute({
      id: 't:act3',
      location: 'toolbar',
      commandId: 't:cmd3',
    });
    restore1();
    const afterRestore = runtime.capabilities.get('p-store');
    const sdk4 = createClientPluginSdk({ runtime, displayAdapter: adapter, pluginId: 'p-store' });
    const unrestricted = sdk4.commands.register({ id: 't:cmd4', title: 'C', handler: () => undefined });
    const undefinedCaps = runtime.capabilities.get(undefined);

    const builtinSdk = createClientPluginSdk({
      runtime,
      displayAdapter: adapter,
      pluginId: 'p-layer',
      layer: 'builtin',
      capabilities: ALL_CAPS,
    });
    const dBuiltin = builtinSdk.transcript.registerChangeExtractor({
      id: 't:ext-builtin',
      extract: () => [],
    });
    const layerBuiltin = points.changeExtractor
      .resolved()
      .find((entry) => entry.id === 't:ext-builtin')?.layer;
    dBuiltin();
    const weirdSdk = createClientPluginSdk({
      runtime,
      displayAdapter: adapter,
      pluginId: 'p-weird',
      layer: 'weird-layer',
      capabilities: ALL_CAPS,
    });
    const dWeird = weirdSdk.transcript.registerChangeExtractor({
      id: 't:ext-weird',
      extract: () => [],
    });
    const layerWeird = points.changeExtractor.resolved().find((entry) => entry.id === 't:ext-weird')?.layer;
    dWeird();
    const overrideSdk = createClientPluginSdk({
      runtime,
      displayAdapter: adapter,
      pluginId: 'p-override',
      layer: 'override',
      capabilities: ALL_CAPS,
    });
    const dOverride = overrideSdk.transcript.registerChangeExtractor({
      id: 't:ext-override',
      extract: () => [],
    });
    const layerOverride = points.changeExtractor
      .resolved()
      .find((entry) => entry.id === 't:ext-override')?.layer;
    dOverride();
    sdk1.disposeAll();
    sdk2.disposeAll();
    sdk3.disposeAll();
    sdk4.disposeAll();
    builtinSdk.disposeAll();
    weirdSdk.disposeAll();
    overrideSdk.disposeAll();
    runtime.changeExtractors.clear();
    return (
      actionsDenied1 === themeDenied1 &&
      commandsAllowed !== actionsDenied1 &&
      commandsDenied2 === keyDenied2 &&
      themeAllowed2 !== commandsDenied2 &&
      grantedBeforeRestore === 'commands:register' &&
      commandsRestored !== actionsDenied3 &&
      afterRestore === undefined &&
      unrestricted !== actionsDenied1 &&
      undefinedCaps === undefined &&
      layerBuiltin === 'builtin' &&
      layerWeird === 'user' &&
      layerOverride === 'override' &&
      runtime.commands.get('t:cmd1') === undefined &&
      runtime.commands.get('t:cmd4') === undefined &&
      points.action.resolved().filter((entry) => entry.id.startsWith('t:act')).length === 0 &&
      points.theme.resolved().filter((entry) => entry.id === 't:theme-denied').length === 0 &&
      points.theme.resolved().filter((entry) => entry.id === 't:theme-allowed2').length === 0
    );
  }
  if (id === 'display_commands_pages') {
    const adapter = createDisplayAdapter();
    const seen: { sdk?: unknown } = {};
    const client = makeClient();
    const hub = makeHub();
    const sdk = createClientPluginSdk({
      runtime,
      displayAdapter: adapter,
      pluginId: 'p-allowed',
      layer: 'builtin',
      capabilities: ALL_CAPS,
      client: client.client as never,
      events: hub.hub,
    });
    const dTranslator = sdk.display.registerTranslator(fakeDisplayTranslator(seen));
    const unit = adapter.translate({
      id: 'u1',
      domain: 'plugin.custom',
      kind: 'card',
      surface: 'transcript',
      payload: null,
      context: { compact: false },
    } as never);
    dTranslator();
    const afterTranslator = adapter.translators.length;

    const dCmd = sdk.commands.register(
      { id: 't:cmd', title: 'C', handler: () => 'handled' },
      { priority: 5, order: 1 },
    );
    const registered = runtime.commands.get('t:cmd');
    const listed = sdk.commands.list().some((definition) => definition.id === 't:cmd');
    const dIntercept = sdk.commands.intercept('t:cmd', async () => 'intercepted', { priority: 10 });
    const executed = await sdk.commands.execute('t:cmd');
    dIntercept();
    const afterUnintercept = await sdk.commands.execute('t:cmd');
    const dKey = sdk.keybindings.register({ id: 't:key', commandId: 't:cmd', chord: 'Mod+K' } as never);
    const dAction = sdk.actions.contribute(
      { id: 't:act', location: 'toolbar', commandId: 't:cmd', order: 3 },
      { priority: 1 },
    );
    const actionsVisible = runtime.actions
      .list('toolbar', {}, sdk.store.getState())
      .some((entry) => entry.id === 't:act');
    sdk.pages.register({ id: 't:page', path: 'p', render: () => null } as never, { order: 7, priority: 3 });
    const pageEntry = points.overlayPage.resolved().find((entry) => entry.id === 't:page');
    const dPanel = sdk.ui.panel({
      id: 't:panel',
      title: 'P',
      description: '',
      renderIcon: () => null,
      renderBody: () => null,
    } as never);
    const panelEntry = inspectorPanels().find((panel) => panel.id === 't:panel');
    const dSlot = sdk.ui.slot('t:slot', { render: () => null } as never);
    const dOverride = sdk.ui.wrap('t:target', (() => null) as never);
    const dTheme = sdk.theme.registerTheme({ id: 't:theme', name: 'T' });
    const dCss = sdk.theme.injectCssLayer('.x{}', 't-layer');
    const cssPresent = runtime.theme.getInjectedCssLayers().get('t-layer');
    sdk.disposeAll();
    return (
      unit !== null &&
      (seen.sdk as { pluginId?: string } | undefined)?.pluginId === 'p-allowed' &&
      afterTranslator === 0 &&
      registered?.title === 'C' &&
      listed &&
      executed === 'intercepted' &&
      afterUnintercept === 'handled' &&
      actionsVisible &&
      pageEntry?.pluginId === 'p-allowed' &&
      pageEntry.order === 7 &&
      pageEntry.priority === 3 &&
      (pageEntry.sdk as unknown) === sdk &&
      panelEntry !== undefined &&
      panelEntry.pluginId === 'p-allowed' &&
      cssPresent === '@layer dirijen-plugins {\n.x{}\n}' &&
      runtime.commands.get('t:cmd') === undefined &&
      points.overlayPage.resolved().filter((entry) => entry.id === 't:page').length === 0 &&
      inspectorPanels().filter((panel) => panel.id === 't:panel').length === 0 &&
      runtime.theme.getInjectedCssLayers().has('t-layer') === false &&
      runtime.theme.getRegisteredThemes().filter((theme) => theme.id === 't:theme').length === 0 &&
      points.command.resolved().filter((entry) => entry.id === 't:cmd').length === 0 &&
      points.inspectorPanel.resolved().filter((entry) => entry.id === 't:panel').length === 0 &&
      selectorUsed(dSlot, dOverride, dKey, dAction, dPanel, dCmd, dTheme, dCss)
    );
  }
  if (id === 'composer_scopes_attach') {
    const adapter = createDisplayAdapter();
    const sdk = createClientPluginSdk({
      runtime,
      displayAdapter: adapter,
      pluginId: 'p-composer',
      capabilities: ALL_CAPS,
    });
    const text = makeTextBuffer();
    const scope: ScopeSnapshot = { surface: 'composer' };
    const dProvide = sdk.scopes.provide(TextBufferCapabilityToken, scope, text.buffer as never);
    const resolved = sdk.scopes.resolve(TextBufferCapabilityToken, scope);
    const replaceOk = sdk.composer.loadPrompt('hello', { scope, mode: 'replace' });
    const appendOk = sdk.composer.loadPrompt('world', { scope, mode: 'append' });
    const sendOk = sdk.composer.loadPrompt('send', { scope, mode: 'send', onBusy: 'steer' });
    const emptyOk = sdk.composer.loadPrompt('   ', { scope, mode: 'replace' });
    dProvide();
    const afterUnprovide = sdk.scopes.resolve(TextBufferCapabilityToken, scope);
    const dispatched: Array<{ text: string; mode: string }> = [];
    const unsubDispatch = runtime.composer.subscribePromptDispatch((request) => {
      dispatched.push({ text: request.text, mode: request.mode });
    });
    const fallbackOk = sdk.composer.loadPrompt('fallback', { mode: 'append' });
    unsubDispatch();
    const afterUnsubDispatch = sdk.composer.loadPrompt('fallback', { mode: 'append' });

    const composerCap = makeComposerCap();
    const dCap = sdk.scopes.provide(ComposerAttachmentCapabilityToken, scope, composerCap.capability);
    const attachResolved = sdk.scopes.resolve(ComposerAttachmentCapabilityToken, scope);
    const attached = await sdk.composer.attachArtifact({
      blob: {} as Blob,
      fileName: 'shot.png',
      scope,
      buildReference: () => ({
        id: 'r1',
        kind: 'annotation',
        name: 'n',
        detail: 'd',
        token: '@n',
        path: 'p',
        serialized: 'S',
      }),
    });
    dCap();

    const noCapSdk = createClientPluginSdk({
      runtime,
      displayAdapter: createDisplayAdapter(),
      pluginId: 'p-queue',
      capabilities: ALL_CAPS,
    });
    const queued = await noCapSdk.composer.attachArtifact({
      blob: {} as Blob,
      fileName: 'queued.png',
      scope,
    });
    const queuedCount = runtime.composer.count(Date.now());
    runtime.composer.clear();
    sdk.composer.interceptSubmit(() => undefined, { priority: 5, id: 't:int' });
    const interceptPresent = points.composerInterceptor.resolved().some((entry) => entry.id === 't:int');
    sdk.disposeAll();
    noCapSdk.disposeAll();
    return (
      resolved === (text.buffer as unknown) &&
      replaceOk &&
      appendOk &&
      sendOk &&
      emptyOk === false &&
      afterUnprovide === undefined &&
      fallbackOk === true &&
      afterUnsubDispatch === false &&
      dispatched.length === 1 &&
      dispatched[0]?.text === 'fallback' &&
      dispatched[0]?.mode === 'append' &&
      attachResolved === (composerCap.capability as unknown) &&
      attached.status === 'attached' &&
      attached.uploaded.id === 'att-1' &&
      composerCap.log.join(',').includes('upload:shot.png') &&
      composerCap.log.includes('addUploaded') &&
      composerCap.log.includes('addPromptReference') &&
      queued.status === 'queued' &&
      queued.queuedId.startsWith('composer-artifact-') &&
      queuedCount === 1 &&
      interceptPresent &&
      points.composerInterceptor.resolved().filter((entry) => entry.id === 't:int').length === 0 &&
      text.log.join(',') === 'replace:hello,focus,append:world,focus,replace:send,submit:steer' &&
      afterUnsubDispatchOK(text.log)
    );
  }
  if (id === 'thread_sessions_theme_extensions') {
    const adapter = createDisplayAdapter();
    const sdk = createClientPluginSdk({
      runtime,
      displayAdapter: adapter,
      pluginId: 'p-ext',
      layer: 'builtin',
      capabilities: ALL_CAPS,
    });
    const dFolderFn = sdk.thread.addEventFolder((state: unknown) => state);
    const fnEntry = points.threadEventFolder.resolved().find((entry) => entry.id.startsWith('p-ext:folder'));
    const dFolderObj = sdk.thread.addEventFolder({
      id: 't:folder',
      initial: 3,
      reduce: (state: number) => state + 1,
    });
    const folderList = threadFolders()
      .filter((folder) => folder.id === 't:folder' || folder.id.startsWith('p-ext:folder'))
      .map((folder) => folder.id);
    const dFilter = sdk.sessions.extendFilter(() => true, { id: 't:filter' });
    const dSort = sdk.sessions.extendSort(() => 0, { id: 't:sort' });
    const filters = runtime.sessionExtensions.filters().filter((entry) => entry.id === 't:filter');
    const sorts = runtime.sessionExtensions.sorts().filter((entry) => entry.id === 't:sort');
    const dExtractor = sdk.transcript.registerChangeExtractor(
      { id: 't:ext', priority: 9, extract: () => [] },
      { priority: 7 },
    );
    const extractorEntry = points.changeExtractor.resolved().find((entry) => entry.id === 't:ext');
    const dTemplate = sdk.panes?.registerTemplate(
      { id: 't:pane', label: 'Pane', render: () => null } as never,
      { order: 4 },
    );
    const templateEntry = points.paneTemplate.resolved().find((entry) => entry.id === 't:pane');
    const dTheme = sdk.theme.registerTheme({ id: 't:theme', name: 'Theme' });
    const dCss = sdk.theme.injectCssLayer('.p{}', 't-layer');
    const missingString = runtime.extensions.getPoint('no-such-point');
    const missingContribute = sdk.extensions.contribute('no-such-point', { id: 't:none', spec: {} } as never);
    // R31: non-runtime/shared points are rejected by `sdk.extensions.contribute`.
    const sharedRejected = sdk.extensions.contribute(promptReferenceKindExtensionPoint, {
      id: 't:kind',
      spec: { kind: 't-kind', label: 'T' } as never,
    } as never);
    const sharedEntryAbsent =
      promptReferenceKindExtensionPoint.resolved().filter((entry: { id: string }) => entry.id === 't:kind')
        .length === 0;
    const dRuntimeExt = sdk.extensions.contribute(points.coordinationEventFormatter, {
      id: 't:ext-point',
      spec: { format: () => null } as never,
    } as never);
    const runtimeExtEntry = points.coordinationEventFormatter
      .resolved()
      .find((entry: { id: string }) => entry.id === 't:ext-point');
    const dPaged = sdk.pages.register({ id: 't:page2', path: 'p2', render: () => null } as never, {
      order: 1,
    });
    sdk.disposeAll();
    runtime.changeExtractors.clear();
    return (
      dFolderFn !== missingContribute &&
      fnEntry !== undefined &&
      fnEntry.pluginId === 'p-ext' &&
      fnEntry.layer === 'user' &&
      dFolderObj !== dFolderFn &&
      folderList.includes('t:folder') &&
      folderList.some((folder) => folder.startsWith('p-ext:folder')) &&
      dFilter !== missingContribute &&
      filters.length === 1 &&
      filters[0]?.pluginId === 'p-ext' &&
      dSort !== missingContribute &&
      sorts.length === 1 &&
      sorts[0]?.pluginId === 'p-ext' &&
      dExtractor !== missingContribute &&
      extractorEntry?.pluginId === 'p-ext' &&
      extractorEntry.layer === 'builtin' &&
      extractorEntry.priority === 7 &&
      dTemplate !== undefined &&
      dTemplate !== missingContribute &&
      templateEntry?.pluginId === 'p-ext' &&
      templateEntry.order === 4 &&
      dTheme !== missingContribute &&
      dCss !== missingContribute &&
      missingString === undefined &&
      missingContribute !== undefined &&
      sharedRejected === missingContribute &&
      sharedEntryAbsent &&
      dRuntimeExt !== missingContribute &&
      runtimeExtEntry !== undefined &&
      runtimeExtEntry.pluginId === 'p-ext' &&
      (runtimeExtEntry.sdk as unknown) === sdk &&
      dPaged !== missingContribute &&
      threadFolders().filter((folder) => folder.id === 't:folder').length === 0 &&
      points.threadEventFolder.resolved().filter((entry) => entry.id.startsWith('p-ext:folder')).length ===
        0 &&
      points.sessionFilter.resolved().filter((entry) => entry.id === 't:filter').length === 0 &&
      points.sessionSort.resolved().filter((entry) => entry.id === 't:sort').length === 0 &&
      points.paneTemplate.resolved().filter((entry) => entry.id === 't:pane').length === 0 &&
      points.theme.resolved().filter((entry) => entry.id === 't:theme').length === 0 &&
      runtime.theme.getInjectedCssLayers().has('t-layer') === false &&
      points.coordinationEventFormatter
        .resolved()
        .filter((entry: { id: string }) => entry.id === 't:ext-point').length === 0 &&
      points.overlayPage.resolved().filter((entry) => entry.id === 't:page2').length === 0
    );
  }
  if (id === 'client_api_dispose') {
    const adapter = createDisplayAdapter();
    const client = makeClient();
    const hub = makeHub();
    let hubUnsubscribed = 0;
    const failingHub = {
      subscribe: (listener: (item: StreamItem) => void): (() => void) => {
        hub.listeners.add(listener);
        return (): void => {
          hubUnsubscribed += 1;
          throw new Error('dispose boom');
        };
      },
    };
    const sdk = createClientPluginSdk({
      runtime,
      displayAdapter: adapter,
      pluginId: 'p-wire',
      capabilities: ALL_CAPS,
      client: client.client as never,
      events: failingHub,
    });
    const slices = sdk.client;
    const frozen =
      slices !== undefined &&
      Object.isFrozen(slices) &&
      Object.isFrozen(slices.sessions) &&
      Object.isFrozen(slices.workspaces) &&
      Object.isFrozen(slices.panes);
    const slicesEqual =
      typeof (slices?.sessions as { readonly sessions?: unknown } | undefined)?.sessions === 'function' &&
      typeof (slices?.workspaces as { readonly workspaces?: unknown } | undefined)?.workspaces ===
        'function' &&
      typeof (slices?.panes as { readonly panes?: unknown } | undefined)?.panes === 'function' &&
      (slices?.sessions as { readonly call?: unknown } | undefined)?.call === undefined &&
      (slices?.sessions as { readonly createWorkspace?: unknown } | undefined)?.createWorkspace ===
        undefined &&
      (slices?.attachments as { readonly uploadAttachment?: unknown } | undefined)?.uploadAttachment ===
        undefined;
    const callResult = await sdk.api?.call<{ ok: boolean }>({ method: 'GET', path: '/api/x' });
    const legacyCallResult = await sdk.api?.call<{ ok: boolean }>('GET', '/api/legacy');
    const stream = sdk.api?.openSseStream<unknown>({} as never);
    const binaryResponse = await sdk.api?.openStream?.('/api/blob');
    const subscribed = sdk.events?.subscribe(() => undefined);
    hub.emit({ type: 'x' } as never);

    const hub2 = makeHub();
    const sdkNoSlices = createClientPluginSdk({
      runtime,
      displayAdapter: adapter,
      pluginId: 'p-raw',
      capabilities: ALL_CAPS,
      client: {
        call: async () => undefined,
        openSseStream: () => ({
          close: () => undefined,
          lastSeq: 0,
          closed: false,
        }),
      } as never,
      events: hub2.hub,
    });
    const noSlices = sdkNoSlices.client === undefined;
    const noStream = sdkNoSlices.api?.openStream === undefined;
    const rawCallOk = (await sdkNoSlices.api?.call({ method: 'GET', path: '/raw' })) === undefined;
    const dTheme = sdk.theme.registerTheme({ id: 't:theme-dispose', name: 'T' });
    const dPage = sdk.pages.register({ id: 't:page-dispose', path: 'p', render: () => null } as never, {
      order: 1,
    });
    sdk.disposeAll();
    const afterDispose =
      runtime.theme.getRegisteredThemes().filter((theme) => theme.id === 't:theme-dispose').length === 0 &&
      points.overlayPage.resolved().filter((entry) => entry.id === 't:page-dispose').length === 0;
    sdk.disposeAll();
    sdkNoSlices.disposeAll();
    return (
      frozen &&
      slicesEqual &&
      callResult?.ok === true &&
      legacyCallResult?.ok === true &&
      client.calls[0]?.method === 'GET' &&
      client.calls[0]?.path === '/api/x' &&
      client.calls[1]?.path === '/api/legacy' &&
      client.streams.length === 1 &&
      stream !== undefined &&
      client.closes === 1 &&
      binaryResponse !== undefined &&
      client.binaryCalls === 1 &&
      hubUnsubscribed === 1 &&
      subscribed !== undefined &&
      noSlices &&
      noStream &&
      rawCallOk &&
      dTheme !== undefined &&
      dPage !== undefined &&
      afterDispose
    );
  }
  return false;
};

const selectorUsed = (...values: unknown[]): boolean => values.every((value) => typeof value === 'function');

const afterUnsubDispatchOK = (log: string[]): boolean => log[log.length - 1] === 'submit:steer';

const evaluate = async (id: CaseId): Promise<boolean> => {
  const runtime = createClientRuntime();
  try {
    return await evaluateWithRuntime(id, runtime);
  } finally {
    runtime.dispose();
  }
};

export const checkContextCase = async (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const contextCasesHold = () => lastCase === 'none' || caseHolds;

// Two runtimes with separate SDKs/grants/settings/points never share state.
const runtimeA = createClientRuntime();
const runtimeB = createClientRuntime();
const adapterA = createDisplayAdapter();
const adapterB = createDisplayAdapter();
const sdkA = createClientPluginSdk({
  runtime: runtimeA,
  displayAdapter: adapterA,
  pluginId: 'p-iso',
  capabilities: ALL_CAPS,
});
const sdkB = createClientPluginSdk({
  runtime: runtimeB,
  displayAdapter: adapterB,
  pluginId: 'p-iso',
  capabilities: ALL_CAPS,
});
runtimeA.capabilities.set('p-iso', ['commands:register']);
const disposeA = sdkA.commands.register({ id: 't:iso', title: 'Iso', handler: () => 'a' });
const isolationSnapshot = {
  commandHidden: sdkB.commands.list().every((command) => command.id !== 't:iso'),
  commandVisible: sdkA.commands.list().some((command) => command.id === 't:iso'),
  grantHidden: runtimeB.capabilities.get('p-iso') === undefined,
  grantVisible: runtimeA.capabilities.get('p-iso')?.has('commands:register') === true,
  storeSeparate: sdkA.store !== sdkB.store,
};
disposeA();
sdkA.disposeAll();
sdkB.disposeAll();
runtimeA.dispose();
runtimeB.dispose();

export const contextRuntimeIsolationHolds = () =>
  isolationSnapshot.commandHidden &&
  isolationSnapshot.commandVisible &&
  isolationSnapshot.grantHidden &&
  isolationSnapshot.grantVisible &&
  isolationSnapshot.storeSeparate;
