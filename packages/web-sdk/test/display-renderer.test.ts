import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { type ClientRuntime, createClientRuntime, createMemoryStorage } from '../src/client/index.ts';
import { ClientRuntimeProvider } from '../src/client/plugins/react-context.ts';
import { createDisplayAdapter } from '../src/display/registry.ts';
import type {
  DisplayErrorEvent,
  DisplayNode,
  DisplayNodeRenderer,
  DisplayTranslator,
  DisplayUnit,
} from '../src/display/types.ts';
import { DisplayRenderer } from '../src/ui/runtime/display-renderer.tsx';

function freshRuntime(options: Parameters<typeof createClientRuntime>[0] = {}): ClientRuntime {
  return createClientRuntime({ storage: createMemoryStorage(), ...options });
}

function renderWith(runtime: ClientRuntime, node: ReturnType<typeof h>): string {
  try {
    return renderToStaticMarkup(h(ClientRuntimeProvider, { runtime }, node));
  } finally {
    runtime.dispose();
  }
}

function renderUnit(runtime: ClientRuntime, unit: DisplayUnit): string {
  return renderWith(runtime, h(DisplayRenderer, { unit }));
}

function customNode(value: Record<string, unknown>): DisplayNode {
  return value as unknown as DisplayNode;
}

test('display renderer: built-in node renderers keep their markup and behavior', () => {
  const unit: DisplayUnit = {
    id: 'parity-unit',
    sourcePluginId: 'builtin',
    body: [
      { type: 'text', text: 'hello-text', mono: true },
      { type: 'markdown', content: 'hello-markdown' },
      { type: 'code', code: 'const x = 1;', language: 'ts', filename: 'x.ts' },
      { type: 'diff', newText: '+new', path: 'x.ts' },
      { type: 'facts', items: [{ label: 'Branch', value: 'main' }] },
      { type: 'table', columns: ['Col'], rows: [['Cell']] },
      { type: 'status', label: 'Running', tone: 'info', pulse: true },
      {
        type: 'card',
        title: 'Card title',
        description: 'Card description',
        children: [{ type: 'text', text: 'card-child' }],
      },
      {
        type: 'group',
        direction: 'row',
        gap: 'sm',
        children: [{ type: 'text', text: 'group-child' }],
      },
      { type: 'media', kind: 'image', url: 'https://example.com/a.png', name: 'a.png' },
      { type: 'media', kind: 'audio', url: 'https://example.com/a.mp3', name: 'a.mp3' },
      { type: 'media', kind: 'video', url: 'https://example.com/a.mp4', name: 'a.mp4' },
      { type: 'media', kind: 'pdf', url: 'https://example.com/a.pdf', name: 'a.pdf' },
      { type: 'custom', render: () => h('span', { 'data-custom': 'true' }, 'custom-node') },
    ],
  };

  const html = renderUnit(freshRuntime(), unit);
  assert.match(html, /data-node="text"/);
  assert.match(html, /hello-text/);
  assert.match(html, /data-node="markdown"/);
  assert.match(html, /hello-markdown/);
  assert.match(html, /data-node="code"/);
  assert.match(html, /x\.ts/);
  assert.match(html, /data-node="diff"/);
  assert.match(html, /\+new/);
  assert.match(html, /Branch/);
  assert.match(html, /data-node="table"/);
  assert.match(html, /Cell/);
  assert.match(html, /Running/);
  assert.match(html, /data-node="card"/);
  assert.match(html, /Card title/);
  assert.match(html, /card-child/);
  assert.match(html, /data-node="group"/);
  assert.match(html, /group-child/);
  assert.match(html, /data-media="image"/);
  assert.match(html, /data-media="audio"/);
  assert.match(html, /data-media="video"/);
  assert.match(html, /data-media="pdf"/);
  assert.match(html, /data-custom="true"/);
  assert.match(html, /custom-node/);
});

