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

export interface HarnessMeta {
  readonly label: string;
  readonly lightIcon: string;
  readonly darkIcon: string;
}

/** The neutral mark every unknown harness falls back to. */
export const FALLBACK_HARNESS_ICON = {
  light: '/icons/harness/agent-light.svg',
  dark: '/icons/harness/agent-dark.svg',
} as const;

/** What the host tells the client about one harness's identity. */
export interface HarnessMetaInput {
  readonly id: string;
  /** Human label; defaults to a title-cased id. */
  readonly label?: string | null;
  readonly iconUrls?: { readonly light: string; readonly dark: string } | null;
}

/**
 * One normalization for every read AND write.
 *
 * `get` looked up `id.trim().toLowerCase()` while `hydrate`/`upsert`/`remove`
 * stored the raw id, so a BYO harness with a mixed-case id rendered as the neutral
 * fallback even after it had been announced.
 */
function normalizeAdapterId(adapterId: string): string {
  return adapterId.trim().toLowerCase();
}

function formatFallbackHarnessLabel(adapterId: string): string {
  const trimmed = adapterId.trim();
  if (trimmed === '') return 'Agent';
  return trimmed
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function metaOf(input: HarnessMetaInput): HarnessMeta {
  const label = typeof input.label === 'string' && input.label.trim() !== '' ? input.label : null;
  return {
    label: label ?? formatFallbackHarnessLabel(input.id),
    lightIcon: input.iconUrls?.light ?? FALLBACK_HARNESS_ICON.light,
    darkIcon: input.iconUrls?.dark ?? FALLBACK_HARNESS_ICON.dark,
  };
}

/**
 * The live, data-driven harness identity registry.
 *
 * Declarative rather than a closed table: `hydrate` replaces the whole view from
 * one server response, and `upsert`/`remove` follow the runtime stream so a
 * harness installed in another tab shows up here without a reload.
 */
export class AdapterMetaRegistry {
  readonly #entries = new Map<string, HarnessMeta>();
  readonly #listeners = new Set<() => void>();
  #version = 0;

  /** Stable subscription for `useSyncExternalStore`. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** Monotonic snapshot: cheap to compare and never allocates. */
  readonly getVersion = (): number => this.#version;

  /** Ids the registry currently knows, in a stable order. */
  ids(): string[] {
    return [...this.#entries.keys()].sort();
  }

  get(adapterId: string): HarnessMeta {
    const known = this.#entries.get(normalizeAdapterId(adapterId));
    if (known !== undefined) return known;
    return {
      label: formatFallbackHarnessLabel(adapterId),
      lightIcon: FALLBACK_HARNESS_ICON.light,
      darkIcon: FALLBACK_HARNESS_ICON.dark,
    };
  }

  /** Replace the whole view from one authoritative server response. */
  hydrate(entries: readonly HarnessMetaInput[]): void {
    this.#entries.clear();
    for (const entry of entries) this.#entries.set(normalizeAdapterId(entry.id), metaOf(entry));
    this.#emit();
  }

  upsert(entry: HarnessMetaInput): void {
    this.#entries.set(normalizeAdapterId(entry.id), metaOf(entry));
    this.#emit();
  }

  remove(adapterId: string): void {
    if (this.#entries.delete(normalizeAdapterId(adapterId))) this.#emit();
  }

  #emit(): void {
    this.#version += 1;
    for (const listener of this.#listeners) listener();
  }
}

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
      <span>{meta.label}</span>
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
        <span className="min-w-0 truncate font-mono font-normal text-muted-foreground">{adapterId}</span>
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
