/**
 * Code-fence renderer seam (plan T-05, gap G-03): a plugin claims a fence language and draws it;
 * an unclaimed language, a renderer that throws, and raw HTML all keep the built-in behaviour.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { codeFenceExtensionPoint } from '@dirijen/web-sdk/client';
import { TooltipProvider } from '@dirijen/web-sdk/ui';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from '../src/client/transcript/markdown.tsx';
import { withDom } from './dom-host.ts';

const render = (text: string): string =>
  renderToStaticMarkup(React.createElement(TooltipProvider, null, React.createElement(Markdown, { text })));

const claim = (id: string, languages: readonly string[], draw: (code: string) => React.ReactNode) =>
  codeFenceExtensionPoint.contribute({
    id,
    pluginId: 'probe-fence',
    layer: 'user',
    priority: 10,
    spec: { id, priority: 10, languages, render: ({ code }) => draw(code) },
  });

const FENCE = '```mermaid\ngraph TD; A-->B\n```';

test('a claimed language is drawn by the plugin; other languages keep the built-in block', () => {
  const dispose = claim('probe-mermaid', ['Mermaid'], (code) =>
    React.createElement('figure', { 'data-ui': 'probe-diagram' }, `diagram:${code.trim()}`),
  );
  try {
    const html = render(FENCE);
    assert.match(html, /data-ui="probe-diagram"/);
    assert.match(html, /diagram:graph TD; A--&gt;B/);
    assert.doesNotMatch(html, /Copy code/, 'the plugin replaces the built-in block');
    assert.match(render('```ts\nconst x = 1;\n```'), /Copy code/, 'an unclaimed language is untouched');
  } finally {
    dispose();
  }
  assert.match(render(FENCE), /Copy code/, 'disposing the contribution restores the built-in block');
});

test('a renderer that throws falls back to the built-in block (client render, error boundary)', async () => {
  const dispose = claim('probe-broken', ['mermaid'], () => {
    throw new Error('renderer crashed');
  });
  const realError = console.error;
  console.error = () => undefined; // React logs the caught render error; the test asserts the fallback instead.
  try {
    await withDom(async (win) => {
      const host = win.document.createElement('div');
      win.document.body.appendChild(host);
      const root = createRoot(host as unknown as Parameters<typeof createRoot>[0]);
      await act(async () => {
        root.render(
          React.createElement(TooltipProvider, null, React.createElement(Markdown, { text: FENCE })),
        );
      });
      assert.match(host.innerHTML, /Copy code/);
      assert.match(host.textContent ?? '', /graph TD/);
      await act(async () => root.unmount());
    });
  } finally {
    console.error = realError;
    dispose();
  }
});

test('a plugin cannot inject raw HTML through a fence: strings stay text', () => {
  const dispose = claim('probe-html', ['mermaid'], () => '<img src=x onerror=alert(1)>');
  try {
    const html = render(FENCE);
    assert.doesNotMatch(html, /<img /);
    assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  } finally {
    dispose();
  }
});
