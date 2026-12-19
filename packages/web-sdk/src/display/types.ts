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
  | 'crew-dock';

export type DisplayTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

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
  /** Diff blocks linked to a tool call inside the same message. */
  readonly linkedDiffs?: readonly DisplayLinkedDiff[];
}

/** A declarative, theme-token-aware UI primitive. */
export type DisplayNode =
  | { readonly type: 'text'; readonly text: string; readonly mono?: boolean }
  | { readonly type: 'markdown'; readonly content: string }
  | {
      readonly type: 'code';
      readonly code: string;
      readonly language?: string;
      readonly filename?: string;
    }
  | {
      readonly type: 'diff';
      readonly oldText?: string;
      readonly newText?: string;
      readonly patch?: string;
      readonly path?: string;
    }
  | {
      readonly type: 'facts';
      readonly items: ReadonlyArray<{ label: string; value: string; mono?: boolean }>;
    }
  | {
      readonly type: 'table';
      readonly columns: readonly string[];
      readonly rows: readonly (readonly string[])[];
    }
  | {
      readonly type: 'status';
      readonly label: string;
      readonly tone: DisplayTone;
      readonly pulse?: boolean;
    }
  | {
      readonly type: 'card';
      readonly title?: string;
      readonly description?: string;
      readonly children: readonly DisplayNode[];
    }
  | {
      readonly type: 'group';
      readonly direction?: 'row' | 'col';
      readonly gap?: 'sm' | 'md';
      readonly children: readonly DisplayNode[];
    }
  | {
      readonly type: 'media';
      readonly kind: 'image' | 'audio' | 'video' | 'pdf';
      readonly url: string;
      readonly name: string;
    }
  | { readonly type: 'custom'; readonly render: (ctx: DisplayRenderContext) => ReactNode };

export interface DisplayRenderContext {
  readonly input: DisplayInput;
  readonly unit: DisplayUnit;
  readonly compact: boolean;
}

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
