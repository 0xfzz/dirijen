import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { createElement as h, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createClientPluginSdk, createClientRuntime, createMemoryStorage } from '../src/client/index.ts';
import { ClientRuntimeProvider } from '../src/client/plugins/react-context.ts';
import { isProtectedSurface, listSurfaces } from '../src/contracts/surfaces.ts';
import { defineSurface, Overridable } from '../src/ui/index.ts';

interface LabelProps {
  readonly label: string;
  readonly suffix?: string | undefined;
}

function Label({ label, suffix }: LabelProps): ReactNode {
  return h('li', null, `${label}${suffix ?? ''}`);
}

function harness() {
  const runtime = createClientRuntime({ storage: createMemoryStorage() });
  const rejected: string[] = [];
  runtime.errors.setHandlers({ onPluginError: (event) => rejected.push(event.error.message) });
  const sdk = createClientPluginSdk({
    runtime,
    pluginId: 'surface-test',
    capabilities: ['ui:override', 'ui:contribute', 'ui:pages', 'ui:slots'],
  });
  const render = (node: ReactNode): string =>
    renderToStaticMarkup(h(ClientRuntimeProvider, { runtime }, node));
  return { runtime, sdk, render, rejected };
}

const Row = defineSurface('sidebar.panes', Label);

test('a surface with no override renders the component and nothing around it', () => {
  const { runtime, render } = harness();
  try {
    assert.equal(render(h(Row, { label: 'a' })), '<li>a</li>');
    assert.equal(renderToStaticMarkup(h(Row, { label: 'a' })), '<li>a</li>');
  } finally {
    runtime.dispose();
  }
});

test('props edited on Original reach the component and untouched ones are kept', () => {
  const { runtime, sdk, render } = harness();
  try {
    const undo = sdk.ui.wrap('sidebar.panes', ({ Original }) => h(Original, { label: 'edited' }));
    assert.equal(render(h(Row, { label: 'a', suffix: '!' })), '<li>edited!</li>');
    undo();
    sdk.ui.wrap('sidebar.panes', ({ Original }) => h(Original));
    assert.equal(render(h(Row, { label: 'a', suffix: '!' })), '<li>a!</li>');
  } finally {
    runtime.dispose();
  }
});

test('a wrapper edits what a replacement receives, and the replacement edits the host', () => {
  const { runtime, sdk, render } = harness();
  try {
    sdk.ui.replace('sidebar.panes', (props) => {
      const { Original } = props as typeof props & { Original: (next: object) => ReactNode };
      return h(Original, { suffix: `+${String(props['label'])}` });
    });
    sdk.ui.wrap('sidebar.panes', ({ Original }) => h(Original, { label: 'w' }));
    assert.equal(render(h(Row, { label: 'a' })), '<li>w+w</li>');
  } finally {
    runtime.dispose();
  }
});

test('disable removes the surface and only that target changes version', () => {
  const { runtime, sdk, render } = harness();
  try {
    const undo = sdk.ui.disable('sidebar.panes');
    assert.equal(render(h(Row, { label: 'a' })), '');
    assert.equal(runtime.ui.versionOf('sidebar.panes'), 1);
    assert.equal(runtime.ui.versionOf('pane.bar'), 0);
    undo();
    assert.equal(runtime.ui.versionOf('sidebar.panes'), 2);
  } finally {
    runtime.dispose();
  }
});

test('an id may be derived from props', () => {
  const Page = defineSurface(
    (props: { readonly pageId: string }) => `page.${props.pageId}`,
    ({ pageId }) => h('main', null, pageId),
  );
  const { runtime, sdk, render } = harness();
  try {
    sdk.ui.replace('page.two', () => h('p', null, 'mine'));
    assert.equal(render(h(Page, { pageId: 'one' })), '<main>one</main>');
    assert.equal(render(h(Page, { pageId: 'two' })), '<p>mine</p>');
  } finally {
    runtime.dispose();
  }
});

test('protected surfaces reject wrap, replace, disable and id takeover, and say why', () => {
  const { runtime, sdk, render, rejected } = harness();
  const Login = defineSurface('app.login', Label);
  try {
    sdk.ui.wrap('app.login', () => h('b', null, 'no'));
    sdk.ui.replace('app.login', () => h('b', null, 'no'));
    sdk.ui.disable('app.login');
    sdk.pages.register({ id: 'plugins', path: 'plugins', render: () => 'no' });
    sdk.extensions.contribute('settings.section', {
      id: 'plugins',
      spec: { id: 'plugins', title: 'x', render: () => 'no' },
    });
    runtime.ui.registerComponentOverride({
      id: 'direct',
      targetId: 'app.login',
      mode: 'disable',
      priority: 0,
      pluginId: 'surface-test',
    });
    assert.equal(render(h(Login, { label: 'sign in' })), '<li>sign in</li>');
    assert.equal(runtime.extensions.points.overlayPage.find('plugins'), undefined);
    assert.equal(runtime.extensions.points.settingsSection.find('plugins'), undefined);
    assert.equal(rejected.length, 5);
    assert.match(rejected[0] ?? '', /app\.login.*protected/);
  } finally {
    runtime.dispose();
  }
});

test('Overridable also merges edited props and keeps its target wrapper', () => {
  const { runtime, sdk, render } = harness();
  try {
    sdk.ui.wrap('plugin.own.target', ({ Original }) => h(Original, { label: 'edited' }));
    const markup = render(
      h(Overridable, {
        id: 'plugin.own.target',
        props: { label: 'a', suffix: '?' },
        fallback: (props) => h(Label, props as unknown as LabelProps),
      }),
    );
    assert.match(markup, /data-overridable-target="plugin\.own\.target"/);
    assert.match(markup, /<li>edited\?<\/li>/);
  } finally {
    runtime.dispose();
  }
});

test('the catalog lists each fixed surface once with its tier and protection', () => {
  const surfaces = listSurfaces();
  const ids = surfaces.map((surface) => surface.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(surfaces.every((surface) => surface.protected === isProtectedSurface(surface.id)));
  assert.equal(surfaces.find((surface) => surface.id === 'thread.header')?.tier, 'stable');
});

test('the surface reference documents every catalog id', async () => {
  const doc = await readFile(new URL('../docs/05-surfaces.md', import.meta.url), 'utf8');
  const missing = listSurfaces().filter(({ id }) => !doc.includes(`\`${id}\``));
  assert.deepEqual(missing, []);
});