test('display renderer: explicit enhancer props isolate renderers and do not mutate runtime enhancers', () => {
  const runtime = freshRuntime({
    displayEnhancers: {
      renderMarkdown: (content) => h('em', null, `runtime:${content}`),
      renderCodeLine: (line) => h('span', { 'data-line': 'runtime' }, line),
      renderDiff: ({ patch }) => h('pre', { 'data-diff': 'runtime' }, patch ?? ''),
    },
  });
  const unit: DisplayUnit = {
    id: 'enhancer-unit',
    sourcePluginId: 'builtin',
    body: [
      { type: 'markdown', content: 'md' },
      { type: 'code', code: 'a\nb', language: 'ts' },
      { type: 'diff', patch: '+diff', path: 'a.ts' },
    ],
  };
  const render = (node: ReturnType<typeof h>) =>
    renderToStaticMarkup(h(ClientRuntimeProvider, { runtime }, node));

  try {
    const htmlA = render(
      h(DisplayRenderer, {
        unit,
        enhancers: {
          renderMarkdown: (content) => h('strong', null, `A:${content}`),
          renderCodeLine: (line) => h('i', null, `A:${line}`),
          renderDiff: ({ patch }) => h('pre', { 'data-diff': 'A' }, patch ?? ''),
        },
      }),
    );
    const htmlB = render(
      h(DisplayRenderer, {
        unit,
        enhancers: {
          renderMarkdown: (content) => h('b', null, `B:${content}`),
          renderCodeLine: (line) => h('u', null, `B:${line}`),
          renderDiff: ({ patch }) => h('pre', { 'data-diff': 'B' }, patch ?? ''),
        },
      }),
    );
    const htmlRuntime = render(h(DisplayRenderer, { unit }));

    assert.match(htmlA, /<strong>A:md<\/strong>/);
    assert.match(htmlA, /<i>A:a<\/i>/);
    assert.match(htmlA, /<i>A:b<\/i>/);
    assert.match(htmlA, /data-diff="A"/);
    assert.doesNotMatch(htmlA, /runtime:md/);
    assert.doesNotMatch(htmlA, /data-diff="runtime"/);

    assert.match(htmlB, /<b>B:md<\/b>/);
    assert.match(htmlB, /<u>B:a<\/u>/);
    assert.match(htmlB, /data-diff="B"/);
    assert.doesNotMatch(htmlB, /A:md/);
    assert.doesNotMatch(htmlB, /data-line="runtime"/);

    assert.match(htmlRuntime, /<em>runtime:md<\/em>/);
    assert.match(htmlRuntime, /data-line="runtime"/);
    assert.match(htmlRuntime, /data-diff="runtime"/);
    assert.doesNotMatch(htmlRuntime, /A:md|B:md/);
  } finally {
    runtime.dispose();
  }
});

test('display renderer: plugin-registered node types render through props and runtime registry, including built-in overrides', () => {
  const unit: DisplayUnit = {
    id: 'plugin-node-unit',
    sourcePluginId: 'plugin-user',
    body: [customNode({ type: 'sparkline', points: [1, 2, 3] }), customNode({ type: 'badge', label: 'New' })],
  };
  const contexts: string[] = [];
  const nodeRenderers = {
    sparkline: ({
      node,
      ctx,
    }: {
      readonly node: DisplayNode;
      readonly ctx: { readonly unit: DisplayUnit };
    }) => {
      contexts.push(ctx.unit.id);
      const points = (node as unknown as { readonly points: readonly number[] }).points;
      return h('span', { 'data-node': 'sparkline' }, points.join(','));
    },
    badge: {
      pluginId: 'plugin-renderer',
      renderer: (({ node }: { readonly node: DisplayNode }) =>
        h(
          'span',
          { 'data-node': 'badge' },
          (node as unknown as { readonly label: string }).label,
        )) as DisplayNodeRenderer,
    },
  };

  const propsHtml = renderWith(freshRuntime(), h(DisplayRenderer, { unit, nodeRenderers }));
  assert.match(propsHtml, /data-node="sparkline"/);
  assert.match(propsHtml, /1,2,3/);
  assert.match(propsHtml, /data-node="badge"/);
  assert.match(propsHtml, />New</);
  assert.deepEqual(contexts, ['plugin-node-unit']);

  const runtime = freshRuntime();
  try {
    const stop = runtime.display.registerNodeRenderer(
      'sparkline',
      ({ node }) =>
        h(
          'span',
          { 'data-node': 'runtime-sparkline' },
          (node as unknown as { readonly points: readonly number[] }).points.join('-'),
        ),
      { pluginId: 'plugin-runtime-renderer' },
    );
    const runtimeHtml = renderToStaticMarkup(
      h(
        ClientRuntimeProvider,
        { runtime },
        h(DisplayRenderer, {
          unit: { ...unit, body: customNode({ type: 'sparkline', points: [4, 5] }) },
        }),
      ),
    );
    assert.match(runtimeHtml, /data-node="runtime-sparkline"/);
    assert.match(runtimeHtml, /4-5/);

    const overrideHtml = renderToStaticMarkup(
      h(
        ClientRuntimeProvider,
        { runtime },
        h(DisplayRenderer, {
          unit: {
            id: 'override-unit',
            sourcePluginId: 'builtin',
            body: { type: 'text', text: 'original' },
          },
          nodeRenderers: {
            text: ({ node }) => h('mark', null, (node as Extract<DisplayNode, { type: 'text' }>).text),
          },
        }),
      ),
    );
    assert.match(overrideHtml, /<mark>original<\/mark>/);

    stop();
    const afterStopHtml = renderToStaticMarkup(
      h(
        ClientRuntimeProvider,
        { runtime },
        h(DisplayRenderer, {
          unit: { ...unit, body: customNode({ type: 'sparkline', points: [4, 5] }) },
        }),
      ),
    );
    assert.doesNotMatch(afterStopHtml, /runtime-sparkline/);
    assert.doesNotMatch(afterStopHtml, />4-5</);
  } finally {
    runtime.dispose();
  }
});

