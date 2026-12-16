/**
 * The client-facing Display adapter: one default `DisplayAdapter` built from the
 * built-in (priority 0) translators, exposed through React context so plugins can
 * register their own translators (priority > 0) that run first and may call
 * `next()` to reach the built-ins.
 *
 * `defaultDisplayAdapter` is module-level because the adapter chain is not
 * request-scoped — a plugin keeps a reference to it and registers/unregisters.
 */
import type { Session } from '@dirijen/web-sdk';
import type { DisplayAdapter, DisplayInput, DisplayUnit } from '@dirijen/web-sdk/display';
import { createDisplayAdapter } from '@dirijen/web-sdk/display';
import { createContext, type ReactNode, useContext, useMemo, useSyncExternalStore } from 'react';
import { DisplayRenderer } from './renderer.tsx';
import { builtinDisplayTranslators } from './translators/index.ts';

export const defaultDisplayAdapter: DisplayAdapter = createDisplayAdapter(builtinDisplayTranslators);

const DisplayAdapterContext = createContext<DisplayAdapter>(defaultDisplayAdapter);
const DisplaySessionContext = createContext<Session | undefined>(undefined);

/**
 * Provides a `DisplayAdapter` to the subtree. Omit `adapter` to share the default
 * chain; pass one (e.g. in the gallery or a test) to add plugin translators.
 */
export function DisplayAdapterProvider({
  adapter = defaultDisplayAdapter,
  children,
}: {
  adapter?: DisplayAdapter;
  children?: ReactNode;
}) {
  return <DisplayAdapterContext.Provider value={adapter}>{children}</DisplayAdapterContext.Provider>;
}

/**
 * Provides the active `Session` to nested `DisplayTarget` nodes so transcript
 * and tool translators automatically receive `input.context.session`.
 */
export function DisplaySessionProvider({
  session,
  children,
}: {
  session: Session | undefined;
  children?: ReactNode;
}) {
  return <DisplaySessionContext.Provider value={session}>{children}</DisplaySessionContext.Provider>;
}

/** The adapter in scope. Falls back to the default chain when no provider is mounted. */
export function useDisplayAdapter(): DisplayAdapter {
  return useContext(DisplayAdapterContext);
}

const noopSubscribe = () => () => {};
const zeroSnapshot = () => 0;

function useSessionEnrichedInput(input: DisplayInput): DisplayInput {
  const session = useContext(DisplaySessionContext);
  return useMemo(
    () =>
      session !== undefined && input.context.session === undefined
        ? { ...input, context: { ...input.context, session } }
        : input,
    [input, session],
  );
}

/** Translate one input against the adapter in scope. */
export function useDisplayUnit(input: DisplayInput): DisplayUnit | null {
  const adapter = useDisplayAdapter();
  const resolvedInput = useSessionEnrichedInput(input);
  useSyncExternalStore(
    adapter.subscribe ?? noopSubscribe,
    adapter.getSnapshot ?? zeroSnapshot,
    adapter.getSnapshot ?? zeroSnapshot,
  );
  return adapter.translate(resolvedInput);
}

/**
 * Translate `input` and render the resulting `DisplayUnit`, or `fallback` when no
 * translator claims it. The canonical path for every real pipeline.
 */
export function DisplayTarget({
  input,
  fallback = null,
  compact = false,
  className,
}: {
  input: DisplayInput;
  fallback?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  const adapter = useDisplayAdapter();
  const resolvedInput = useSessionEnrichedInput(input);
  useSyncExternalStore(
    adapter.subscribe ?? noopSubscribe,
    adapter.getSnapshot ?? zeroSnapshot,
    adapter.getSnapshot ?? zeroSnapshot,
  );
  const unit = adapter.translate(resolvedInput);
  if (unit === null) return <>{fallback}</>;
  return (
    <DisplayRenderer
      unit={unit}
      input={resolvedInput}
      compact={compact}
      {...(className !== undefined ? { className } : {})}
    />
  );
}
