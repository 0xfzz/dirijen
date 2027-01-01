/**
 * The Unified Display Translation Adapter's Intermediate Representation.
 *
 * Every visual element in the web app — a transcript block, an attention card, a
 * file preview, a sidebar row, a plugin payload — is described to the renderer as
 * a `DisplayUnit`: a small, declarative tree of `DisplayNode`s (or, when a plugin
 * truly needs it, one `custom` React escape hatch). Plugins write a single
 * `DisplayTranslator` and inherit theme tokens, compact breakpoints, safe text,
 * collapsible chrome, and error-boundary safety for free.
 *
 * The `next` continuation turns translation into a chain of responsibility: a
 * higher-priority translator may inspect, enrich, wrap, or delegate to the
 * built-in (priority 0) translators.
 */
import type { ReactNode } from 'react';
import type {
  AdapterSummary,
  Block,
  Message,
  MessageCoordinationTarget,
  MessagePromptReference,
  MessageSessionMention,
  Session,
  Workspace,
} from '../contracts/api.ts';

export type DisplayLinkedDiff = Extract<Block, { type: 'diff' }>;

/** Adapter-declared attention capabilities, derived rather than re-declared. */
export type AttentionCapabilities = AdapterSummary['attention'];

/** The kind of thing being displayed. `plugin.*` is the extension namespace. */
export type DisplayDomain =
  | 'transcript.block'
  | 'transcript.message'
  | 'attention.request'
  | 'file.preview'
  | 'git.change'
  | 'tool.change'
  | 'sidebar.session'
  | 'sidebar.workspace'
  | 'inspector.section'
  | 'settings.harness'
  | 'settings.plugin'
  | 'log.entry'
  | 'coordination.participant'
  | 'coordination.message'
  | 'coordination.run'
  | 'coordination.state'
  | 'coordination.channel'
  | 'coordination.workspace'
  | `plugin.${string}`;

/** Where the unit will be rendered; lets one translator specialise per surface. */
export type DisplaySurface =
  | 'transcript'
  | 'attention'
  | 'inspector'
  | 'sidebar'
  | 'file-preview'
  | 'modal'
  | 'toast'
  | 'status-bar'
  | 'crew-stage'
  | 'crew-dock'
  | `plugin.${string}`;

export type DisplayTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

/** Error event reported by display adapters, node renderers, and actions. */
export interface DisplayErrorEvent {
  readonly pluginId?: string;
  readonly error: Error;
}

export type DisplayErrorHandler = (event: DisplayErrorEvent) => void;

/** Rendering hooks that let a host refine built-in display primitives. */
export interface DisplayRenderEnhancers {
  readonly renderMarkdown?: (content: string) => ReactNode;
  readonly renderCodeLine?: (line: string, language: string) => ReactNode;
  readonly renderDiff?: (props: {
    readonly patch?: string | undefined;
    readonly oldText?: string | undefined;
    readonly newText?: string | undefined;
    readonly path?: string | undefined;
    readonly compact: boolean;
  }) => ReactNode;
}

/** The raw input a translator receives. `payload` is domain-specific. */
export interface DisplayInput<TPayload = unknown> {
  readonly id: string;
  readonly domain: DisplayDomain;
  readonly kind: string;
  readonly surface: DisplaySurface;
  readonly payload: TPayload;
  readonly context: DisplayContext;
}

export interface DisplayContext {
  readonly session?: Session;
  readonly workspace?: Workspace;
  readonly message?: Message;
  readonly capabilities?: AttentionCapabilities;
  readonly compact: boolean;
  readonly plain?: boolean;
  /** When the carrying message/block started (epoch ms); ages running blocks. */
  readonly startedAt?: number;
  /** Session owning the displayed block; recovers session-scoped actions. */
  readonly sessionId?: string;
  /** Explicitly mentioned sessions carried by the message around an inline block. */
  readonly sessionMentions?: readonly MessageSessionMention[];
  /** File/selection/diff references carried by the message around an inline block. */
  readonly promptReferences?: readonly MessagePromptReference[];
  /** Delegation targets carried by the prompt around an inline block. */
  readonly coordinationTargets?: readonly MessageCoordinationTarget[];
  /** Diff blocks linked to a tool call inside the same message. */
  readonly linkedDiffs?: readonly DisplayLinkedDiff[];
  /** Whether this block belongs to a live/newly arriving turn (gates entrance motion). */
  readonly live?: boolean;
  /** Whether this specific block is the active trailing streaming block (e.g. live thinking preview). */
  readonly activeStreaming?: boolean;
  /** Whether a failed block should auto-expand on initial mount (true for live/latest turn). */
  readonly autoOpenFailed?: boolean;
  /** Stable arrival key so virtualized remounts and updates never replay entrance motion. */
  readonly appearKey?: string;
}

/**
 * Built-in declarative, theme-token-aware UI primitives. Plugins can add new
 * node kinds by augmenting `DisplayNodeTypeMap` and registering a matching
 * renderer through a node-renderer registry; the `custom` escape hatch remains
 * for one-off inline React rendering.
 */
