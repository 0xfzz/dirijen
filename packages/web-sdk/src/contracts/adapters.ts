/**
 * Adapter-harness wire DTOs for the harness control plane (interface C).
 *
 * Types only — imported by both halves of the app, so it must carry no runtime
 * weight. These extend `AdapterInfo` (interface B) rather than replacing it: the
 * protocol's view of an adapter is unchanged, and everything a MANAGE UI needs
 * (icons, enablement, settings, live probe) is additive and optional.
 */

import type {
  AdapterInfo,
  AdapterSource,
  Capabilities,
  IntegrationKind,
  IntegrationStatus,
  ProbeResult,
} from '@dirijen/protocol';
import type { PluginSettingsSchema } from '../plugins/manifest.ts';

/** Where the browser fetches this harness's brand marks. */
export interface AdapterIconUrls {
  readonly light: string;
  readonly dark: string;
}

/** `AdapterInfo` plus the host-resolved decoration a UI renders directly. */
export interface DecoratedAdapterInfo extends AdapterInfo {
  readonly iconUrls?: AdapterIconUrls | null;
}

/** Lifecycle of one managed harness, as the host sees it. */
export type ManagedAdapterStatus = 'active' | 'disabled' | 'error';

/**
 * One adapter package as the harness control plane knows it.
 *
 * A snapshot, not a live handle: `adapterInfo` is present only when the wrapper
 * actually loaded into core (or was successfully previewed), so a harness that is
 * installed but broken is still representable — with `status: 'error'` and its
 * `error` message — instead of vanishing from the list.
 */
export interface ManagedAdapterSnapshot {
  readonly id: string;
  readonly displayName: string;
  readonly description?: string;
  readonly version: string;
  readonly contractVersion: number;
  readonly source: AdapterSource;
  /** Absolute path to the package/device root the wrapper was loaded from. */
  readonly sourcePath: string;
  readonly enabled: boolean;
  readonly status: ManagedAdapterStatus;
  readonly error?: string | null;
  readonly iconUrls: AdapterIconUrls | null;
  readonly settings: Record<string, unknown>;
  readonly settingsSchema: PluginSettingsSchema | null;
  /** Present when loaded into core (or previewed), including capabilities/tier/auth/session shape. */
  readonly adapterInfo: DecoratedAdapterInfo | null;
  /** Live or cached probe state (`installed`, `binary`, `version`, `auth`). */
  readonly probe: ProbeResult | null;
}

/** Install one harness: a directory, a single module file, or a package specifier. */
export interface AdapterInstallRequest {
  /** Local directory path, single `.ts`/`.mjs`/`.js` file path, or npm/workspace package specifier. */
  readonly source: string;
  readonly kind?: 'path' | 'package';
  /** Validate and probe without installing (nothing is written to the host). */
  readonly preview?: boolean;
  /** Replace an existing installation of the same id. */
  readonly overwrite?: boolean;
  readonly settings?: Record<string, unknown>;
}

/** What a preview reports before anything is installed. */
export interface AdapterInstallPreview
  extends Pick<
    ManagedAdapterSnapshot,
    'id' | 'displayName' | 'version' | 'contractVersion' | 'settingsSchema'
  > {
  readonly description?: string;
  readonly tier?: 'T0' | 'T1' | 'T2';
  readonly capabilities?: Capabilities;
  readonly probe?: ProbeResult | null;
  /** Package/device root the preview resolved from. */
  readonly source: string;
}

export interface AdapterCatalogResponse {
  readonly adapters: ManagedAdapterSnapshot[];
}

export interface AdapterInstallResponse {
  readonly adapter: ManagedAdapterSnapshot;
  readonly preview: AdapterInstallPreview | null;
  /** Always `false` for harnesses: the manager installs them without a restart. */
  readonly restartRequired: boolean;
}

export interface AdapterSettingsUpdateBody {
  readonly settings: Record<string, unknown>;
}

export interface AdapterToggleResponse {
  readonly adapter: ManagedAdapterSnapshot;
  readonly restartRequired: boolean;
}

/** One portable host integration descriptor, without its install payload. */
export interface AdapterIntegrationSummary {
  readonly id: string;
  readonly kind: IntegrationKind;
  readonly name: string;
  readonly title: string;
  readonly description?: string;
}

/** Per-harness status for every built-in integration. */
export interface AdapterIntegrationRow {
  readonly adapterId: string;
  readonly displayName: string;
  readonly statuses: IntegrationStatus[];
}

export interface AdapterIntegrationsResponse {
  readonly integrations: AdapterIntegrationSummary[];
  readonly adapters: AdapterIntegrationRow[];
}

export interface AdapterIntegrationInstallRequest {
  readonly adapterId?: string;
  readonly integrationId?: string;
  readonly cwd?: string;
}

export interface AdapterIntegrationInstallResult {
  readonly adapterId: string;
  readonly integrationId: string;
  readonly ok: boolean;
  readonly status?: IntegrationStatus;
  readonly error?: string;
}

export interface AdapterIntegrationInstallResponse {
  readonly results: AdapterIntegrationInstallResult[];
}
