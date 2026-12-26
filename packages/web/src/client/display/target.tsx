/**
 * Context, hooks, and `<DisplayTarget>` component decoupled from the built-in
 * translator registry so domain components can render through Display without
 * creating import cycles back into `translators/index.ts`.
 */
import type { Session } from '@dirijen/web-sdk';
import { getDefaultClientRuntime } from '@dirijen/web-sdk/client';
import { useOptionalClientRuntime } from '@dirijen/web-sdk/client/plugins/react';
import type { DisplayAdapter, DisplayInput, DisplayUnit } from '@dirijen/web-sdk/display';
import { createContext, type ReactNode, useContext, useMemo, useSyncExternalStore } from 'react';
import { DisplayRenderer } from './renderer.tsx';

const DisplayAdapterContext = createContext<DisplayAdapter | null>(null);
const DisplaySessionContext = createContext<Session | undefined>(undefined);

/**
 * Provides a `DisplayAdapter` to the subtree. Omit `adapter` to share the default
 * chain; pass one (e.g. in the gallery or a test) to add plugin translators.
 */
export function DisplayAdapterProvider({
  adapter,
  children,
}: {
  adapter?: DisplayAdapter;
  children?: ReactNode;
}) {
  const runtime = useOptionalClientRuntime();
  return (
    <DisplayAdapterContext.Provider
      value={adapter ?? runtime?.display.adapter ?? getDefaultClientRuntime().display.adapter}
    >
      {children}
    </DisplayAdapterContext.Provider>
  );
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

/** Active session provided by the nearest `DisplaySessionProvider`, if any. */
export function useDisplaySession(): Session | undefined {
  return useContext(DisplaySessionContext);
}

/** The adapter in scope. Falls back to the runtime adapter, then the default chain. */
export function useDisplayAdapter(): DisplayAdapter {
  const provider = useContext(DisplayAdapterContext);
  const runtime = useOptionalClientRuntime();
  return provider ?? runtime?.display.adapter ?? getDefaultClientRuntime().display.adapter;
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
