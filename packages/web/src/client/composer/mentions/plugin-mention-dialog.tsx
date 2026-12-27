import type { PluginAgentToolPluginDto, PromptReference } from '@dirijen/web-sdk';
import type { PluginsApi } from '@dirijen/web-sdk/client';
import { describeError } from '@dirijen/web-sdk/client';
import { useAsyncResource } from '@dirijen/web-sdk/client/hooks';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogClose,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Label,
  ListFrame,
  Overridable,
  SearchInput,
  SegmentedControl,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { PuzzlePiece } from '@phosphor-icons/react';
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { buildPluginPickerReference } from './mention-references.ts';

export type PluginMentionDialogClient = {
  readonly agentToolsPlugins?: PluginsApi['agentToolsPlugins'] | undefined;
};

const EMPTY_PLUGINS: readonly PluginAgentToolPluginDto[] = [];

export interface PluginMentionDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly client: PluginMentionDialogClient;
  readonly onAddReference: (reference: PromptReference) => void;
}

/** Pure text filter used by the plugin picker and its tests. */
export function filterPluginMentionEntries(
  plugins: readonly PluginAgentToolPluginDto[],
  query: string,
): PluginAgentToolPluginDto[] {
  const terms = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term !== '');
  if (terms.length === 0) return [...plugins];
  return plugins.filter((plugin) => {
    const haystack = [
      plugin.id,
      plugin.displayName,
      plugin.description ?? '',
      plugin.summary ?? '',
      ...plugin.toolNames,
      ...plugin.tools.map((tool) => `${tool.name} ${tool.description}`),
    ]
      .join(' ')
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

function PluginMentionPanel({
  client,
  open,
  onAddReference,
  onSelectDone,
}: {
  readonly client: PluginMentionDialogClient;
  readonly open: boolean;
  readonly onAddReference: (reference: PromptReference) => void;
  readonly onSelectDone: () => void;
}) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedTools, setSelectedTools] = useState<ReadonlySet<string>>(new Set());
  const [scope, setScope] = useState<'turn' | 'session'>('turn');
  const [mode, setMode] = useState<'read-write' | 'read-only'>('read-write');
  const listRef = useRef<HTMLDivElement>(null);

  const resource = useAsyncResource<readonly PluginAgentToolPluginDto[]>({
    enabled: open,
    deps: [client],
    initialData: EMPTY_PLUGINS,
    onStart: () => {
      setQuery('');
      setActiveIndex(0);
      setSelectedId(null);
      setSelectedTools(new Set());
      setScope('turn');
      setMode('read-write');
    },
    formatError: (caught) => describeError(caught, 'Could not load agent-tools plugins.'),
    load: async () => {
      const load = client.agentToolsPlugins;
      if (load === undefined) return EMPTY_PLUGINS;
      const res = await load();
      return res.plugins ?? EMPTY_PLUGINS;
    },
  });
  const plugins = resource.data ?? EMPTY_PLUGINS;
  const loading = resource.loading;
  const error = resource.error;
  const displayed = useMemo(() => filterPluginMentionEntries(plugins, query), [plugins, query]);

  // Auto-select the only plugin so a single result is immediately configurable.
  useEffect(() => {
    if (selectedId !== null && plugins.some((plugin) => plugin.id === selectedId)) return;
    const first = plugins[0];
    if (first === undefined) {
      setSelectedId(null);
      setSelectedTools(new Set());
      return;
    }
    setSelectedId(first.id);
    setSelectedTools(new Set(first.toolNames));
  }, [plugins, selectedId]);

  const handleQueryChange = (next: string): void => {
    setQuery(next);
    setActiveIndex(0);
  };

  useEffect(() => {
    if (activeIndex >= displayed.length) setActiveIndex(Math.max(0, displayed.length - 1));
    listRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  });

  const selected = plugins.find((plugin) => plugin.id === selectedId);

  const selectPlugin = (plugin: PluginAgentToolPluginDto): void => {
    setSelectedId(plugin.id);
    setSelectedTools(new Set(plugin.toolNames));
  };

  const toggleTool = (toolName: string, checked: boolean): void => {
    setSelectedTools((current) => {
      const next = new Set(current);
      if (checked) next.add(toolName);
      else next.delete(toolName);
      return next;
    });
  };

  const confirm = (): void => {
    const plugin = selected;
    if (plugin === undefined) return;
    const tools = plugin.toolNames.filter((name) => selectedTools.has(name));
    const reference = buildPluginPickerReference(plugin, { scope, mode, tools });
    if (reference === null) return;
    onAddReference(reference);
    onSelectDone();
  };

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'ArrowDown' && displayed.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => Math.min(displayed.length - 1, prev + 1));
      return;
    }
    if (event.key === 'ArrowUp' && displayed.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => Math.max(0, prev - 1));
      return;
    }
    if (event.key === 'Enter') {
      const plugin = displayed[activeIndex];
      if (plugin === undefined) return;
      event.preventDefault();
      if (selectedId === plugin.id) confirm();
      else selectPlugin(plugin);
    }
  };

  return (
    <div className="space-y-2.5">
      <SearchInput
        autoFocus
        role="combobox"
        aria-expanded={open}
        value={query}
        onValueChange={handleQueryChange}
        onKeyDown={handleSearchKeyDown}
        placeholder="Search plugins and tools…"
        aria-label="Search agent-tools plugins"
        aria-autocomplete="list"
        aria-controls="plugin-mention-listbox"
        aria-activedescendant={
          displayed[activeIndex] !== undefined
            ? `plugin-mention-option-${displayed[activeIndex].id}`
            : undefined
        }
        clearLabel="Clear plugin search"
        className="h-8 text-ui-xs touch-or-compact:text-ui-xl"
      />

      <div
        ref={listRef}
        aria-live="polite"
        className="max-h-64 overflow-y-auto overscroll-contain rounded-lg border border-border bg-background/60"
      >
        {loading && displayed.length === 0 ? (
          <div className="px-3 py-4 text-center text-ui-xs text-muted-foreground">Loading plugins…</div>
        ) : error !== null ? (
          <Alert variant="destructive" className="py-2">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-ui-xs text-destructive">
              <span className="min-w-0 flex-1 break-words">{error}</span>
              <Button type="button" variant="outline" size="xs" onClick={resource.retry}>
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        ) : displayed.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-3 py-5 text-center text-ui-xs text-muted-foreground">
            <PuzzlePiece size={18} aria-hidden="true" />
            <span>
              {plugins.length === 0 ? 'No agent-tools plugins are active.' : 'No matching plugins or tools.'}
            </span>
          </div>
        ) : (
          <ListFrame
            variant="bare"
            id="plugin-mention-listbox"
            role="listbox"
            aria-label="Agent-tools plugins to mention"
          >
            {displayed.map((plugin, index) => {
              const active = index === activeIndex;
              const isSelected = plugin.id === selectedId;
              return (
                <Button
                  key={plugin.id}
                  id={`plugin-mention-option-${plugin.id}`}
                  type="button"
                  variant="ghost"
                  size="sm"
                  role="option"
                  aria-selected={isSelected}
                  data-active={active ? 'true' : undefined}
                  data-selected={isSelected ? 'true' : undefined}
                  data-ui="plugin-mention-option"
                  onMouseMove={() => {
                    if (!active) setActiveIndex(index);
                  }}
                  onClick={() => selectPlugin(plugin)}
                  className={cn(
                    'h-auto w-full items-center justify-between gap-2 rounded-none px-2.5 py-2 text-left font-normal whitespace-normal hover:bg-accent/50',
                    active || isSelected ? 'bg-accent/50' : '',
                  )}
                >
                  <span className="flex min-w-0 flex-1 items-start gap-2">
                    <PuzzlePiece
                      size={15}
                      className="mt-0.5 shrink-0 text-muted-foreground"
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 flex-wrap items-baseline gap-1.5">
                        <span className="truncate text-ui-xs font-medium text-foreground">
                          {plugin.displayName}
                        </span>
                        <span className="truncate type-identifier text-muted-foreground">{plugin.id}</span>
                      </span>
                      <span className="mt-0.5 block truncate text-ui-xs text-muted-foreground">
                        {plugin.summary ?? plugin.description ?? `${plugin.toolNames.length} tools`}
                      </span>
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    <Badge variant="outline" size="sm" className="text-ui-xs">
                      {plugin.toolNames.length} tools
                    </Badge>
                    {plugin.readOnly ? (
                      <Badge variant="secondary" size="sm" className="text-ui-xs">
                        Read-only
                      </Badge>
                    ) : null}
                    {plugin.destructive ? (
                      <Badge variant="warning" size="sm" className="text-ui-xs">
                        Destructive
                      </Badge>
                    ) : null}
                  </span>
                </Button>
              );
            })}
          </ListFrame>
        )}
      </div>

      {selected !== undefined ? (
        <div
          data-ui="plugin-mention-config"
          className="space-y-2.5 rounded-lg border border-border bg-card p-2.5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="truncate text-ui-xs font-medium text-foreground">{selected.displayName}</div>
              <div className="text-ui-xs text-muted-foreground">
                {selected.description ?? selected.summary ?? 'Choose tools and scope for this mention.'}
              </div>
            </div>
            <Badge variant="outline" size="sm" className="text-ui-xs" mono>
              @plugin:{selected.id}
            </Badge>
          </div>

          <div className="grid grid-cols-1 gap-2 @[320px]:grid-cols-2">
            <div className="space-y-1" data-ui="plugin-mention-scope">
              <span className="block text-ui-xs font-medium text-muted-foreground">Grant scope</span>
              <SegmentedControl
                aria-label="Plugin grant scope"
                value={scope}
                onValueChange={(value) => setScope(value)}
                options={[
                  { value: 'turn', label: 'This turn' },
                  { value: 'session', label: 'Pin session' },
                ]}
              />
            </div>
            <div className="space-y-1" data-ui="plugin-mention-mode">
              <span className="block text-ui-xs font-medium text-muted-foreground">Access mode</span>
              <SegmentedControl
                aria-label="Plugin access mode"
                value={mode}
                onValueChange={(value) => setMode(value)}
                options={[
                  { value: 'read-write', label: 'Read-write' },
                  { value: 'read-only', label: 'Read-only' },
                ]}
              />
              {mode === 'read-only' ? (
                <span className="block text-ui-xs text-warning">
                  Read-only grants reject tools that can change state.
                </span>
              ) : null}
            </div>
          </div>

          <div className="space-y-1" data-ui="plugin-mention-tools">
            <span className="block text-ui-xs font-medium text-muted-foreground">Allowed tools</span>
            <div className="max-h-40 space-y-1 overflow-y-auto rounded-md border border-border-subtle bg-background/50 p-2">
              {selected.tools.map((tool) => {
                const inputId = `plugin-mention-tool-${selected.id}-${tool.name}`;
                const checked = selectedTools.has(tool.name);
                return (
                  <div key={tool.name} className="flex items-start gap-2">
                    <Checkbox
                      id={inputId}
                      data-ui="plugin-mention-tool"
                      data-tool={tool.name}
                      checked={checked}
                      onCheckedChange={(value) => toggleTool(tool.name, value === true)}
                    />
                    <Label htmlFor={inputId} className="min-w-0 flex-1 cursor-pointer text-ui-xs font-normal">
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-foreground">{tool.name}</span>
                        {tool.readOnly ? (
                          <Badge variant="secondary" size="sm" className="text-ui-xs">
                            Read-only
                          </Badge>
                        ) : null}
                      </span>
                      <span className="block text-muted-foreground">{tool.description}</span>
                    </Label>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <span className="text-ui-xs text-muted-foreground">
              {selectedTools.size === 0
                ? 'Select at least one tool.'
                : `${selectedTools.size} of ${selected.toolNames.length} tools granted`}
            </span>
            <Button
              type="button"
              variant="default"
              size="sm"
              data-ui="plugin-mention-add"
              disabled={selectedTools.size === 0}
              onClick={confirm}
            >
              Mention plugin
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Dedicated plugin picker opened from the composer `+` menu. Selecting a plugin
 * and its tool/scope/mode grants appends an explicit `@plugin:<id>` reference.
 */
export function PluginMentionDialog({
  open,
  onOpenChange,
  client,
  onAddReference,
}: PluginMentionDialogProps) {
  return (
    <Overridable
      id="dialog.pluginMention"
      props={{ open, onOpenChange, client, onAddReference }}
      fallback={() => (
        <Dialog open={open} onOpenChange={onOpenChange} aria-label="Mention plugin">
          <DialogHeader>
            <DialogTitle className="flex-1">Mention plugin</DialogTitle>
            <DialogClose label="Close mention plugin" onClick={() => onOpenChange(false)} />
          </DialogHeader>
          <DialogDescription className="sr-only">
            Explicitly grant an active agent-tools plugin for this prompt or session.
          </DialogDescription>
          <DialogBody className="space-y-2.5">
            <PluginMentionPanel
              client={client}
              open={open}
              onAddReference={onAddReference}
              onSelectDone={() => onOpenChange(false)}
            />
          </DialogBody>
        </Dialog>
      )}
    />
  );
}
