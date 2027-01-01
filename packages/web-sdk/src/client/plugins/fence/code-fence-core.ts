import type { ReactNode } from 'react';
import type { ExtensionPoint, ExtensionPointRegistry } from '../../../shared/extension-registry.ts';

/** What a code-fence renderer is handed: the fence language (lowercased), raw text, and optional live/session hints. */
export interface CodeFenceRenderContext {
  readonly language: string;
  readonly code: string;
  readonly isStreaming?: boolean | undefined;
  readonly sessionId?: string | undefined;
}

/**
 * Claims one or more fenced code block languages in transcript Markdown, for example `mermaid`.
 * It returns a React node, never HTML, so raw HTML stays disabled. When no spec claims the
 * language, or the renderer throws, the built-in code block is shown instead.
 */
export interface CodeFenceRendererSpec {
  readonly id: string;
  readonly priority: number;
  /** Fence languages this renderer draws; matched case-insensitively. */
  readonly languages: readonly string[];
  readonly render: (ctx: CodeFenceRenderContext) => ReactNode;
}

export function createCodeFenceExtensionPoint(
  registry: ExtensionPointRegistry,
): ExtensionPoint<CodeFenceRendererSpec> {
  return registry.create<CodeFenceRendererSpec>({
    id: 'markdown.codeFence',
    capability: ['ui:contribute'],
    dedupeById: true,
    sort: (a, b) => b.priority - a.priority || a.id.localeCompare(b.id),
  });
}
