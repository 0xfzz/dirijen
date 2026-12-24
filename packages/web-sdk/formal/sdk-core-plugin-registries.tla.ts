/**
 * DIRECT — exercises the client plugin registry/helper modules under
 * `packages/web-sdk/src/client/plugins/`: `actions.ts`,
 * `change-extractors.ts`, `composer-attachments.ts`, `composer-intercept.ts`,
 * `host-store.ts`, `inspector-panels.ts`, `launcher.ts`, `pane-templates.ts`,
 * `session-ext.ts`, `theme-registry.ts`, and `thread-events.ts`.
 *
 * State: `lastCase` selects one of 11 registry scenarios; `caseHolds` records
 * the asynchronously evaluated result (one-time evaluation from the initial
 * state). Each scenario disposes/resets its own registrations.
 * Bounds: fixed ids/priorities/orders/capacities; two registrations per
 * registry; no locale-equal tie keys (distinct order/priority/seq break ties).
 * Properties: action location filter + throwing `when` exclusion + order;
 * extractor priority/replacement/disposer/idempotence/subscription; pending
 * artifact TTL/FIFO/discard/take/subscription and attach rollback on composer
 * failures; interceptor chain transform/cancel/call-once next and prompt
 * dispatch guards; host store merge selector/no-op/service reset; inspector
 * panel + pane template defaulting/order/dispose/snapshot; launcher multi-surface
 * registration order and reverse rollback on failure; session filter/sort
 * composition and snapshot; theme registry disposer ownership, CSS layer
 * hoisting/wrapping and SSR layer map; thread event folder registry lifecycle.
 * Exclusions: browser DOM history navigation (`openOverlayPage` is SSR no-op
 * here), React rendering of panels/actions, ResizeObserver/timers, real
 * CSSOM `document` injection (SSR map path modeled), actual Promise scheduling
 * races in drain serialization beyond FIFO order.
 */

import type { ActionContributionSpec } from '../src/client/plugins/actions.ts';
import {
  actionContributionExtensionPoint,
  getActionsForLocation,
  registerActionContribution,
} from '../src/client/plugins/actions.ts';
import {
  clearRegisteredChangeExtractors,
  listRegisteredChangeExtractors,
  registerChangeExtractor,
  subscribeChangeExtractors,
} from '../src/client/plugins/change-extractors.ts';
import {
  attachComposerArtifact,
  clearPendingComposerArtifactsForTest,
  discardPendingComposerArtifact,
  drainPendingComposerArtifacts,
  enqueueComposerArtifact,
  PENDING_COMPOSER_ARTIFACT_TTL_MS,
  pendingComposerArtifactCount,
  subscribeComposerArtifacts,
  takePendingComposerArtifacts,
} from '../src/client/plugins/composer-attachments.ts';
import {
  type ComposerDraft,
  dispatchComposerPrompt,
  getComposerInterceptors,
  registerComposerInterceptor,
  runComposerInterceptors,
  subscribeComposerPromptDispatch,
} from '../src/client/plugins/composer-intercept.ts';
import type { ClientPluginSdk } from '../src/client/plugins/context.ts';
import type { OverlayPageSpec } from '../src/client/plugins/extension-points.ts';
import {
  getHostStore,
  hostStore,
  resetHostStoreForTest,
  updateHostStoreState,
} from '../src/client/plugins/host-store.ts';
import type { InspectorPanelRegistration } from '../src/client/plugins/inspector-panels.ts';
import {
  getInspectorPanelsSnapshot,
  getRegisteredInspectorPanels,
  inspectorPanelExtensionPoint,
  registerInspectorPanel,
  subscribeInspectorPanels,
} from '../src/client/plugins/inspector-panels.ts';
import { openOverlayPage, registerLauncherSurface } from '../src/client/plugins/launcher.ts';
import {
  findRegisteredPaneTemplate,
  getPaneTemplatesSnapshot,
  getRegisteredPaneTemplates,
  paneTemplateExtensionPoint,
  registerPaneTemplate,
  subscribePaneTemplates,
} from '../src/client/plugins/pane-templates.ts';
import type { ComposerAttachmentCapability, ScopeSnapshot } from '../src/client/plugins/scope-tree.ts';
import {
  applySessionFilters,
  applySessionSorts,
  getSessionExtensionsSnapshot,
  getSessionFilters,
  getSessionSorts,
  registerSessionFilter,
  registerSessionSort,
  subscribeSessionExtensions,
} from '../src/client/plugins/session-ext.ts';
import {
  getInjectedCssLayers,
  getRegisteredThemes,
  getThemeRegistrySnapshot,
  injectCssLayer,
  PLUGIN_CSS_LAYER,
  registerTheme,
  subscribeThemeRegistry,
  themeExtensionPoint,
  wrapPluginLayer,
} from '../src/client/plugins/theme-registry.ts';
import {
  getThreadEventFolders,
  getThreadEventFoldersSnapshot,
  registerThreadEventFolder,
  subscribeThreadEventFolders,
  threadEventFolderExtensionPoint,
} from '../src/client/plugins/thread-events.ts';
import type { Session, StreamItem } from '../src/contracts/api.ts';