test('display renderer: translator failures report through the owning runtime error hook with pluginId', () => {
  const events: DisplayErrorEvent[] = [];
  const builtIn: DisplayTranslator = {
    id: 'builtin',
    pluginId: 'builtin',
    priority: 0,
    translate: () => ({
      id: 'u',
      sourcePluginId: 'builtin',
      title: 'safe',
      body: { type: 'text', text: 'safe' },
    }),
  };
  const exploding: DisplayTranslator = {
    id: 'exploding',
    pluginId: 'plugin-translator',
    priority: 10,
    translate: () => {
      throw new Error('translator boom');
    },
  };
  const adapter = createDisplayAdapter([builtIn, exploding]);
  const runtime = freshRuntime({ displayAdapter: adapter });
  runtime.errors.setHandlers({ onPluginError: (event) => events.push(event) });
  try {
    const result = adapter.translate({
      id: 'input-1',
      domain: 'transcript.block',
      kind: 'text',
      surface: 'transcript',
      payload: null,
      context: { compact: false },
    });
    assert.equal(result?.title, 'safe');
    assert.equal(events.length, 1);
    assert.equal(events[0]?.pluginId, 'plugin-translator');
    assert.equal(events[0]?.error.message, 'translator boom');
  } finally {
    runtime.dispose();
  }
});

test('display renderer: node renderer and unknown-node failures report through injected onError without hiding siblings', () => {
  const events: DisplayErrorEvent[] = [];
  const unit: DisplayUnit = {
    id: 'error-unit',
    sourcePluginId: 'unit-plugin',
    body: [
      { type: 'text', text: 'before' },
      customNode({ type: 'boom' }),
      customNode({ type: 'missing-type' }),
      { type: 'text', text: 'after' },
    ],
  };
  const html = renderWith(
    freshRuntime(),
    h(DisplayRenderer, {
      unit,
      nodeRenderers: {
        boom: {
          pluginId: 'plugin-node',
          renderer: () => {
            throw new Error('node boom');
          },
        },
      },
      onError: (event: DisplayErrorEvent) => events.push(event),
    }),
  );

  assert.match(html, /before/);
  assert.match(html, /after/);
  assert.equal(events.length, 2);
  assert.equal(events[0]?.pluginId, 'plugin-node');
  assert.equal(events[0]?.error.message, 'node boom');
  assert.equal(events[1]?.pluginId, 'unit-plugin');
  assert.match(events[1]?.error.message ?? '', /missing-type/);
});

test('display renderer: node renderer failures fall back to runtime error handlers when no onError prop is supplied', () => {
  const runtime = freshRuntime();
  const events: DisplayErrorEvent[] = [];
  runtime.errors.setHandlers({ onPluginError: (event) => events.push(event) });
  runtime.display.registerNodeRenderer(
    'boom',
    () => {
      throw new Error('runtime node boom');
    },
    { pluginId: 'plugin-runtime-node' },
  );
  try {
    const html = renderToStaticMarkup(
      h(
        ClientRuntimeProvider,
        { runtime },
        h(DisplayRenderer, {
          unit: {
            id: 'runtime-node-unit',
            sourcePluginId: 'unit-plugin',
            body: { type: 'boom' },
          },
        }),
      ),
    );
    assert.equal(html.includes('runtime-node-unit'), true);
    assert.equal(events.length, 1);
    assert.equal(events[0]?.pluginId, 'plugin-runtime-node');
    assert.equal(events[0]?.error.message, 'runtime node boom');
  } finally {
    runtime.dispose();
  }
});
