import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Block, Message } from '@dirijen/web-sdk';
import { createClientRuntime, type ToolRendererSpec } from '@dirijen/web-sdk/client';
import { ClientRuntimeProvider } from '@dirijen/web-sdk/client/plugins/react';
import { AnimatedCollapsibleContent, Collapsible, LiveAppear } from '@dirijen/web-sdk/ui';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DisplaySessionProvider } from '../src/client/display/target.tsx';
import { MessageRow } from '../src/client/thread/transcript-message-row.tsx';
import { summarizeActivityGroup } from '../src/client/thread/transcript-segments.ts';
import { TaskBlockView } from '../src/client/transcript/task-block.tsx';
import { ToolMediaGallery } from '../src/client/transcript/tool-bodies/media-gallery.tsx';
import { ToolText } from '../src/client/transcript/tool-bodies/parts.tsx';
import { ToolCallBlockView } from '../src/client/transcript/tool-call-block.tsx';
import { resolveCanonicalToolModel } from '../src/client/transcript/tool-presenter.ts';

const HERE = new URL('.', import.meta.url).pathname;
type ToolCallBlock = Extract<Block, { type: 'tool_call' }>;
const toolBlock = (overrides: Partial<ToolCallBlock> & { id: string }): ToolCallBlock =>
  ({
    type: 'tool_call',
    name: 'tool',
    status: 'ok',
    ...overrides,
  }) as ToolCallBlock;

const message = (blocks: Block[]): Message =>
  ({
    id: 'msg_1',
    sessionId: 'ses_1',
    seq: 1,
    at: 1_700_000_000_000,
    role: 'assistant',
    blocks,
  }) as Message;

test('ActivityGroup stays neutral when one child fails and failed child keeps destructive styling', () => {
  const html = renderToStaticMarkup(
    h(MessageRow, {
      message: message([
        toolBlock({
          id: 'ok1',
          name: 'read',
          activity: { operation: 'read', subject: { type: 'file', path: 'src/a.ts' } },
        }),
        toolBlock({
          id: 'bad1',
          name: 'shell',
          status: 'failed',
          activity: {
            operation: 'shell',
            subject: { type: 'command', command: 'false' },
            error: 'command failed with status 1',
          },
        }),
        toolBlock({
          id: 'ok2',
          name: 'edit',
          activity: {
            operation: 'edit',
            changes: [{ path: 'src/b.ts', change: 'edit', unified: '@@ -1 +1 @@\n-a\n+b' }],
          },
        }),
      ]) as never,
    }),
  );
  const groupStart = html.indexOf('data-block="activity_group"');
  assert.ok(groupStart >= 0, 'three activity blocks group');
  const groupOpen = html.slice(groupStart, html.indexOf('>', groupStart) + 1);
  assert.equal(groupOpen.includes('destructive'), false, 'group container stays neutral');
  assert.match(html, /data-status="failed"/);
  assert.match(html, /1 failed/);
  assert.match(html, /border-destructive-border/);
  assert.ok(html.includes('command failed with status 1'), 'failed child auto-opens its error body');
});

test('ActivityGroup exposes a failed child beyond the show-more window', () => {
  const blocks: ToolCallBlock[] = Array.from({ length: 45 }, (_, index) =>
    toolBlock({
      id: `t${index}`,
      name: 'read',
      activity: { operation: 'read', subject: { type: 'file', path: `src/${index}.ts` } },
    }),
  );
  blocks[44] = toolBlock({
    id: 't44',
    name: 'shell',
    status: 'failed',
    activity: { operation: 'shell', error: 'late-failure-detail' },
  });
  const html = renderToStaticMarkup(h(MessageRow, { message: message(blocks) as never }));
  assert.ok(html.includes('late-failure-detail'), 'failed block is not hidden behind Show more');
});

