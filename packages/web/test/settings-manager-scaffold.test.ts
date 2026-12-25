/**
 * Shared plugin/harness manager scaffold tests: schema entry adaptation,
 * validation-gated saves, refresh/install lifecycle, busy actions, install
 * drawer auto-collapse.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ToastProvider } from '@dirijen/web-sdk/ui';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { schemaEntriesOf as entriesShimOf } from '../src/client/plugins/plugin-settings-entries.ts';
import { schemaEntriesFrom as shimEntriesFrom } from '../src/client/plugins/plugin-settings-schema.ts';
import { shouldAutoCollapseInstallPanel, useInstallDrawer } from '../src/client/settings/install-drawer.ts';
import {
  type SchemaEntityManager,
  type SchemaEntityManagerConfig,
  type SchemaEntityRow,
  useSchemaEntityManager,
} from '../src/client/settings/schema-entity-manager.ts';
import { schemaEntriesFrom, schemaEntriesOf } from '../src/client/settings/schema-settings.ts';

const GLOBAL_KEYS = [
  'window',
  'document',
  'navigator',
  'IS_REACT_ACT_ENVIRONMENT',
  'HTMLElement',
  'Element',
  'Node',
  'Event',
  'MouseEvent',
  'PointerEvent',
  'requestAnimationFrame',
  'cancelAnimationFrame',
] as const;

async function withDom(fn: (win: Window) => Promise<void>): Promise<void> {
  const prev: Record<string, PropertyDescriptor | undefined> = {};
  for (const key of GLOBAL_KEYS) prev[key] = Object.getOwnPropertyDescriptor(globalThis, key);
  const win = new Window({ url: 'http://example.com/', width: 1280, height: 800 });
  Object.assign(globalThis, {
    window: win,
    document: win.document,
    navigator: win.navigator,
    IS_REACT_ACT_ENVIRONMENT: true,
    HTMLElement: win.HTMLElement,
    Element: win.Element,
    Node: win.Node,
    Event: win.Event,
    MouseEvent: win.MouseEvent,
    PointerEvent: win.PointerEvent ?? win.MouseEvent,
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
  });
  try {
    await fn(win);
  } finally {
    await win.close();
    for (const key of GLOBAL_KEYS) {
      const desc = prev[key];
      if (desc === undefined) delete (globalThis as Record<string, unknown>)[key];
      else Object.defineProperty(globalThis, key, desc);
    }
  }
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

interface DrawerProbeProps {
  installing: boolean;
  installPath: string;
  error: string | null;
  preview: { id: string } | null;
  installError?: string | null | undefined;
  onClosed: () => void;
  onDrawer: (drawer: ReturnType<typeof useInstallDrawer>) => void;
}

function DrawerProbe(props: DrawerProbeProps) {
  const drawer = useInstallDrawer({
    installing: props.installing,
    installPath: props.installPath,
    error: props.error,
    preview: props.preview,
    ...(props.installError !== undefined ? { installError: props.installError } : {}),
    showOnInstallError: true,
    onClose: props.onClosed,
  });
  props.onDrawer(drawer);
  return React.createElement('div', { 'data-show': String(drawer.showInstallPanel) });
}

function ManagerProbe({
  config,
  onManager,
}: {
  config: SchemaEntityManagerConfig<Row, { id: string }>;
  onManager: (manager: SchemaEntityManager<Row, { id: string }>) => void;
}) {
  const manager = useSchemaEntityManager<Row, { id: string }>(config);
  onManager(manager);
  return React.createElement(
    'div',
    { 'data-loading': String(manager.loading), 'data-busy': manager.busyId ?? '' },
    manager.rows.map((item) => item.id).join(','),
  );
}

interface Row extends SchemaEntityRow {
  readonly id: string;
  readonly settings?: unknown;
}

test('schema entry adapters share one canonical implementation across settings and plugin shims', () => {
  const schema = {
    type: 'object',
    properties: { name: { type: 'string' }, count: { type: 'number' } },
    required: ['name'],
  };
  assert.deepEqual(
    schemaEntriesFrom(schema).map(([key]) => key),
    ['name', 'count'],
  );
  assert.deepEqual(
    schemaEntriesOf({ settingsSchema: schema }).map(([key]) => key),
    ['name', 'count'],
  );
  assert.equal(schemaEntriesFrom(null).length, 0);
  assert.equal(schemaEntriesFrom(undefined).length, 0);
  assert.deepEqual(shimEntriesFrom(schema), schemaEntriesFrom(schema));
  assert.deepEqual(entriesShimOf({ settingsSchema: schema }), schemaEntriesOf({ settingsSchema: schema }));
});

test('install drawer auto-collapse predicate only fires after a successful install clears the path', () => {
  assert.equal(shouldAutoCollapseInstallPanel(true, false, '', null), true);
  assert.equal(shouldAutoCollapseInstallPanel(false, false, '', null), false);
  assert.equal(shouldAutoCollapseInstallPanel(true, true, '', null), false);
  assert.equal(shouldAutoCollapseInstallPanel(true, false, '/tmp/plugin', null), false);
  assert.equal(shouldAutoCollapseInstallPanel(true, false, '', 'install failed'), false);
});

test('useInstallDrawer opens, toggles, closes with cleanup, and auto-collapses after install', async () => {
  await withDom(async (win) => {
    let closed = 0;
    let drawer: ReturnType<typeof useInstallDrawer> | undefined;
    const onClosed = (): void => {
      closed += 1;
    };
    const onDrawer = (next: ReturnType<typeof useInstallDrawer>): void => {
      drawer = next;
    };
    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        root.render(
          React.createElement(DrawerProbe, {
            installing: false,
            installPath: '',
            error: null,
            preview: null,
            onClosed,
            onDrawer,
          }),
        );
      });
      assert.equal(host.firstElementChild?.getAttribute('data-show'), 'false');
      await act(async () => {
        drawer?.openInstall();
      });
      assert.equal(host.firstElementChild?.getAttribute('data-show'), 'true');

      // Install path validation errors keep the panel visible.
      await act(async () => {
        root.render(
          React.createElement(DrawerProbe, {
            installing: false,
            installPath: '/tmp/plugin',
            error: null,
            preview: null,
            installError: 'Path required',
            onClosed,
            onDrawer,
          }),
        );
      });
      assert.equal(host.firstElementChild?.getAttribute('data-show'), 'true');

      // Start installing, then finish successfully with path cleared -> auto-collapse.
      await act(async () => {
        root.render(
          React.createElement(DrawerProbe, {
            installing: true,
            installPath: '/tmp/plugin',
            error: null,
            preview: null,
            onClosed,
            onDrawer,
          }),
        );
      });
      await act(async () => {
        root.render(
          React.createElement(DrawerProbe, {
            installing: false,
            installPath: '',
            error: null,
            preview: null,
            onClosed,
            onDrawer,
          }),
        );
      });
      assert.equal(host.firstElementChild?.getAttribute('data-show'), 'false');

      // Closing invokes the cleanup callback.
      await act(async () => {
        drawer?.openInstall();
      });
      await act(async () => {
        drawer?.closeInstall();
      });
      assert.equal(closed, 1);
      assert.equal(host.firstElementChild?.getAttribute('data-show'), 'false');
    } finally {
      act(() => root.unmount());
    }
  });
});

test('useSchemaEntityManager loads rows, validates saves, refreshes, runs busy actions, and installs', async () => {
  await withDom(async (win) => {
    const row: Row = {
      id: 'alpha',
      settings: {},
      settingsSchema: {
        properties: { name: { type: 'string' } },
        required: ['name'],
      },
    };
    let loadCount = 0;
    const saves: Array<{ id: string; draft: Record<string, unknown> }> = [];
    const installed: Array<{ source: string; overwrite: boolean }> = [];
    const previews: Array<{ source: string; overwrite: boolean }> = [];
    let failSave = false;
    const config = {
      load: async (): Promise<readonly Row[]> => {
        loadCount += 1;
        return [loadCount === 1 ? row : { ...row, settings: { name: 'Saved' } }];
      },
      save: async (target: Row, draft: Record<string, unknown>): Promise<void> => {
        if (failSave) throw new Error('save failed');
        saves.push({ id: target.id, draft });
      },
      savedToast: (target: Row) => `Saved ${target.id}`,
      install: {
        pathLabel: 'Plugin path',
        onPreview: async (source: string, overwrite: boolean) => {
          previews.push({ source, overwrite });
          return { id: 'preview-plugin' };
        },
        onInstall: async (source: string, overwrite: boolean): Promise<string> => {
          installed.push({ source, overwrite });
          return `Installed ${source}`;
        },
      },
    };

    let manager: ReturnType<typeof useSchemaEntityManager<Row, { id: string }>> | undefined;
    const onManager = (next: SchemaEntityManager<Row, { id: string }>): void => {
      manager = next;
    };

    const host = win.document.createElement('div');
    win.document.body.appendChild(host);
    const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
    try {
      await act(async () => {
        root.render(
          React.createElement(ToastProvider, null, React.createElement(ManagerProbe, { config, onManager })),
        );
      });
      await flush();
      assert.equal(loadCount, 1);
      assert.equal(manager?.loading, false);
      assert.equal(manager?.rows.length, 1);
      assert.deepEqual(manager?.draftSettings['alpha'], {});

      // Invalid draft is refused client-side and focuses the invalid field.
      const focused: string[] = [];
      await act(async () => {
        await manager?.saveSettings(row, (fieldId) => focused.push(fieldId));
      });
      assert.deepEqual(focused, ['alpha-setting-name']);
      assert.equal(saves.length, 0);
      assert.equal(manager?.attemptedSettings['alpha'], true);

      // Setting a value clears saved state and unblocks the save.
      await act(async () => {
        manager?.setSettingValue('alpha', 'name', 'Renamed');
      });
      assert.deepEqual(manager?.draftSettings['alpha'], { name: 'Renamed' });
      await act(async () => {
        await manager?.saveSettings(row);
      });
      assert.deepEqual(saves, [{ id: 'alpha', draft: { name: 'Renamed' } }]);
      assert.equal(loadCount, 2);
      assert.equal(manager?.savedSettingsId, 'alpha');
      assert.deepEqual(manager?.draftSettings['alpha'], { name: 'Saved' });

      // Failed persistence reports the error without saving state.
      failSave = true;
      await act(async () => {
        manager?.setSettingValue('alpha', 'name', 'Broken');
      });
      await act(async () => {
        await manager?.saveSettings(row);
      });
      assert.match(manager?.error ?? '', /save failed/);
      assert.equal(manager?.savedSettingsId, null);
      failSave = false;

      // Busy action errors are captured and busyId resets.
      await act(async () => {
        await manager?.runEntityAction('alpha', async () => {
          throw new Error('toggle rejected');
        });
      });
      assert.match(manager?.error ?? '', /toggle rejected/);
      assert.equal(manager?.busyId, null);

      // Preview then install; install refreshes rows and clears the path.
      await act(async () => {
        manager?.updateInstallPath('/tmp/demo-plugin');
      });
      await act(async () => {
        await manager?.runInstall(true);
      });
      assert.deepEqual(previews, [{ source: '/tmp/demo-plugin', overwrite: false }]);
      assert.deepEqual(manager?.preview, { id: 'preview-plugin' });
      await act(async () => {
        await manager?.runInstall(false);
      });
      assert.deepEqual(installed, [{ source: '/tmp/demo-plugin', overwrite: false }]);
      assert.equal(loadCount, 3);
      assert.equal(manager?.installPath, '');
      assert.equal(manager?.preview, null);
    } finally {
      act(() => root.unmount());
    }
  });
});
