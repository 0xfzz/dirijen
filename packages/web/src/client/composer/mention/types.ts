import type { PromptReference, Session } from '@dirijen/web-sdk';
import type { KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import type { CompletionMatch, CompletionProvider } from '../completion-providers.tsx';
import type { MentionItem, MentionMatch, MentionSourcesClient } from '../mention-sources.ts';

/** Plugin palette providers are the same completion contract as built-ins. */
export type MentionPluginProvider = CompletionProvider<unknown>;

export interface MentionPalettePluginSource {
  readonly id: string;
  readonly label: string;
  readonly provider: MentionPluginProvider;
  readonly renderItem?: ((item: unknown) => ReactNode) | undefined;
}

export interface MentionPaletteEntry {
  readonly key: string;
  readonly sourceId: string;
  readonly group: string;
  readonly hint: string;
  readonly footerHint?: string | undefined;
  readonly item: MentionItem;
  readonly disabled: boolean;
  readonly reason?: string | undefined;
  readonly reference: PromptReference | null;
  readonly plugin?: {
    readonly sourceId: string;
    readonly provider: MentionPluginProvider;
    readonly match: CompletionMatch;
    readonly raw: unknown;
  };
}

export interface MentionPaletteGroup {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly footerHint?: string | undefined;
  readonly entries: readonly MentionPaletteEntry[];
}

export interface MentionPaletteError {
  readonly sourceId: string;
  readonly message: string;
}

export interface MentionPaletteResourceData {
  readonly groups: readonly MentionPaletteGroup[];
  readonly errors: readonly MentionPaletteError[];
}

export interface MentionPaletteState {
  readonly open: boolean;
  readonly loading: boolean;
  readonly groups: readonly MentionPaletteGroup[];
  readonly entries: readonly MentionPaletteEntry[];
  readonly activeKey: string | null;
  readonly errors: readonly MentionPaletteError[];
  readonly match: MentionMatch | null;
  readonly query: string;
  setActiveKey: (key: string) => void;
  accept: (entry: MentionPaletteEntry, mode?: 'default' | 'recall') => void;
  drillIntoDirectory: (entry: MentionPaletteEntry) => void;
  retry: () => void;
  dismiss: () => void;
  reset: () => void;
  handleKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => boolean;
}

export interface UseMentionPaletteOptions {
  readonly text: string;
  readonly cursorPos: number;
  readonly client: MentionSourcesClient;
  readonly session?: Session | undefined;
  readonly disabled?: boolean;
  readonly pluginSources?: readonly MentionPalettePluginSource[] | undefined;
  /** The chips already in the draft; their `@` opens no search. */
  readonly references?: readonly PromptReference[] | undefined;
  readonly onApply: (text: string, caret: number) => void;
  readonly onRegisterReference?: ((reference: PromptReference) => PromptReference) | undefined;
}