test('canonical presenter renders operation-specific bodies without inline data', () => {
  const shellBlock = toolBlock({
    id: 'sh1',
    name: 'run',
    status: 'ok',
    output: 'partial',
    activity: {
      operation: 'shell',
      subject: { type: 'command', command: 'echo hi', cwd: '/workspace' },
      facts: [{ label: 'exit code', value: '2', mono: true }],
      content: [{ type: 'text', text: 'partial\nfull output' }],
    },
  });
  const shellModel = resolveCanonicalToolModel(shellBlock, 'ses_1');
  assert.ok(shellModel !== undefined);
  assert.equal(shellModel.operation, 'shell');
  assert.equal(shellModel.target, 'echo hi');
  assert.equal(shellModel.exitCode, '2');
  const ShellBody = shellModel.presenter.body;
  const shellHtml = renderToStaticMarkup(h(ShellBody, shellModel.bodyProps));
  assert.match(shellHtml, /\$ echo hi/);
  assert.ok(shellHtml.includes('full output'));
  assert.equal(shellHtml.includes('exit 2'), false, 'exit chip lives once in the card header');
  const cardHtml = renderToStaticMarkup(h(ToolCallBlockView, { block: shellBlock }));
  assert.equal(cardHtml.match(/exit 2/g)?.length, 1, 'canonical card renders one exit chip');

  const imageId = 'a'.repeat(64);
  const imageBlock = toolBlock({
    id: 'img1',
    name: 'read',
    status: 'ok',
    activity: {
      operation: 'read',
      label: 'Read image',
      subject: { type: 'file', path: 'shots/s.png' },
      content: [
        {
          type: 'media',
          mediaId: imageId,
          mediaType: 'image/webp',
          name: 's.png',
          width: 20,
          height: 10,
          bytes: 2048,
        },
      ],
    },
  });
  const imageModel = resolveCanonicalToolModel(imageBlock, 'ses_1');
  assert.ok(imageModel !== undefined);
  assert.equal(imageModel.target, 'shots/s.png');
  assert.equal(imageModel.imageCount, 1);
  const ReadBody = imageModel.presenter.body;
  const imageHtml = renderToStaticMarkup(h(ReadBody, imageModel.bodyProps));
  assert.ok(imageHtml.includes(`/api/media/${imageId}`));
  assert.match(imageHtml, /aria-label="Open image s\.png"/);
  assert.equal(imageHtml.includes('data:image/'), false);
  const galleryHtml = renderToStaticMarkup(
    h(ToolMediaGallery, {
      media: [{ mediaId: imageId, mediaType: 'image/webp', name: 's.png', width: 20, height: 10 }],
    }),
  );
  assert.ok(galleryHtml.includes('data-block="tool-media-gallery"'));

  const editBlock = toolBlock({
    id: 'ed1',
    name: 'edit',
    status: 'ok',
    activity: {
      operation: 'edit',
      changes: [
        {
          path: 'src/a.ts',
          change: 'edit',
          unified: '@@ -1 +1 @@\n-old\n+new',
          addedLines: 1,
          removedLines: 1,
        },
      ],
    },
  });
  const editModel = resolveCanonicalToolModel(editBlock, 'ses_1');
  assert.ok(editModel !== undefined);
  const EditBody = editModel.presenter.body;
  const editHtml = renderToStaticMarkup(h(EditBody, editModel.bodyProps));
  assert.ok(editHtml.includes('src/a.ts'));
  assert.ok(editHtml.includes('data-diff-kind="add"'));
  assert.ok(editHtml.includes('>new<'));

  const searchBlock = toolBlock({
    id: 'se1',
    name: 'search',
    status: 'ok',
    activity: {
      operation: 'search',
      subject: { type: 'search', query: 'needle', glob: '*.ts' },
      content: [{ type: 'text', text: 'src/a.ts:1: needle here' }],
    },
  });
  const searchModel = resolveCanonicalToolModel(searchBlock, 'ses_1');
  assert.ok(searchModel !== undefined);
  const SearchBody = searchModel.presenter.body;
  const searchHtml = renderToStaticMarkup(h(SearchBody, searchModel.bodyProps));
  assert.ok(searchHtml.includes('needle (*.ts)'));
  assert.ok(searchHtml.includes('src/a.ts:1: needle here'));
});

test('legacy fallback renders old persisted tool blocks without canonical activity', () => {
  const legacy = toolBlock({
    id: 'legacy1',
    name: 'Bash',
    kind: 'execute',
    title: 'npm test',
    status: 'failed',
    input: { command: 'npm test' },
    output: 'legacy failure output',
  });
  const html = renderToStaticMarkup(h(ToolCallBlockView, { block: legacy }));
  assert.ok(html.includes('legacy failure output'));
  assert.ok(html.includes('data-block="tool_call"'));
});

