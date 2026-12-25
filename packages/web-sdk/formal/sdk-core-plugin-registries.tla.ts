/**
 * DIRECT — exercises the client plugin registry/helper modules under
 * `packages/web-sdk/src/client/plugins/`: `actions.ts`,
 * `change-extractors.ts`, `composer-attachments.ts`, `composer-intercept.ts`,
 * `host-store.ts`, `inspector-panels.ts`, `launcher.ts`, `pane-templates.ts`,
 * `session-ext.ts`, `theme-registry.ts`, and `thread-events.ts`.
 *
 * State: `lastCase` selects one of 12 registry scenarios; `caseHolds` records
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
 * hoisting/wrapping and SSR layer map; thread event folder registry lifecycle;
 * layered UI override precedence (priority desc, layer rank desc, plugin id).
 * Exclusions: browser DOM history navigation (`openOverlayPage` is SSR no-op
 * here), React rendering of panels/actions, ResizeObserver/timers, real
 * CSSOM `document` injection (SSR map path modeled), actual Promise scheduling
 * races in drain serialization beyond FIFO order.
 */

import type { ActionContributionSpec } from '../src/client/plugins/actions.ts';
import { PENDING_COMPOSER_ARTIFACT_TTL_MS } from '../src/client/plugins/composer-attachments.ts';
import type { ClientPluginSdk } from '../src/client/plugins/context.ts';
import {
  type ComposerDraft,
  contributeInspectorPanel,
  contributePaneTemplate,
  contributeThreadEventFolder,
  type InspectorPanelRegistration,
  type OverlayPageSpec,
} from '../src/client/plugins/index.ts';
import { openOverlayPage, registerLauncherSurface } from '../src/client/plugins/launcher.ts';
import { type ClientRuntime, createClientRuntime } from '../src/client/plugins/runtime.ts';
import type { ComposerAttachmentCapability } from '../src/client/plugins/scope-tree.ts';
import { PLUGIN_CSS_LAYER, wrapPluginLayer } from '../src/client/plugins/theme-registry.ts';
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
  | 'thread_events'
  | 'ui_override_layers';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const scroll = {} as import('../src/client/plugins/scope-tree.ts').ScopeSnapshot;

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

