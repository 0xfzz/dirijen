import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createClientPluginSdk,
  executeCommand,
  getActionsForLocation,
  getHostStore,
  getRegisteredCommand,
  getRegisteredInspectorPanels,
  overlayPageExtensionPoint,
  registerLauncherSurface,
} from '../src/client/index.ts';
import { createHttpTransport } from '../src/client/runtime/http-transport.ts';
import { createDisplayAdapter } from '../src/display/registry.ts';
import { createPluginApp, guardPluginRoute, HttpError } from '../src/server/index.ts';

test('createPluginApp shapes HttpError and hides unexpected failures', async () => {
  const errors: unknown[] = [];
  const app = createPluginApp({ onError: (error) => errors.push(error) });
  app.get('/conflict', () => {
    throw new HttpError(409, 'CONFLICT', 'already running', 'stop it first');
  });
  app.get('/boom', () => {
    throw new Error('internal secret');
  });

  const conflict = await app.request('http://example.com/conflict');
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), {
    error: { code: 'CONFLICT', message: 'already running', hint: 'stop it first' },
  });

  const boom = await app.request('http://example.com/boom');
  assert.equal(boom.status, 500);
  assert.deepEqual(await boom.json(), {
    error: { code: 'INTERNAL', message: 'internal server error' },
  });
  assert.equal(errors.length, 1);
  assert.equal((errors[0] as Error).message, 'internal secret');
});

test('guardPluginRoute preserves HttpError and maps unknown failures to 502 PLUGIN_FAILED', async () => {
  assert.equal(await guardPluginRoute(async () => 42), 42);

  await assert.rejects(
    guardPluginRoute(async () => {
      throw new HttpError(409, 'CONFLICT', 'busy');
    }),
    (error: unknown) => error instanceof HttpError && error.status === 409 && error.code === 'CONFLICT',
  );

  await assert.rejects(
    guardPluginRoute(async () => {
      throw new Error('route failed');
    }),
    (error: unknown) =>
      error instanceof HttpError &&
      error.status === 502 &&
      error.code === 'PLUGIN_FAILED' &&
      error.message === 'route failed',
  );
});

test('registerLauncherSurface registers and disposes all launcher contributions', async () => {
  const sdk = createClientPluginSdk({
    displayAdapter: createDisplayAdapter(),
    pluginId: 'launcher-test',
  });
  let opened = 0;
  const dispose = registerLauncherSurface(sdk, {
    page: {
      id: 'launcher-test',
      path: '/launcher-test',
      title: 'Launcher Test',
      render: () => null,
    },
    panel: {
      id: 'launcher-test:panel',
      title: 'Launcher Test',
      description: 'Test panel',
      renderIcon: () => null,
      renderBody: () => null,
    },
    command: {
      id: 'launcher-test.open',
      title: 'Open launcher test',
      handler: () => {
        opened += 1;
      },
    },
    keybinding: {
      commandId: 'launcher-test.open',
      key: 'mod+shift+t',
      allowInInput: false,
    },
    action: {
      id: 'launcher-test:action',
      location: 'sidebar.footer.menu',
      commandId: 'launcher-test.open',
      label: 'Launcher Test',
    },
  });

  try {
    assert.ok(overlayPageExtensionPoint.find('launcher-test'));
    assert.ok(getRegisteredInspectorPanels().some((panel) => panel.id === 'launcher-test:panel'));
    assert.ok(getRegisteredCommand('launcher-test.open'));
    assert.equal(
      getActionsForLocation('sidebar.footer.menu', {}, getHostStore().getState()).some(
        (entry) => entry.spec.id === 'launcher-test:action',
      ),
      true,
    );

    await executeCommand('launcher-test.open');
    assert.equal(opened, 1);
  } finally {
    dispose();
    sdk.disposeAll();
  }

  assert.equal(overlayPageExtensionPoint.find('launcher-test'), undefined);
  assert.equal(
    getRegisteredInspectorPanels().some((panel) => panel.id === 'launcher-test:panel'),
    false,
  );
  assert.equal(getRegisteredCommand('launcher-test.open'), undefined);
  assert.equal(
    getActionsForLocation('sidebar.footer.menu', {}, getHostStore().getState()).some(
      (entry) => entry.spec.id === 'launcher-test:action',
    ),
    false,
  );
});

test('http transport exports remain usable with relative base URLs', () => {
  const transport = createHttpTransport({ baseUrl: 'http://localhost/' });
  assert.equal(transport.tokenizedUrl('/api/health'), 'http://localhost/api/health');
});