test('canonical tool presentation derives dynamic MCP names for new and persisted blocks', () => {
  const persisted = toolBlock({
    id: 'mcp_canonical',
    name: 'mcp__acme_inventory__reserve_item',
    status: 'ok',
    activity: {
      operation: 'other',
      nativeName: 'mcp__acme_inventory__reserve_item',
    },
  });
  const model = resolveCanonicalToolModel(persisted, 'ses_1');
  assert.ok(model !== undefined);
  assert.equal(model.operation, 'mcp');
  assert.equal(model.action, 'acme_inventory / reserve_item');
  const rendered = renderToStaticMarkup(h(ToolCallBlockView, { block: persisted }));
  assert.ok(rendered.includes('acme_inventory / reserve_item'));
  assert.equal(rendered.includes('>Tool<'), false);

  const rawLabel = toolBlock({
    id: 'mcp_raw_label',
    name: 'mcp__tracker__list_issues',
    status: 'ok',
    activity: {
      operation: 'mcp',
      label: 'mcp__tracker__list_issues',
      nativeName: 'mcp__tracker__list_issues',
    },
  });
  assert.equal(resolveCanonicalToolModel(rawLabel, 'ses_1')?.action, 'tracker / list_issues');

  const unknown = toolBlock({
    id: 'unknown_dynamic',
    name: 'custom_widget',
    status: 'ok',
    activity: { operation: 'other', nativeName: 'custom_widget' },
  });
  assert.equal(resolveCanonicalToolModel(unknown, 'ses_1')?.action, 'custom_widget');
});

test('canonical activity operation breakdown feeds group summaries', () => {
  const summary = summarizeActivityGroup([
    toolBlock({ id: '1', name: 'anything', activity: { operation: 'read' } }),
    toolBlock({ id: '2', name: 'anything', activity: { operation: 'read' } }),
    toolBlock({ id: '3', name: 'anything', activity: { operation: 'edit' } }),
    toolBlock({ id: '4', name: 'anything', activity: { operation: 'shell' } }),
  ]);
  assert.equal(summary.label, 'Worked through 4 tools (2 read, 1 edit, 1 shell)');

  const persistedMcp = summarizeActivityGroup([
    toolBlock({
      id: 'm1',
      name: 'mcp__acme_inventory__reserve_item',
      activity: { operation: 'other', nativeName: 'mcp__acme_inventory__reserve_item' },
    }),
    toolBlock({
      id: 'm2',
      name: 'mcp__tracker__list_issues',
      activity: { operation: 'mcp', nativeName: 'mcp__tracker__list_issues' },
    }),
    toolBlock({
      id: 'm3',
      name: 'mcp__docs__search',
      activity: { operation: 'mcp', nativeName: 'mcp__docs__search' },
    }),
  ]);
  assert.equal(persistedMcp.label, 'Worked through 3 tools (3 mcp)');
});

test('motion primitives use shared token classes and stay static on initial open/history', async () => {
  const liveHtml = renderToStaticMarkup(
    h(LiveAppear, { live: true, appearKey: 'live-1' }, h('span', null, 'new')),
  );
  assert.match(liveHtml, /data-live="true"/);
  assert.match(liveHtml, /ui-live-enter/);
  const historyHtml = renderToStaticMarkup(
    h(LiveAppear, { live: false, appearKey: 'old-1' }, h('span', null, 'old')),
  );
  assert.equal(historyHtml.includes('ui-live-enter'), false);
  const openHtml = renderToStaticMarkup(
    h(Collapsible, { defaultOpen: true }, h(AnimatedCollapsibleContent, null, 'body')),
  );
  assert.match(openHtml, /ui-collapsible-animated/);
  assert.match(openHtml, /data-state="open"/);
  assert.equal(openHtml.includes('data-entering'), false, 'initial-open renders without enter animation');

  const globals = await readFile(join(HERE, '..', 'src', 'client', 'styles', 'globals.css'), 'utf8');
  assert.match(globals, /\.ui-collapsible-animated/);
  assert.match(globals, /var\(--duration-normal\)/);
  assert.match(globals, /prefers-reduced-motion: reduce/);
  const pluginTokens = await readFile(
    join(HERE, '..', '..', 'web-sdk', 'src', 'ui', 'styles', 'plugin-tokens.css'),
    'utf8',
  );
  assert.match(pluginTokens, /@keyframes ui-disclosure-open/);
  assert.match(pluginTokens, /@keyframes ui-live-enter/);
});