type CaseId =
  | 'actions_registry'
  | 'change_extractors'
  | 'composer_attachments'
  | 'composer_intercept'
  | 'host_store'
  | 'inspector_panels'
  | 'launcher'
  | 'pane_templates'
  | 'session_ext'
  | 'theme_registry'
  | 'thread_events';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const scroll = {} as ScopeSnapshot;
const emptyHostState = () => getHostStore().getState();

const sessionOf = (id: string): Session =>
  ({
    id,
    adapterId: 'a1',
    parentSessionId: null,
    cwd: '/w',
    state: 'idle',
    nativeId: null,
    forkFrom: null,
    commands: [],
    availableModes: [],
    availableEfforts: [],
    createdAt: 1,
    updatedAt: 1,
    lastSeq: 1,
    pendingAttention: [],
    generation: 1,
    preAuthorized: false,
    onNoAnswer: 'deny',
    preAuthorize: null,
    workspaceId: 'w1',
    seen: true,
  }) as Session;

const fakeUploaded = () => ({
  id: 'att-1',
  name: 'shot.png',
  mediaType: 'image/png',
  size: 3,
  uri: '/u',
  previewUrl: '/p',
});

const makeAttachmentCapability = (
  behavior: {
    readonly addUploaded?: boolean;
    readonly addReference?: boolean;
    readonly appendContext?: boolean;
    readonly uploadFails?: boolean;
    readonly contextThrows?: boolean;
  } = {},
) => {
  const log: string[] = [];
  const uploads: Array<{ blob: unknown; name: string; mediaType?: string }> = [];
  const removed: string[] = [];
  const capability = {
    uploadAttachment: async (input: { blob: unknown; name: string; mediaType?: string }) => {
      uploads.push(input);
      log.push(`upload:${input.name}`);
      if (behavior.uploadFails === true) throw new Error('upload failed');
      return fakeUploaded();
    },
    addUploadedAttachment: () => {
      log.push('addUploaded');
      return behavior.addUploaded ?? true;
    },
    addPromptReference: () => {
      log.push('addReference');
      return behavior.addReference ?? true;
    },
    appendContext: (context: string) => {
      log.push(`append:${context}`);
      if (behavior.contextThrows === true) throw new Error('context failed');
      return behavior.appendContext ?? true;
    },
    removeUploadedAttachment: async (id: string) => {
      removed.push(id);
      log.push(`remove:${id}`);
    },
  } as unknown as ComposerAttachmentCapability;
  return { capability, log, uploads, removed };
};