export interface DisplayNodeTypeMap {
  text: { readonly type: 'text'; readonly text: string; readonly mono?: boolean };
  markdown: { readonly type: 'markdown'; readonly content: string };
  code: {
    readonly type: 'code';
    readonly code: string;
    readonly language?: string;
    readonly filename?: string;
  };
  diff: {
    readonly type: 'diff';
    readonly oldText?: string;
    readonly newText?: string;
    readonly patch?: string;
    readonly path?: string;
  };
  facts: {
    readonly type: 'facts';
    readonly items: ReadonlyArray<{ label: string; value: string; mono?: boolean }>;
  };
  table: {
    readonly type: 'table';
    readonly columns: readonly string[];
    readonly rows: readonly (readonly string[])[];
  };
  status: {
    readonly type: 'status';
    readonly label: string;
    readonly tone: DisplayTone;
    readonly pulse?: boolean;
  };
  card: {
    readonly type: 'card';
    readonly title?: string;
    readonly description?: string;
    readonly children: readonly DisplayNode[];
  };
  group: {
    readonly type: 'group';
    readonly direction?: 'row' | 'col';
    readonly gap?: 'sm' | 'md';
    readonly children: readonly DisplayNode[];
  };
  media: {
    readonly type: 'media';
    readonly kind: 'image' | 'audio' | 'video' | 'pdf';
    readonly url: string;
    readonly name: string;
  };
  custom: { readonly type: 'custom'; readonly render: (ctx: DisplayRenderContext) => ReactNode };
}

export type DisplayNodeType = keyof DisplayNodeTypeMap;

export type DisplayNode = DisplayNodeTypeMap[DisplayNodeType];

export interface DisplayRenderContext {
  readonly input: DisplayInput;
  readonly unit: DisplayUnit;
  readonly compact: boolean;
}

export interface DisplayNodeRendererProps<TNode = DisplayNode> {
  readonly node: TNode;
  readonly ctx: DisplayRenderContext;
  readonly enhancers: DisplayRenderEnhancers;
  readonly renderNodes: (nodes: readonly DisplayNode[]) => ReactNode;
}

export type DisplayNodeRenderer<TNode = DisplayNode> = (props: DisplayNodeRendererProps<TNode>) => ReactNode;

export interface DisplayNodeRendererRegistration {
  readonly renderer: DisplayNodeRenderer;
  readonly pluginId?: string;
}

export interface DisplayNodeRendererRegistrationOptions {
  readonly pluginId?: string;
}

export interface DisplayNodeRendererRegisterRequest extends DisplayNodeRendererRegistration {
  readonly type: string;
}

export type DisplayNodeRendererEntry = DisplayNodeRenderer | DisplayNodeRendererRegistration;

export type DisplayNodeRendererMap = Readonly<Record<string, DisplayNodeRendererEntry>>;

export type DisplayNodeRendererMapLike =
  | DisplayNodeRendererMap
  | ReadonlyMap<string, DisplayNodeRendererEntry>;

export interface DisplayNodeRendererRegistry {
  get(type: string): DisplayNodeRenderer | undefined;
  resolve(type: string): DisplayNodeRendererRegistration | undefined;
  has(type: string): boolean;
  listTypes(): readonly string[];
  register(
    type: string,
    renderer: DisplayNodeRenderer,
    options?: DisplayNodeRendererRegistrationOptions,
  ): () => void;
  register(request: DisplayNodeRendererRegisterRequest): () => void;
  subscribe(listener: () => void): () => void;
  getSnapshot(): number;
}

export type DisplayNodeRenderersSource = DisplayNodeRendererRegistry | DisplayNodeRendererMapLike;

export type DisplayNodeRenderersInitial =
  | DisplayNodeRenderersSource
  | readonly DisplayNodeRendererRegisterRequest[];

export interface DisplayAction {
  readonly id: string;
  readonly label: string;
  readonly tone?: DisplayTone;
  readonly kind?: 'primary' | 'secondary' | 'danger';
  readonly onSelect?: (ctx: DisplayRenderContext) => void;
}

/** The normalized output the renderer consumes. */
export interface DisplayUnit {
  readonly id: string;
  readonly sourcePluginId: string;
  readonly title?: string;
  readonly subtitle?: string;
  readonly tone?: DisplayTone;
  readonly collapsible?: { defaultOpen?: boolean; summary?: string };
  readonly badge?: { label: string; tone?: DisplayTone };
  readonly body: DisplayNode | readonly DisplayNode[];
  readonly actions?: readonly DisplayAction[];
  readonly meta?: Readonly<Record<string, unknown>>;
}

/**
 * The plugin-facing translation contract.
 *
 * `translate` receives an optional `next()` that runs the remainder of the chain
 * (built-ins last). Return `next()` to delegate, wrap its result, or return a
 * brand-new unit.
 */
export interface DisplayTranslator<TPayload = unknown> {
  readonly id: string;
  readonly pluginId: string;
  readonly priority?: number;
  readonly domains?: readonly DisplayDomain[];
  readonly kinds?: readonly string[];
  readonly surfaces?: readonly DisplaySurface[];
  readonly match?: (input: DisplayInput<TPayload>) => boolean;
  readonly translate: (
    input: DisplayInput<TPayload>,
    next: () => DisplayUnit | null,
    sdk?: unknown,
  ) => DisplayUnit | null;
}