test('MCP and shell-fallback tool bodies always render structured input directly', () => {
  const mcpBlock = toolBlock({
    id: 'mcp_input_1',
    name: 'call_mcp_tool',
    status: 'ok',
    activity: {
      operation: 'mcp',
      label: 'dirijen-recall / recall_view',
      nativeName: 'call_mcp_tool',
      subject: { type: 'text', text: 'ses_demo (full)' },
      input: { sessionId: 'ses_demo', view: 'full' },
      facts: [
        { label: 'Server', value: 'dirijen-recall', mono: true },
        { label: 'Tool', value: 'recall_view', mono: true },
      ],
      content: [{ type: 'text', text: 'result-body' }],
    },
  });
  const mcpModel = resolveCanonicalToolModel(mcpBlock, 'ses_1');
  const McpBody = mcpModel.presenter.body;
  const mcpHtml = renderToStaticMarkup(h(McpBody, mcpModel.bodyProps));
  assert.ok(mcpHtml.includes('Input'));
  assert.ok(mcpHtml.includes('ses_demo'));
  assert.ok(mcpHtml.includes('result-body'));
  assert.ok(mcpHtml.includes('dirijen-recall'));

  const shellFallback = toolBlock({
    id: 'sh_fallback_1',
    name: 'custom_exec',
    status: 'ok',
    activity: {
      operation: 'shell',
      nativeName: 'custom_exec',
      input: { action: 'status', taskId: 'tsk_1' },
      content: [{ type: 'text', text: 'ok' }],
    },
  });
  const shellModel = resolveCanonicalToolModel(shellFallback, 'ses_1');
  const ShellBody = shellModel.presenter.body;
  const shellHtml = renderToStaticMarkup(h(ShellBody, shellModel.bodyProps));
  assert.ok(shellHtml.includes('Input'));
  assert.ok(shellHtml.includes('tsk_1'));
});

test('declarative ToolContent blocks render checklist, code, table, and markdown', () => {
  const block = toolBlock({
    id: 'decl_ui_1',
    name: 'sql_plan',
    status: 'ok',
    activity: {
      operation: 'other',
      label: 'Custom Report',
      nativeName: 'sql_plan',
      content: [
        {
          type: 'checklist',
          label: 'Steps',
          items: [
            { label: 'Plan', status: 'done' },
            { label: 'Run', status: 'in_progress', detail: 'executing query' },
          ],
        },
        { type: 'code', label: 'Query', language: 'sql', code: 'SELECT 1;' },
        { type: 'table', label: 'Rows', columns: ['id', 'status'], rows: [['j1', 'ok']] },
        { type: 'markdown', label: 'Notes', markdown: 'All checks **passed**.' },
      ],
    },
  });
  const model = resolveCanonicalToolModel(block, 'ses_1');
  const Body = model.presenter.body;
  const html = renderToStaticMarkup(h(Body, model.bodyProps));
  assert.ok(html.includes('data-block="tool-content-checklist"'));
  assert.ok(html.includes('1/2'));
  assert.ok(html.includes('data-block="tool-content-code"'));
  assert.ok(html.includes('SELECT'));
  assert.ok(html.includes('1'));
  assert.ok(html.includes('data-block="tool-content-table"'));
  assert.ok(html.includes('j1'));
  assert.ok(html.includes('data-block="tool-content-markdown"'));
  assert.ok(html.includes('passed'));
});

test('plugin registerToolRenderer customizes body/card scoped by adapterId with clean fallback', () => {
  const runtime = createClientRuntime();
  try {
    const spec: ToolRendererSpec = {
      id: 'acme:custom-card',
      adapterId: 'acme',
      nativeName: 'widget',
      mode: 'card',
      renderCard: ({ activity }) => h('div', { 'data-custom-card': 'true' }, activity.label ?? 'custom'),
    };
    const dispose = runtime.toolRenderers.register(spec, { pluginId: 'acme-plugin' });
    const block = toolBlock({
      id: 'w1',
      name: 'widget',
      status: 'ok',
      activity: { operation: 'other', label: 'Acme Widget', nativeName: 'widget' },
    });
    const matched = renderToStaticMarkup(
      h(
        ClientRuntimeProvider,
        { runtime },
        h(
          DisplaySessionProvider,
          { session: { id: 'ses_1', adapterId: 'acme' } as never },
          h(ToolCallBlockView, { block }),
        ),
      ),
    );
    assert.ok(matched.includes('data-custom-card="true"'));
    assert.ok(matched.includes('Acme Widget'));

    const unmatched = renderToStaticMarkup(
      h(
        ClientRuntimeProvider,
        { runtime },
        h(
          DisplaySessionProvider,
          { session: { id: 'ses_2', adapterId: 'other-adapter' } as never },
          h(ToolCallBlockView, { block }),
        ),
      ),
    );
    assert.equal(unmatched.includes('data-custom-card="true"'), false);
    assert.ok(unmatched.includes('data-block="tool_call"'));

    dispose();
    const afterDispose = renderToStaticMarkup(
      h(
        ClientRuntimeProvider,
        { runtime },
        h(
          DisplaySessionProvider,
          { session: { id: 'ses_1', adapterId: 'acme' } as never },
          h(ToolCallBlockView, { block }),
        ),
      ),
    );
    assert.equal(afterDispose.includes('data-custom-card="true"'), false);
  } finally {
    runtime.dispose();
  }
});

