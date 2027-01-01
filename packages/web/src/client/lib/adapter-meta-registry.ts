/**
 * Pure harness identity registry.
 *
 * Extracted from `lib/harness-meta.tsx` so hydrate/upsert/remove normalization,
 * fallback glyph/label, version monotonicity, and listener notification can be
 * modeled without React or the UI Badge components.
 */
import { formatIdentifierLabel } from '@dirijen/web-sdk';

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

/** Canonical key: every read and write normalizes the same way. */
export function normalizeAdapterId(adapterId: string): string {
  return adapterId.trim().toLowerCase();
}

/** Human-facing short harness label, stripping trailing parenthetical notes like "(spawns …)". */
export function shortHarnessName(label: string): string {
  const short = label.split(' (')[0]?.trim();
  return short === undefined || short === '' ? label.trim() : short;
}

export function metaOf(input: HarnessMetaInput): HarnessMeta {
  const label = typeof input.label === 'string' && input.label.trim() !== '' ? input.label : null;
  return {
    label: label ?? (formatIdentifierLabel(input.id) || 'Agent'),
    lightIcon: input.iconUrls?.light ?? FALLBACK_HARNESS_ICON.light,
    darkIcon: input.iconUrls?.dark ?? FALLBACK_HARNESS_ICON.dark,
  };
}

/** The live, data-driven harness identity registry (declarative, not a closed table). */
export class AdapterMetaRegistry {
  readonly #entries = new Map<string, HarnessMeta>();
  readonly #listeners = new Set<() => void>();
  #version = 0;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  readonly getVersion = (): number => this.#version;

  ids(): string[] {
    return [...this.#entries.keys()].sort();
  }

  get(adapterId: string): HarnessMeta {
    const known = this.#entries.get(normalizeAdapterId(adapterId));
    if (known !== undefined) return known;
    return {
      label: formatIdentifierLabel(adapterId) || 'Agent',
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
