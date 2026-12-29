import { type CodeFenceRendererSpec, codeFenceExtensionPoint } from '@dirijen/web-sdk/client';
import { renderWithPluginSdk, useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import { PluginErrorBoundary } from '@dirijen/web-sdk/ui';
import type { ReactNode } from 'react';

type Contribution = ReturnType<typeof useExtensionContributions<CodeFenceRendererSpec>>[number];

/** The plugin's `render` runs here, inside the boundary: a throw is caught and shows the fallback. */
function FenceBody({
  contribution,
  language,
  code,
}: {
  readonly contribution: Contribution;
  readonly language: string;
  readonly code: string;
}) {
  return renderWithPluginSdk(contribution.sdk, contribution.spec.render({ language, code }));
}

/**
 * A fenced code block: drawn by the plugin that claims its language (a diagram, a chart), else by the
 * built-in block passed as `fallback`. A renderer that throws also falls back, so a broken plugin
 * never takes the message with it.
 */
export function CodeFence({
  language,
  code,
  fallback,
}: {
  readonly language: string;
  readonly code: string;
  readonly fallback: ReactNode;
}) {
  const contributions = useExtensionContributions(codeFenceExtensionPoint);
  const lang = language.trim().toLowerCase();
  const active =
    lang === ''
      ? undefined
      : contributions.find((entry) => entry.spec.languages.some((claimed) => claimed.toLowerCase() === lang));
  if (active === undefined) return fallback;
  return (
    <PluginErrorBoundary
      pluginId={active.pluginId}
      resetKey={`${active.pluginId}:${active.spec.id}:${lang}:${code.length}`}
      fallback={fallback}
    >
      <FenceBody contribution={active} language={lang} code={code} />
    </PluginErrorBoundary>
  );
}