const evaluate = async (id: CaseId): Promise<boolean> => {
  if (id === 'actions_registry') {
    const d1 = registerActionContribution(
      {
        id: 't:throw',
        location: 'toolbar',
        commandId: 'cmd.x',
        order: 1,
        when: () => {
          throw new Error('when boom');
        },
      },
      { pluginId: 'p1' },
    );
    const d2 = registerActionContribution(
      { id: 't:second', location: 'toolbar', commandId: 'cmd.x', order: 2 },
      { pluginId: 'p1' },
    );
    const d3 = registerActionContribution(
      { id: 't:first', location: 'toolbar', commandId: 'cmd.x', order: 1 },
      { pluginId: 'p1' },
    );
    const other = registerActionContribution(
      { id: 't:other', location: 'menu', commandId: 'cmd.x', order: 0 },
      { pluginId: 'p1' },
    );
    let holds = false;
    try {
      const toolbar = getActionsForLocation('toolbar', scroll, emptyHostState());
      const menu = getActionsForLocation('menu', scroll, emptyHostState());
      const ids = toolbar.map((entry) => entry.spec.id).join(',');
      holds =
        ids === 't:first,t:second' &&
        menu.length === 1 &&
        menu[0]?.spec.id === 't:other' &&
        actionContributionExtensionPoint.descriptor.id === 'ui.action' &&
        actionContributionExtensionPoint.descriptor.dedupeById === true &&
        Array.isArray(actionContributionExtensionPoint.descriptor.capability);
    } finally {
      d1();
      d2();
      d3();
      other();
    }
    return holds && getActionsForLocation('toolbar', scroll, emptyHostState()).length === 0;
  }
  if (id === 'change_extractors') {
    clearRegisteredChangeExtractors();
    let ticks = 0;
    const unsub = subscribeChangeExtractors(() => {
      ticks += 1;
    });
    const invalidId = (() => {
      try {
        registerChangeExtractor({ id: '  ', extract: () => [] });
        return false;
      } catch (error) {
        return error instanceof Error && error.message.includes('id must be a non-empty');
      }
    })();
    const invalidExtract = (() => {
      try {
        registerChangeExtractor({ id: 'x', extract: undefined as never });
        return false;
      } catch (error) {
        return error instanceof Error && error.message.includes('extract must be a function');
      }
    })();
    const low = registerChangeExtractor({ id: 't:low', priority: 0, extract: () => [] });
    const high = registerChangeExtractor({ id: 't:high', priority: 10, extract: () => [] });
    const ordered = listRegisteredChangeExtractors()
      .filter((entry) => entry.id.startsWith('t:'))
      .map((entry) => entry.id)
      .join(',');
    const replacement = registerChangeExtractor({ id: 't:high', priority: 1, extract: () => [] });
    const afterReplace = listRegisteredChangeExtractors()
      .filter((entry) => entry.id.startsWith('t:'))
      .map((entry) => entry.id)
      .join(',');
    low();
    high();
    const afterOldDispose = listRegisteredChangeExtractors()
      .filter((entry) => entry.id.startsWith('t:'))
      .map((entry) => entry.id)
      .join(',');
    clearRegisteredChangeExtractors();
    replacement();
    const empty = listRegisteredChangeExtractors().filter((entry) => entry.id.startsWith('t:')).length;
    unsub();
    return (
      invalidId &&
      invalidExtract &&
      ordered === 't:high,t:low' &&
      afterReplace === 't:high,t:low' &&
      afterOldDispose === 't:high' &&
      empty === 0 &&
      ticks >= 3 &&
      clearRegisteredChangeExtractors() === undefined
    );
  }
  if (id === 'composer_attachments') {
    clearPendingComposerArtifactsForTest();
    let ticks = 0;
    const unsub = subscribeComposerArtifacts(() => {
      ticks += 1;
    });
    const ttl = PENDING_COMPOSER_ARTIFACT_TTL_MS;
    const base = 1000;
    const input = () => ({
      blob: {} as Blob,
      fileName: 'a.txt',
      buildContext: () => 'ctx',
    });
    const a = enqueueComposerArtifact(input(), base);
    const b = enqueueComposerArtifact(input(), base + 10);
    const countLive = pendingComposerArtifactCount(base + 20);
    const discardedMissing = discardPendingComposerArtifact('missing');
    const discarded = discardPendingComposerArtifact(a);
    const taken = takePendingComposerArtifacts(base + 20);
    const takenAgain = takePendingComposerArtifacts(base + 20);
    const idsOk =
      taken.length === 1 &&
      taken[0]?.id === b &&
      takenAgain.length === 0 &&
      discardedMissing === false &&
      discarded === true;
    enqueueComposerArtifact(input(), 5000);
    const ttlNear = pendingComposerArtifactCount(5000 + ttl - 1);
    const ttlGone = pendingComposerArtifactCount(5000 + ttl);

    const okCap = makeAttachmentCapability();
    const uploadOk = await attachComposerArtifact(okCap.capability, {
      blob: {} as Blob,
      fileName: 'ok.png',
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
    const contextCap = makeAttachmentCapability();
    await attachComposerArtifact(contextCap.capability, {
      blob: {} as Blob,
      fileName: 'ctx.txt',
      buildContext: () => ' body ',
    });
    const failAdd = makeAttachmentCapability({ addUploaded: false });
    let addThrew = false;
    try {
      await attachComposerArtifact(failAdd.capability, { blob: {} as Blob, fileName: 'x' });
    } catch (error) {
      addThrew = error instanceof Error && error.message === 'The target composer is no longer available.';
    }
    const failRef = makeAttachmentCapability({ addReference: false });
    let refThrew = false;
    try {
      await attachComposerArtifact(failRef.capability, {
        blob: {} as Blob,
        fileName: 'x',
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
    } catch (error) {
      refThrew =
        error instanceof Error && error.message === 'Could not attach the artifact mention to the composer.';
    }
    const failCtx = makeAttachmentCapability({ appendContext: false });
    let ctxThrew = false;
    try {
      await attachComposerArtifact(failCtx.capability, {
        blob: {} as Blob,
        fileName: 'x',
        buildContext: () => 'ctx',
      });
    } catch (error) {
      ctxThrew =
        error instanceof Error &&
        error.message === 'Could not append the attachment context to the composer.';
    }
    const failUpload = makeAttachmentCapability({ uploadFails: true });
    let uploadThrew = false;
    try {
      await attachComposerArtifact(failUpload.capability, { blob: {} as Blob, fileName: 'x' });
    } catch (error) {
      uploadThrew = error instanceof Error && error.message === 'upload failed';
    }
    clearPendingComposerArtifactsForTest();
    enqueueComposerArtifact({ blob: {} as Blob, fileName: 'first' }, 5000);
    enqueueComposerArtifact({ blob: {} as Blob, fileName: 'second' }, 5000);
    const drainErrors: string[] = [];
    await drainPendingComposerArtifacts(okCap.capability, {
      now: 5000,
      onError: (error, artifact) => drainErrors.push(`${artifact.fileName}:${String(error)}`),
    });
    unsub();
    return (
      ttl === 10 * 60 * 1000 &&
      a !== b &&
      countLive === 2 &&
      ttlNear === 1 &&
      ttlGone === 0 &&
      idsOk &&
      uploadOk.id === 'att-1' &&
      okCap.uploads.length === 3 &&
      okCap.uploads[0]?.name === 'ok.png' &&
      okCap.log.includes('addUploaded') &&
      okCap.log.includes('addReference') &&
      contextCap.log.includes('append: body ') &&
      addThrew &&
      failAdd.removed.join(',') === 'att-1' &&
      refThrew &&
      failRef.removed.join(',') === 'att-1' &&
      ctxThrew &&
      failCtx.removed.join(',') === 'att-1' &&
      uploadThrew &&
      failUpload.removed.length === 0 &&
      ticks >= 4 &&
      drainErrors.length === 0 &&
      okCap.log.includes('upload:first') &&
      okCap.log.includes('upload:second') &&
      clearPendingComposerArtifactsForTest() === undefined
    );
  }
  if (id === 'composer_intercept') {
    const dispose1 = registerComposerInterceptor({
      id: 't:low',
      priority: 0,
      pluginId: 'p1',
      handler: (draft, next) => next({ ...draft, text: `${draft.text}B` }),
    });
    const dispose2 = registerComposerInterceptor({
      id: 't:high',
      priority: 10,
      pluginId: 'p1',
      handler: (draft, next) => next({ ...draft, text: `${draft.text}A` }),
    });
    const submitted: string[] = [];
    const chainOk = await runComposerInterceptors({ text: 'x' }, async (draft) => {
      submitted.push(draft.text);
    });
    const nextCalls = { count: 0 };
    const dispose3 = registerComposerInterceptor({
      id: 't:double',
      priority: 100,
      pluginId: 'p1',
      handler: (draft, next) => {
        nextCalls.count += 1;
        const first = next(draft);
        const second = next(draft);
        return first.then(() => second).then(() => undefined);
      },
    });
    const submitCount = { count: 0 };
    const doubleOk = await runComposerInterceptors({ text: 'y' }, async () => {
      submitCount.count += 1;
    });
    dispose3();
    const disposeCancel = registerComposerInterceptor({
      id: 't:cancel',
      priority: 200,
      pluginId: 'p1',
      handler: () => undefined,
    });
    const cancelSubmit = { count: 0 };
    const cancelResult = await runComposerInterceptors({ text: 'z' }, async () => {
      cancelSubmit.count += 1;
    });
    disposeCancel();
    const interceptorsList = getComposerInterceptors()
      .filter((entry) => entry.id.startsWith('t:'))
      .map((entry) => entry.id)
      .join(',');
    dispose1();
    dispose2();

    const dispatched: ComposerDraft[] = [];
    const unsub = subscribeComposerPromptDispatch((request) => {
      dispatched.push({ text: request.text });
    });
    const blank = dispatchComposerPrompt({ text: '   ', mode: 'replace' });
    const sent = dispatchComposerPrompt({ text: 'hello', mode: 'append', onBusy: 'steer' });
    unsub();
    const afterUnsub = dispatchComposerPrompt({ text: 'again', mode: 'replace' });
    return (
      chainOk &&
      submitted.join(',') === 'xAB' &&
      nextCalls.count === 1 &&
      doubleOk &&
      submitCount.count === 1 &&
      cancelResult === false &&
      cancelSubmit.count === 0 &&
      interceptorsList.includes('t:low') &&
      interceptorsList.includes('t:high') &&
      !interceptorsList.includes('t:cancel') &&
      blank === false &&
      sent === true &&
      dispatched.length === 1 &&
      dispatched[0]?.text === 'hello' &&
      afterUnsub === false
    );
  }
  if (id === 'host_store') {
    resetHostStoreForTest();
    let ticks = 0;
    const unsub = hostStore.subscribe(() => {
      ticks += 1;
    });
    const initial = getHostStore().getState();
    updateHostStoreState({ serverCwd: '/w' });
    const patched = getHostStore().getState();
    const same = patched;
    updateHostStoreState(() => same);
    const skippedNotify = ticks;
    updateHostStoreState((prev) => ({ ...prev, loading: true }));
    const functional = getHostStore().getState();
    resetHostStoreForTest();
    const reset = getHostStore().getState();
    unsub();
    updateHostStoreState({ serverCwd: '/ignored' });
    return (
      initial.loading === false &&
      initial.route.kind === 'home' &&
      initial.sessions.length === 0 &&
      patched.serverCwd === '/w' &&
      patched !== initial &&
      skippedNotify === 1 &&
      functional.loading === true &&
      reset.serverCwd === '' &&
      ticks === 3 &&
      getHostStore().getState().serverCwd === '/ignored'
    );
  }
  if (id === 'inspector_panels') {
    let ticks = 0;
    const unsub = subscribeInspectorPanels(() => {
      ticks += 1;
    });
    const before = getInspectorPanelsSnapshot();
    const d1 = registerInspectorPanel({
      id: 't:second',
      title: 'Second',
      description: '',
      order: 2,
      renderIcon: () => null,
      renderBody: () => null,
    });
    const d2 = registerInspectorPanel({
      id: 't:first',
      title: 'First',
      description: '',
      order: 1,
      priority: 5,
      layer: 'builtin',
      pluginId: 'plugin-a',
      sdk: { marker: true },
      renderIcon: () => null,
      renderBody: () => null,
    });
    const list = getRegisteredInspectorPanels().filter((panel) => panel.id.startsWith('t:'));
    const first = list.find((panel) => panel.id === 't:first');
    const second = list.find((panel) => panel.id === 't:second');
    const during = getInspectorPanelsSnapshot();
    d1();
    d2();
    const after = getRegisteredInspectorPanels().filter((panel) => panel.id.startsWith('t:')).length;
    unsub();
    return (
      before >= 0 &&
      list.length === 2 &&
      list[0]?.id === 't:first' &&
      first?.pluginId === 'plugin-a' &&
      first?.layer === 'builtin' &&
      first?.priority === 5 &&
      second?.order === 2 &&
      (first?.sdk as { marker?: boolean } | undefined)?.marker === true &&
      during >= before + 2 &&
      after === 0 &&
      ticks >= 2 &&
      inspectorPanelExtensionPoint.descriptor.id === 'inspector.panel' &&
      inspectorPanelExtensionPoint.descriptor.dedupeById === true
    );
  }
  if (id === 'launcher') {
    const events: string[] = [];
    const makeDisposer = (label: string) => () => {
      events.push(`dispose:${label}`);
    };
    const sdk = {
      pages: {
        register: () => {
          events.push('pages');
          return makeDisposer('pages');
        },
      },
      ui: {
        panel: () => {
          events.push('panel');
          return makeDisposer('panel');
        },
      },
      commands: {
        register: () => {
          events.push('command');
          return makeDisposer('command');
        },
      },
      keybindings: {
        register: () => {
          events.push('keybinding');
          return makeDisposer('keybinding');
        },
      },
      actions: {
        contribute: () => {
          events.push('action');
          return makeDisposer('action');
        },
      },
    } as unknown as ClientPluginSdk;
    const page = { id: 't:page', path: 'p', render: () => null } as unknown as OverlayPageSpec;
    const panel = {
      id: 't:panel',
      title: 'P',
      description: '',
      renderIcon: () => null,
      renderBody: () => null,
    } as Omit<InspectorPanelRegistration, 'pluginId' | 'sdk'>;
    const command = { id: 't:cmd', title: 'C', handler: () => undefined };
    const binding = { id: 't:key', commandId: 't:cmd', chord: 'Mod+K' } as never;
    const action = { id: 't:act', location: 'toolbar', commandId: 't:cmd' } as ActionContributionSpec;
    const dispose = registerLauncherSurface(sdk, {
      page,
      panel,
      command,
      keybinding: binding,
      action,
    });
    const registered = events.join(',');
    events.length = 0;
    dispose();
    const disposed = events.join(',');
    const minimalDispose = registerLauncherSurface(sdk, {
      page,
      command,
      panel: undefined,
      keybinding: undefined,
      action: undefined,
    });
    const minimalRegistered = events.slice(-2).join(',');
    minimalDispose();
    events.length = 0;
    const failingSdk = {
      pages: {
        register: () => {
          events.push('pages');
          return makeDisposer('pages');
        },
      },
      ui: {
        panel: () => {
          events.push('panel');
          return makeDisposer('panel');
        },
      },
      commands: {
        register: () => {
          events.push('command');
          return makeDisposer('command');
        },
      },
      keybindings: {
        register: () => {
          throw new Error('keybinding failed');
        },
      },
      actions: {
        contribute: () => {
          events.push('action');
          return makeDisposer('action');
        },
      },
    } as unknown as ClientPluginSdk;
    let rollbackThrew = false;
    try {
      registerLauncherSurface(failingSdk, { page, panel, command, keybinding: binding, action });
    } catch (error) {
      rollbackThrew = error instanceof Error && error.message === 'keybinding failed';
    }
    const rolledBack = events.join(',');
    const ssr = openOverlayPage('page/path');
    return (
      registered === 'pages,panel,command,keybinding,action' &&
      disposed === 'dispose:action,dispose:keybinding,dispose:command,dispose:panel,dispose:pages' &&
      minimalRegistered === 'pages,command' &&
      rollbackThrew &&
      rolledBack === 'pages,panel,command,dispose:command,dispose:panel,dispose:pages' &&
      ssr === undefined
    );
  }
  if (id === 'pane_templates') {
    let ticks = 0;
    const unsub = subscribePaneTemplates(() => {
      ticks += 1;
    });
    const before = getPaneTemplatesSnapshot();
    const d1 = registerPaneTemplate({
      id: 't:second',
      label: 'Second',
      order: 2,
      render: () => null,
    } as never);
    const d2 = registerPaneTemplate({
      id: 't:first',
      label: 'First',
      order: 1,
      priority: 3,
      layer: 'builtin',
      pluginId: 'plugin-a',
      render: () => null,
    } as never);
    const list = getRegisteredPaneTemplates().filter((entry) => entry.id.startsWith('t:'));
    const found = findRegisteredPaneTemplate('t:first');
    const missing = findRegisteredPaneTemplate('t:none');
    const during = getPaneTemplatesSnapshot();
    d1();
    d2();
    const after = getRegisteredPaneTemplates().filter((entry) => entry.id.startsWith('t:')).length;
    unsub();
    return (
      before >= 0 &&
      list.length === 2 &&
      list[0]?.id === 't:first' &&
      list[1]?.id === 't:second' &&
      found?.pluginId === 'plugin-a' &&
      found?.priority === 3 &&
      found?.layer === 'builtin' &&
      missing === undefined &&
      list[1]?.order === 2 &&
      list[1]?.priority === undefined &&
      during >= before + 2 &&
      after === 0 &&
      ticks >= 2 &&
      paneTemplateExtensionPoint.descriptor.id === 'pane.template' &&
      paneTemplateExtensionPoint.descriptor.dedupeById === true
    );
  }
  if (id === 'session_ext') {
    let ticks = 0;
    const unsub = subscribeSessionExtensions(() => {
      ticks += 1;
    });
    const before = getSessionExtensionsSnapshot();
    const dFilter1 = registerSessionFilter({
      id: 't:f1',
      pluginId: 'p1',
      filter: (session) => session.id !== 's2',
    });
    const dFilter2 = registerSessionFilter({
      id: 't:f2',
      pluginId: 'p1',
      filter: (session) => session.id !== 's3',
    });
    const dSort1 = registerSessionSort({
      id: 't:s1',
      pluginId: 'p1',
      sort: (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    });
    const dSort2 = registerSessionSort({
      id: 't:s2',
      pluginId: 'p1',
      sort: () => 0,
    });
    const filtered = applySessionFilters([sessionOf('s1'), sessionOf('s2'), sessionOf('s3')])
      .map((session) => session.id)
      .join(',');
    const sorted = applySessionSorts([sessionOf('s2'), sessionOf('s1')])
      .map((session) => session.id)
      .join(',');
    const filters = getSessionFilters()
      .filter((entry) => entry.id.startsWith('t:'))
      .map((entry) => entry.id)
      .join(',');
    const sorts = getSessionSorts()
      .filter((entry) => entry.id.startsWith('t:'))
      .map((entry) => entry.id)
      .join(',');
    const during = getSessionExtensionsSnapshot();
    dFilter1();
    dFilter2();
    dSort1();
    dSort2();
    const after =
      getSessionFilters().filter((entry) => entry.id.startsWith('t:')).length +
      getSessionSorts().filter((entry) => entry.id.startsWith('t:')).length;
    unsub();
    return (
      before >= 0 &&
      filtered === 's1' &&
      sorted === 's1,s2' &&
      filters === 't:f1,t:f2' &&
      sorts === 't:s1,t:s2' &&
      during >= before + 4 &&
      after === 0 &&
      ticks >= 4 &&
      applySessionFilters([]).length === 0 &&
      applySessionSorts([]).length === 0
    );
  }
  if (id === 'theme_registry') {
    const layer = PLUGIN_CSS_LAYER;
    const wrapChecks =
      layer === 'dirijen-plugins' &&
      wrapPluginLayer('') === '' &&
      wrapPluginLayer('   ') === '' &&
      wrapPluginLayer('.x{color:red}') === '@layer dirijen-plugins {\n.x{color:red}\n}' &&
      wrapPluginLayer('/* c */ @import "a.css"; @import \'b.css\' layer(base); .x{color:red}') ===
        '@import "a.css" layer(dirijen-plugins);\n@import \'b.css\' layer(base);\n@layer dirijen-plugins {\n.x{color:red}\n}' &&
      wrapPluginLayer('/* unclosed comment') === '@layer dirijen-plugins {\n/* unclosed comment\n}' &&
      wrapPluginLayer('@imports-not-at-import {}') ===
        '@layer dirijen-plugins {\n@imports-not-at-import {}\n}' &&
      wrapPluginLayer('@import "escaped\\"q.css";') === '@import "escaped\\"q.css" layer(dirijen-plugins);';

    let ticks = 0;
    const unsub = subscribeThemeRegistry(() => {
      ticks += 1;
    });
    const before = getThemeRegistrySnapshot();
    const disposeInjected = injectCssLayer('.a{}', 'layer-x');
    const injected = getInjectedCssLayers().get('layer-x');
    disposeInjected();
    const removedInjected = getInjectedCssLayers().has('layer-x');
    const d1 = registerTheme({ id: 't:theme', name: 'Theme', css: '.t{}' });
    const themesAfter1 = getRegisteredThemes().filter((theme) => theme.id === 't:theme').length;
    const cssAfter1 = getInjectedCssLayers().get('theme:t:theme');
    const d2 = registerTheme({ id: 't:theme', name: 'Theme2', css: '.u{}' });
    d1();
    const cssStillOwnedBySecond = getInjectedCssLayers().get('theme:t:theme');
    const d3 = registerTheme({ id: 't:plain', name: 'Plain' });
    d2();
    d3();
    const afterDispose = getRegisteredThemes().filter((theme) => theme.id.startsWith('t:')).length;
    const cssAfterSecondDispose = getInjectedCssLayers().has('theme:t:theme');
    const during = getThemeRegistrySnapshot();
    unsub();
    return (
      wrapChecks &&
      injected === '@layer dirijen-plugins {\n.a{}\n}' &&
      !removedInjected &&
      themesAfter1 === 1 &&
      cssAfter1 === '@layer dirijen-plugins {\n.t{}\n}' &&
      cssStillOwnedBySecond === '@layer dirijen-plugins {\n.u{}\n}' &&
      afterDispose === 0 &&
      !cssAfterSecondDispose &&
      during >= before + 4 &&
      ticks >= 2 &&
      themeExtensionPoint.descriptor.id === 'ui.theme' &&
      themeExtensionPoint.descriptor.dedupeById === true
    );
  }
  if (id === 'thread_events') {
    let ticks = 0;
    const unsub = subscribeThreadEventFolders(() => {
      ticks += 1;
    });
    const before = getThreadEventFoldersSnapshot();
    const item = {
      stream: 'plugin',
      seq: 1,
      at: 1,
      sessionId: null,
      pluginId: 'p',
      event: { type: 'x' },
    } as StreamItem;
    const d1 = registerThreadEventFolder({
      id: 't:folder1',
      pluginId: 'p1',
      initial: 0,
      reduce: (state: number, stream: StreamItem) => state + (stream.stream === 'plugin' ? 1 : 0),
    });
    const d2 = registerThreadEventFolder({
      id: 't:folder2',
      pluginId: 'p2',
      initial: 'init',
      reduce: (state: string) => `${state}:x`,
    });
    const folders = getThreadEventFolders().filter((entry) => entry.id.startsWith('t:'));
    const first = folders.find((entry) => entry.id === 't:folder1');
    const reduced = first?.reduce(0, item);
    const during = getThreadEventFoldersSnapshot();
    d1();
    d2();
    const after = getThreadEventFolders().filter((entry) => entry.id.startsWith('t:')).length;
    unsub();
    return (
      before >= 0 &&
      folders.length === 2 &&
      first?.pluginId === 'p1' &&
      first?.initial === 0 &&
      reduced === 1 &&
      folders[1]?.initial === 'init' &&
      during >= before + 2 &&
      after === 0 &&
      ticks >= 2 &&
      threadEventFolderExtensionPoint.descriptor.id === 'thread.eventFolder' &&
      threadEventFolderExtensionPoint.descriptor.dedupeById === true
    );
  }
  return false;
};

export const checkPluginRegistryCase = async (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const pluginRegistryCasesHold = () => lastCase === 'none' || caseHolds;