test('ToolText uses rolling tail window while streaming and first-N window when settled', () => {
  const lines = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join('\n');
  const liveHtml = renderToStaticMarkup(
    h(ToolText, {
      text: lines,
      bare: true,
      maxLines: 30,
      autoFollowTail: true,
      streaming: true,
    }),
  );
  assert.match(liveHtml, /line 71/);
  assert.match(liveHtml, /line 100/);
  assert.equal(liveHtml.includes('line 1\n'), false, 'streaming tail omits earliest lines');
  assert.match(liveHtml, /70 earlier lines/);
  assert.match(liveHtml, /data-slot="tool-text-live-footer"/);
  assert.match(liveHtml, /Live/);
  assert.equal(liveHtml.includes('Show more'), false);

  const settledHtml = renderToStaticMarkup(
    h(ToolText, {
      text: lines,
      bare: true,
      maxLines: 30,
      autoFollowTail: true,
      streaming: false,
    }),
  );
  assert.match(settledHtml, /line 1\n/);
  assert.match(settledHtml, /line 30/);
  assert.equal(settledHtml.includes('line 100'), false, 'settled preview starts from line 1');
  assert.equal(settledHtml.includes('data-slot="tool-text-live-footer"'), false);
  assert.match(settledHtml, /Show more \(70 more lines\)/);
});

test('running tool call uses present-tense shimmer and a single calm dot without header sheen', () => {
  const running = toolBlock({
    id: 'tc_calm_running_1',
    name: 'Bash',
    status: 'in_progress',
    title: 'bun test',
    input: { command: 'bun test' },
    output: 'line 1\nline 2\n',
  });
  const html = renderToStaticMarkup(h(ToolCallBlockView, { block: running, live: true }));
  assert.equal(html.includes('ui-progress-sheen'), false, 'header sweep sheen is removed');
  assert.match(html, /ui-text-shimmer/, 'running label uses calm text shimmer');
  assert.ok(html.includes('Running command'), 'running shell call uses present tense');
  const haloMatches = html.match(/pi-halo/g) ?? [];
  assert.equal(haloMatches.length, 1, 'only one pulsing halo renders on a running tool call');

  const settled = toolBlock({
    id: 'tc_calm_settled_1',
    name: 'Bash',
    status: 'ok',
    title: 'bun test',
    input: { command: 'bun test' },
    output: 'done\n',
  });
  const settledHtml = renderToStaticMarkup(h(ToolCallBlockView, { block: settled, live: false }));
  assert.equal(settledHtml.includes('ui-text-shimmer'), false, 'settled tool omits shimmer');
  assert.ok(settledHtml.includes('Ran command'), 'settled shell call uses past tense');

  const editing = toolBlock({
    id: 'tc_calm_edit_1',
    name: 'Edit',
    status: 'in_progress',
    activity: {
      operation: 'edit',
      changes: [{ path: 'src/app.ts', change: 'edit', unified: '@@ -1 +1 @@\n-a\n+b' }],
    },
  });
  const editingHtml = renderToStaticMarkup(h(ToolCallBlockView, { block: editing, live: true }));
  assert.ok(editingHtml.includes('Editing'));
  assert.match(editingHtml, /ui-text-shimmer/);

  const runningGroupHtml = renderToStaticMarkup(
    h(MessageRow, {
      message: message([running, editing]) as never,
      live: true,
    }),
  );
  assert.ok(runningGroupHtml.includes('Running steps'));
  assert.match(runningGroupHtml, /ui-text-shimmer/);
});

test('TaskBlockView renders live rolling tail output for running background shells', () => {
  const output = Array.from({ length: 45 }, (_, i) => `bg ${i + 1}`).join('\n');
  const html = renderToStaticMarkup(
    h(TaskBlockView, {
      block: {
        type: 'task',
        taskId: 'bg_shell_1',
        kind: 'shell',
        title: 'bun run dev',
        status: 'running',
        output,
      },
      live: true,
    }),
  );
  assert.match(html, /bg 45/);
  assert.equal(html.includes('bg 1\n'), false);
  assert.match(html, /15 earlier lines/);
  assert.match(html, /data-slot="tool-text-live-footer"/);
  assert.match(html, /data-live="true"/);
});
