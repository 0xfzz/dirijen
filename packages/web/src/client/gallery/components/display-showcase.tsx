import type { DisplayInput, DisplayUnit } from '@dirijen/web-sdk/display';
import { createDisplayAdapter } from '@dirijen/web-sdk/display';
import { Badge } from '@dirijen/web-sdk/ui';
import { DisplayAdapterProvider, DisplayTarget, defaultDisplayAdapter } from '../../display/adapter.tsx';
import { DisplayRenderer } from '../../display/renderer.tsx';
import { GallerySection } from '../gallery-primitives.tsx';

/**
 * A single `DisplayUnit` exercising every `DisplayNode` variant, so the gallery
 * proves the renderer maps each one to a themed primitive.
 */
const SAMPLE_DISPLAY_UNIT: DisplayUnit = {
  id: 'gallery:display',
  sourcePluginId: 'gallery',
  title: 'Unified Display Unit',
  subtitle: 'Every declarative DisplayNode rendered with SDK ui primitives.',
  badge: { label: 'DisplayRenderer', tone: 'info' },
  collapsible: { defaultOpen: true, summary: 'Declarative body (collapsible)' },
  body: [
    { type: 'text', text: 'Plain text node — escaped React children, never innerHTML.' },
    { type: 'text', text: 'const answer = 42;', mono: true },
    {
      type: 'markdown',
      content: 'Markdown node with **bold**, `code`, and a [link](https://example.com).',
    },
    {
      type: 'code',
      code: 'export function greet(name: string): string {\n  return ["Hello", name].join(", ");\n}',
      language: 'ts',
      filename: 'greet.ts',
    },
    { type: 'diff', patch: '@@ -1,2 +1,2 @@\n-const a = 1;\n+const a = 2;', path: 'src/value.ts' },
    {
      type: 'facts',
      items: [
        { label: 'Adapter', value: 'alpha' },
        { label: 'Context window', value: '128k', mono: true },
      ],
    },
    {
      type: 'table',
      columns: ['Kind', 'Count'],
      rows: [
        ['text', '3'],
        ['tool_call', '1'],
      ],
    },
    { type: 'status', label: 'Streaming', tone: 'info', pulse: true },
    {
      type: 'card',
      title: 'Nested card node',
      description: 'Card children are rendered recursively.',
      children: [{ type: 'text', text: 'Card body content.' }],
    },
    {
      type: 'group',
      direction: 'row',
      gap: 'sm',
      children: [
        { type: 'status', label: 'ok', tone: 'success' },
        { type: 'status', label: 'warn', tone: 'warning' },
      ],
    },
    {
      type: 'media',
      kind: 'image',
      name: 'swatch.svg',
      // A 1x1 pixel sample rendered as a stray dot; a real-size swatch keeps the node legible.
      url: `data:image/svg+xml,${encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="48" viewBox="0 0 96 48"><rect width="96" height="48" rx="8" fill="#9ca3af"/></svg>',
      )}`,
    },
    { type: 'custom', render: () => <Badge variant="outline">custom node (plugin React)</Badge> },
  ],
  actions: [
    { id: 'primary', label: 'Primary action', kind: 'primary' },
    { id: 'danger', label: 'Danger action', kind: 'danger' },
  ],
};

/** A synthetic input no built-in translator claims, so a plugin translator runs. */
const SAMPLE_PLUGIN_INPUT: DisplayInput = {
  id: 'gallery:plugin',
  domain: 'plugin.gallery',
  kind: 'demo',
  surface: 'transcript',
  payload: undefined,
  context: { compact: false },
};

/** The default chain plus a plugin translator at priority 100 that runs first. */
const galleryDisplayAdapter = createDisplayAdapter([
  ...defaultDisplayAdapter.translators,
  {
    id: 'gallery:plugin-translator',
    pluginId: 'gallery-plugin',
    priority: 100,
    domains: ['plugin.gallery'],
    translate: (input, next) => {
      // A real plugin would enrich or wrap `next()`; here we show it running first.
      next();
      return {
        id: input.id,
        sourcePluginId: 'gallery-plugin',
        title: 'Plugin-translated unit',
        badge: { label: 'priority 100', tone: 'success' },
        body: [
          { type: 'text', text: 'A plugin translator ran first, then delegated via next().' },
          {
            type: 'facts',
            items: [
              { label: 'domain', value: String(input.domain), mono: true },
              { label: 'kind', value: input.kind, mono: true },
            ],
          },
        ],
      };
    },
  },
]);

export function DisplayShowcase({ matches }: { matches: (text: string) => boolean }) {
  if (!matches('display renderer adapter translator plugin unit node')) return null;
  return (
    <GallerySection
      id="composed-display"
      title="Unified Display Renderer"
      description="renderer.tsx + adapter.tsx — every DisplayNode variant, plus a plugin translator at priority 100 routed through DisplayTarget."
    >
      <div className="space-y-4">
        <DisplayRenderer unit={SAMPLE_DISPLAY_UNIT} />
        <DisplayAdapterProvider adapter={galleryDisplayAdapter}>
          <DisplayTarget input={SAMPLE_PLUGIN_INPUT} fallback={<div />} />
        </DisplayAdapterProvider>
      </div>
    </GallerySection>
  );
}