const evaluateWithRuntime = async (id: CaseId, runtime: ClientRuntime): Promise<boolean> => {
  if (id === 'actions_registry') {
    const actionPoint = runtime.extensions.points.action;
    const d1 = runtime.actions.register(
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
    const d2 = runtime.actions.register(
      { id: 't:second', location: 'toolbar', commandId: 'cmd.x', order: 2 },
      { pluginId: 'p1' },
    );
    const d3 = runtime.actions.register(
      { id: 't:first', location: 'toolbar', commandId: 'cmd.x', order: 1 },
      { pluginId: 'p1' },
    );
    const other = runtime.actions.register(
      { id: 't:other', location: 'menu', commandId: 'cmd.x', order: 0 },
      { pluginId: 'p1' },
    );
    let holds = false;
    try {
      const toolbar = runtime.actions.list('toolbar', scroll, runtime.hostStore.getState());
      const menu = runtime.actions.list('menu', scroll, runtime.hostStore.getState());
      const ids = toolbar.map((entry) => entry.spec.id).join(',');
      holds =
        ids === 't:first,t:second' &&
        menu.length === 1 &&
        menu[0]?.spec.id === 't:other' &&
        actionPoint.descriptor.id === 'ui.action' &&
        actionPoint.descriptor.dedupeById === true &&
        Array.isArray(actionPoint.descriptor.capability);
    } finally {
      d1();
      d2();
      d3();
      other();
    }
    return holds && runtime.actions.list('toolbar', scroll, runtime.hostStore.getState()).length === 0;
  }
  if (id === 'change_extractors') {
    runtime.changeExtractors.clear();
    let ticks = 0;
    const unsub = runtime.changeExtractors.subscribe(() => {
      ticks += 1;
    });
    const invalidId = (() => {
      try {
        runtime.changeExtractors.register({ id: '  ', extract: () => [] });
        return false;
      } catch (error) {
        return error instanceof Error && error.message.includes('id must be a non-empty');
      }
    })();
    const invalidExtract = (() => {
      try {
        runtime.changeExtractors.register({ id: 'x', extract: undefined as never });
        return false;
      } catch (error) {
        return error instanceof Error && error.message.includes('extract must be a function');
      }
    })();
    const low = runtime.changeExtractors.register({ id: 't:low', priority: 0, extract: () => [] });
    const high = runtime.changeExtractors.register({ id: 't:high', priority: 10, extract: () => [] });
    const ordered = runtime.changeExtractors
      .list()
      .filter((entry) => entry.id.startsWith('t:'))
      .map((entry) => entry.id)
      .join(',');
    const replacement = runtime.changeExtractors.register({ id: 't:high', priority: 1, extract: () => [] });
    const afterReplace = runtime.changeExtractors
      .list()
      .filter((entry) => entry.id.startsWith('t:'))
      .map((entry) => entry.id)
      .join(',');
    low();
    high();
    const afterOldDispose = runtime.changeExtractors
      .list()
      .filter((entry) => entry.id.startsWith('t:'))
      .map((entry) => entry.id)
      .join(',');
    runtime.changeExtractors.clear();
    replacement();
    const empty = runtime.changeExtractors.list().filter((entry) => entry.id.startsWith('t:')).length;
    unsub();
    return (
      invalidId &&
      invalidExtract &&
      ordered === 't:high,t:low' &&
      afterReplace === 't:high,t:low' &&
      afterOldDispose === 't:high' &&
      empty === 0 &&
      ticks >= 3 &&
      runtime.changeExtractors.clear() === undefined
    );
  }
  if (id === 'composer_attachments') {
    runtime.composer.clear();
    let ticks = 0;
    const unsub = runtime.composer.subscribeArtifacts(() => {
      ticks += 1;
    });
    const ttl = PENDING_COMPOSER_ARTIFACT_TTL_MS;
    const base = 1000;
    const input = () => ({
      blob: {} as Blob,
      fileName: 'a.txt',
      buildContext: () => 'ctx',
    });
    const a = runtime.composer.enqueue(input(), base);
    const b = runtime.composer.enqueue(input(), base + 10);
    const countLive = runtime.composer.count(base + 20);
    const discardedMissing = runtime.composer.discard('missing');
    const discarded = runtime.composer.discard(a);
    const taken = runtime.composer.take(base + 20);
    const takenAgain = runtime.composer.take(base + 20);
    const idsOk =
      taken.length === 1 &&
      taken[0]?.id === b &&
      takenAgain.length === 0 &&
      discardedMissing === false &&
      discarded === true;
    runtime.composer.enqueue(input(), 5000);
    const ttlNear = runtime.composer.count(5000 + ttl - 1);
    const ttlGone = runtime.composer.count(5000 + ttl);

    const okCap = makeAttachmentCapability();
    const uploadOk = await runtime.composer.attach(okCap.capability, {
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
    await runtime.composer.attach(contextCap.capability, {
      blob: {} as Blob,
      fileName: 'ctx.txt',
      buildContext: () => ' body ',
    });
    const failAdd = makeAttachmentCapability({ addUploaded: false });
    let addThrew = false;
    try {
      await runtime.composer.attach(failAdd.capability, { blob: {} as Blob, fileName: 'x' });
    } catch (error) {
      addThrew = error instanceof Error && error.message === 'The target composer is no longer available.';
    }
    const failRef = makeAttachmentCapability({ addReference: false });
    let refThrew = false;
    try {
      await runtime.composer.attach(failRef.capability, {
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
      await runtime.composer.attach(failCtx.capability, {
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
      await runtime.composer.attach(failUpload.capability, { blob: {} as Blob, fileName: 'x' });
    } catch (error) {
      uploadThrew = error instanceof Error && error.message === 'upload failed';
    }
    runtime.composer.clear();
    runtime.composer.enqueue({ blob: {} as Blob, fileName: 'first' }, 5000);
    runtime.composer.enqueue({ blob: {} as Blob, fileName: 'second' }, 5000);
    const drainErrors: string[] = [];
    await runtime.composer.drain(okCap.capability, {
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
      runtime.composer.clear() === undefined
    );
  }
  if (id === 'composer_intercept') {
    const dispose1 = runtime.composer.registerInterceptor({
      id: 't:low',
      priority: 0,
      pluginId: 'p1',
      handler: (draft, next) => next({ ...draft, text: `${draft.text}B` }),
    });
    const dispose2 = runtime.composer.registerInterceptor({
      id: 't:high',
      priority: 10,
      pluginId: 'p1',
      handler: (draft, next) => next({ ...draft, text: `${draft.text}A` }),
    });
    const submitted: string[] = [];
    const chainOk = await runtime.composer.runInterceptors({ text: 'x' }, async (draft) => {
      submitted.push(draft.text);
    });
    const nextCalls = { count: 0 };
    const dispose3 = runtime.composer.registerInterceptor({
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
    const doubleOk = await runtime.composer.runInterceptors({ text: 'y' }, async () => {
      submitCount.count += 1;
    });
    dispose3();
    const disposeCancel = runtime.composer.registerInterceptor({
      id: 't:cancel',
      priority: 200,
      pluginId: 'p1',
      handler: () => undefined,
    });
    const cancelSubmit = { count: 0 };
    const cancelResult = await runtime.composer.runInterceptors({ text: 'z' }, async () => {
      cancelSubmit.count += 1;
    });
    disposeCancel();
    const interceptorsList = runtime.composer
      .getInterceptors()
      .filter((entry) => entry.id.startsWith('t:'))
      .map((entry) => entry.id)
      .join(',');
    dispose1();
    dispose2();

    const dispatched: ComposerDraft[] = [];
    const unsub = runtime.composer.subscribePromptDispatch((request) => {
      dispatched.push({ text: request.text });
    });
    const blank = runtime.composer.dispatchPrompt({ text: '   ', mode: 'replace' });
    const sent = runtime.composer.dispatchPrompt({ text: 'hello', mode: 'append', onBusy: 'steer' });
    unsub();
    const afterUnsub = runtime.composer.dispatchPrompt({ text: 'again', mode: 'replace' });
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
    runtime.hostStore.reset();
    let ticks = 0;
    const unsub = runtime.hostStore.subscribe(() => {
      ticks += 1;
    });
    const initial = runtime.hostStore.getState();
    runtime.hostStore.update({ serverCwd: '/w' });
    const patched = runtime.hostStore.getState();
    const same = patched;
    runtime.hostStore.update(() => same);
    const skippedNotify = ticks;
    runtime.hostStore.update((prev) => ({ ...prev, loading: true }));
    const functional = runtime.hostStore.getState();
    runtime.hostStore.reset();
    const reset = runtime.hostStore.getState();
    unsub();
    runtime.hostStore.update({ serverCwd: '/ignored' });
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
      runtime.hostStore.getState().serverCwd === '/ignored'
    );
  }
  if (id === 'inspector_panels') {
    const inspectorPoint = runtime.extensions.points.inspectorPanel;
    let ticks = 0;
    const unsub = inspectorPoint.subscribe(() => {
      ticks += 1;
    });
    const before = inspectorPoint.getSnapshot();
    const d1 = contributeInspectorPanel(inspectorPoint, {
      id: 't:second',
      title: 'Second',
      description: '',
      order: 2,
      renderIcon: () => null,
      renderBody: () => null,
    });
    const d2 = contributeInspectorPanel(inspectorPoint, {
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
    const list = inspectorPoint
      .resolved()
      .map((entry) => entry.spec)
      .filter((panel) => panel.id.startsWith('t:'));
    const first = list.find((panel) => panel.id === 't:first');
    const second = list.find((panel) => panel.id === 't:second');
    const during = inspectorPoint.getSnapshot();
    d1();
    d2();
    const after = inspectorPoint
      .resolved()
      .map((entry) => entry.spec)
      .filter((panel) => panel.id.startsWith('t:')).length;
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
      inspectorPoint.descriptor.id === 'inspector.panel' &&
      inspectorPoint.descriptor.dedupeById === true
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
    const panePoint = runtime.extensions.points.paneTemplate;
    let ticks = 0;
    const unsub = panePoint.subscribe(() => {
      ticks += 1;
    });
    const before = panePoint.getSnapshot();
    const d1 = contributePaneTemplate(panePoint, {
      id: 't:second',
      label: 'Second',
      order: 2,
      render: () => null,
    } as never);
    const d2 = contributePaneTemplate(panePoint, {
      id: 't:first',
      label: 'First',
      order: 1,
      priority: 3,
      layer: 'builtin',
      pluginId: 'plugin-a',
      render: () => null,
    } as never);
    const registeredPaneSpecs = () => panePoint.resolved().map((entry) => entry.spec);
    const list = registeredPaneSpecs().filter((entry) => entry.id.startsWith('t:'));
    const found = panePoint.find('t:first')?.spec;
    const missing = panePoint.find('t:none')?.spec;
    const during = panePoint.getSnapshot();
    d1();
    d2();
    const after = registeredPaneSpecs().filter((entry) => entry.id.startsWith('t:')).length;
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
      panePoint.descriptor.id === 'pane.template' &&
      panePoint.descriptor.dedupeById === true
    );
  }
  if (id === 'session_ext') {
    let ticks = 0;
    const unsub = runtime.sessionExtensions.subscribe(() => {
      ticks += 1;
    });
    const before = runtime.sessionExtensions.getSnapshot();
    const dFilter1 = runtime.sessionExtensions.registerFilter({
      id: 't:f1',
      pluginId: 'p1',
      filter: (session) => session.id !== 's2',
    });
    const dFilter2 = runtime.sessionExtensions.registerFilter({
      id: 't:f2',
      pluginId: 'p1',
      filter: (session) => session.id !== 's3',
    });
    const dSort1 = runtime.sessionExtensions.registerSort({
      id: 't:s1',
      pluginId: 'p1',
      sort: (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    });
    const dSort2 = runtime.sessionExtensions.registerSort({
      id: 't:s2',
      pluginId: 'p1',
      sort: () => 0,
    });
    const filtered = runtime.sessionExtensions
      .applyFilters([sessionOf('s1'), sessionOf('s2'), sessionOf('s3')])
      .map((session) => session.id)
      .join(',');
    const sorted = runtime.sessionExtensions
      .applySorts([sessionOf('s2'), sessionOf('s1')])
      .map((session) => session.id)
      .join(',');
    const filters = runtime.sessionExtensions
      .filters()
      .filter((entry) => entry.id.startsWith('t:'))
      .map((entry) => entry.id)
      .join(',');
    const sorts = runtime.sessionExtensions
      .sorts()
      .filter((entry) => entry.id.startsWith('t:'))
      .map((entry) => entry.id)
      .join(',');
    const during = runtime.sessionExtensions.getSnapshot();
    dFilter1();
    dFilter2();
    dSort1();
    dSort2();
    const after =
      runtime.sessionExtensions.filters().filter((entry) => entry.id.startsWith('t:')).length +
      runtime.sessionExtensions.sorts().filter((entry) => entry.id.startsWith('t:')).length;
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
      runtime.sessionExtensions.applyFilters([]).length === 0 &&
      runtime.sessionExtensions.applySorts([]).length === 0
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
    const unsub = runtime.theme.subscribe(() => {
      ticks += 1;
    });
    const before = runtime.theme.getSnapshot();
    const disposeInjected = runtime.theme.injectCssLayer('.a{}', 'layer-x');
    const injected = runtime.theme.getInjectedCssLayers().get('layer-x');
    disposeInjected();
    const removedInjected = runtime.theme.getInjectedCssLayers().has('layer-x');
    const d1 = runtime.theme.registerTheme({ id: 't:theme', name: 'Theme', css: '.t{}' });
    const themesAfter1 = runtime.theme.getRegisteredThemes().filter((theme) => theme.id === 't:theme').length;
    const cssAfter1 = runtime.theme.getInjectedCssLayers().get('theme:t:theme');
    const d2 = runtime.theme.registerTheme({ id: 't:theme', name: 'Theme2', css: '.u{}' });
    d1();
    const cssStillOwnedBySecond = runtime.theme.getInjectedCssLayers().get('theme:t:theme');
    const d3 = runtime.theme.registerTheme({ id: 't:plain', name: 'Plain' });
    d2();
    d3();
    const afterDispose = runtime.theme
      .getRegisteredThemes()
      .filter((theme) => theme.id.startsWith('t:')).length;
    const cssAfterSecondDispose = runtime.theme.getInjectedCssLayers().has('theme:t:theme');
    const during = runtime.theme.getSnapshot();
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
      runtime.extensions.points.theme.descriptor.id === 'ui.theme' &&
      runtime.extensions.points.theme.descriptor.dedupeById === true
    );
  }
  if (id === 'ui_override_layers') {
    const dUser = runtime.ui.registerComponentOverride({
      id: 't:user',
      targetId: 't:layer',
      mode: 'replace',
      priority: 1,
      pluginId: 'a-user',
      layer: 'user',
      component: () => null,
    });
    const dBuiltin = runtime.ui.registerComponentOverride({
      id: 't:builtin',
      targetId: 't:layer',
      mode: 'replace',
      priority: 1,
      pluginId: 'z-builtin',
      layer: 'builtin',
      component: () => null,
    });
    const dOverride = runtime.ui.registerComponentOverride({
      id: 't:override',
      targetId: 't:layer',
      mode: 'replace',
      priority: 2,
      pluginId: 'b-override',
      layer: 'override',
      component: () => null,
    });
    const ordered = runtime.ui
      .getComponentOverrides('t:layer')
      .map((entry) => entry.id)
      .join(',');
    dUser();
    dBuiltin();
    dOverride();
    return (
      ordered === 't:override,t:user,t:builtin' && runtime.ui.getComponentOverrides('t:layer').length === 0
    );
  }
  if (id === 'thread_events') {
    const threadPoint = runtime.extensions.points.threadEventFolder;
    let ticks = 0;
    const unsub = threadPoint.subscribe(() => {
      ticks += 1;
    });
    const before = threadPoint.getSnapshot();
    const item = {
      stream: 'plugin',
      seq: 1,
      at: 1,
      sessionId: null,
      pluginId: 'p',
      event: { type: 'x' },
    } as StreamItem;
    const d1 = contributeThreadEventFolder(threadPoint, {
      id: 't:folder1',
      pluginId: 'p1',
      initial: 0,
      reduce: (state: number, stream: StreamItem) => state + (stream.stream === 'plugin' ? 1 : 0),
    });
    const d2 = contributeThreadEventFolder(threadPoint, {
      id: 't:folder2',
      pluginId: 'p2',
      initial: 'init',
      reduce: (state: string) => `${state}:x`,
    });
    const folders = threadPoint
      .resolved()
      .map((entry) => entry.spec)
      .filter((entry) => entry.id.startsWith('t:'));
    const first = folders.find((entry) => entry.id === 't:folder1');
    const reduced = first?.reduce(0, item);
    const during = threadPoint.getSnapshot();
    d1();
    d2();
    const after = threadPoint
      .resolved()
      .map((entry) => entry.spec)
      .filter((entry) => entry.id.startsWith('t:')).length;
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
      threadPoint.descriptor.id === 'thread.eventFolder' &&
      threadPoint.descriptor.dedupeById === true
    );
  }
  return false;
};

const evaluate = async (id: CaseId): Promise<boolean> => {
  const runtime = createClientRuntime();
  try {
    return await evaluateWithRuntime(id, runtime);
  } finally {
    runtime.dispose();
  }
};

export const checkPluginRegistryCase = async (id: CaseId) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const pluginRegistryCasesHold = () => lastCase === 'none' || caseHolds;

// Registry runtime isolation: contributions in one runtime never appear in another.
const isolatedRuntime = createClientRuntime();
const primaryRuntime = createClientRuntime();
const disposePrimary = contributeInspectorPanel(primaryRuntime.extensions.points.inspectorPanel, {
  id: 't:isolation-panel',
  title: 'Isolation',
  description: '',
  renderIcon: () => null,
  renderBody: () => null,
});
const disposeIsolated = isolatedRuntime.actions.register(
  { id: 't:isolation-action', location: 'toolbar', commandId: 'cmd.x' },
  { pluginId: 'p1' },
);
const isolationSnapshot = {
  panelHidden: isolatedRuntime.extensions.points.inspectorPanel.find('t:isolation-panel') === undefined,
  panelVisible: primaryRuntime.extensions.points.inspectorPanel.find('t:isolation-panel') !== undefined,
  actionHidden:
    primaryRuntime.actions.list('toolbar', scroll, primaryRuntime.hostStore.getState()).length === 0,
  actionVisible:
    isolatedRuntime.actions.list('toolbar', scroll, isolatedRuntime.hostStore.getState()).length === 1,
};
disposeIsolated();
disposePrimary();
isolatedRuntime.dispose();
primaryRuntime.dispose();

export const pluginRegistryRuntimeIsolationHolds = () =>
  isolationSnapshot.panelHidden &&
  isolationSnapshot.panelVisible &&
  isolationSnapshot.actionHidden &&
  isolationSnapshot.actionVisible;
