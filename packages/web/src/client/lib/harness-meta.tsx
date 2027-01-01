/**
 * Harness identity marks.
 *
 * The UI knows NOTHING about any particular harness. A harness arrives with its
 * own id, label, and icon URLs (served from its own package by the host), and
 * `AdapterMetaRegistry` is the single place those are remembered. Anything the
 * registry has never seen still renders — as a neutral "Agent" glyph derived from
 * its id — so installing a harness never requires touching client code.
 *
 * A real brand SVG is rendered at one explicit pixel size; light/dark variants
 * keep marks legible on both surface ladders.
 */
import { Badge } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { createContext, type ReactNode, useContext, useSyncExternalStore } from 'react';
import { AdapterMetaRegistry, type HarnessMeta } from './adapter-meta-registry.ts';

export type { HarnessMeta, HarnessMetaInput } from './adapter-meta-registry.ts';
export { AdapterMetaRegistry, FALLBACK_HARNESS_ICON } from './adapter-meta-registry.ts';

/** The process-wide fallback registry when no `<AdapterMetaProvider>` overrides it. */
export const adapterMetaRegistry = new AdapterMetaRegistry();

const AdapterMetaContext = createContext<AdapterMetaRegistry>(adapterMetaRegistry);

/** Provide an isolated `AdapterMetaRegistry` to a subtree (e.g., tests or gallery). */
export function AdapterMetaProvider({
  registry = adapterMetaRegistry,
  children,
}: {
  registry?: AdapterMetaRegistry;
  children?: ReactNode;
}) {
  return <AdapterMetaContext.Provider value={registry}>{children}</AdapterMetaContext.Provider>;
}

/** Read the active `AdapterMetaRegistry` from context (falls back to `adapterMetaRegistry`). */
export function useAdapterMetaRegistry(): AdapterMetaRegistry {
  return useContext(AdapterMetaContext);
}

/** Non-reactive accessor, for helpers outside a component. */
export function resolveHarnessMeta(adapterId: string): HarnessMeta {
  return adapterMetaRegistry.get(adapterId);
}

/** Reactive accessor: re-renders when the harness installs, updates, or leaves. */
export function useHarnessMeta(adapterId: string): HarnessMeta {
  const registry = useAdapterMetaRegistry();
  useSyncExternalStore(registry.subscribe, registry.getVersion, registry.getVersion);
  return registry.get(adapterId);
}

/**
 * Glyph + label for one harness, reactive.
 *
 * Rows render this inside `.map()`, where a hook cannot be called: the component
 * subscribes instead, so a harness announced over SSE relabels every row at once.
 */
export function HarnessLabel({
  adapterId,
  size = 12,
  className,
}: {
  adapterId: string;
  size?: number | undefined;
  className?: string | undefined;
}) {
  const meta = useHarnessMeta(adapterId);
  return (
    <span
      title={`Harness id: ${adapterId}`}
      className={cn('inline-flex shrink-0 items-center gap-1', className)}
    >
      <HarnessGlyph adapterId={adapterId} size={size} />
      <span className="min-w-0 truncate">{meta.label}</span>
    </span>
  );
}

/** Shared harness identity pill: glyph + resolved label, with optional raw adapter id. */
export function HarnessBadge({
  adapterId,
  size = 'sm',
  showId = false,
  className,
}: {
  adapterId: string;
  size?: 'sm' | 'md' | undefined;
  showId?: boolean | undefined;
  className?: string | undefined;
}) {
  const meta = useHarnessMeta(adapterId);
  return (
    <Badge
      variant="outline"
      size={size === 'md' ? 'status' : 'sm'}
      title={`Harness id: ${adapterId}`}
      className={cn('max-w-full gap-1.5 font-medium', className)}
    >
      <HarnessGlyph adapterId={adapterId} size={size === 'md' ? 15 : 12} />
      <span className="min-w-0 truncate">{meta.label}</span>
      {showId ? (
        <span className="min-w-0 truncate type-identifier text-muted-foreground">{adapterId}</span>
      ) : null}
    </Badge>
  );
}

/**
 * The harness's own mark, exactly as the host serves it.
 *
 * Server-decorated icons are `/api/...` URLs; the neutral fallback ships with the
 * client. Either way a harness with no icon at all still renders.
 */
export function HarnessGlyph({
  adapterId,
  size = 12,
  className,
}: {
  adapterId: string;
  size?: number | undefined;
  className?: string | undefined;
}) {
  const { lightIcon, darkIcon } = useHarnessMeta(adapterId);
  const style = { '--glyph-size': `${size}px` } as React.CSSProperties;

  return (
    <span
      aria-hidden="true"
      className={cn('relative inline-flex h-(--glyph-size) w-(--glyph-size) shrink-0', className)}
      style={style}
    >
      <img
        src={lightIcon}
        alt=""
        aria-hidden="true"
        draggable={false}
        className="absolute inset-0 size-full object-contain dark:hidden"
      />
      <img
        src={darkIcon}
        alt=""
        aria-hidden="true"
        draggable={false}
        className="absolute inset-0 hidden size-full object-contain dark:block"
      />
    </span>
  );
}
