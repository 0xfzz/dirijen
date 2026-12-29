/**
 * Client-safe plugin DTOs and wire contracts shared between `@dirijen/web`,
 * `@dirijen/web-sdk/client`, and `@dirijen/web-sdk/server`.
 *
 * Types only — zero server/Node runtime weight.
 */

import type {
  DirijenPluginManifest,
  PluginCapability,
  PluginLayer,
  PluginLifecycleState,
  PluginSourceType,
} from '../plugins/manifest.ts';

export interface PluginSnapshot {
  readonly id: string;
  readonly displayName: string;
  readonly version: string;
  readonly sourceType: PluginSourceType;
  readonly sourcePath: string;
  readonly layer: PluginLayer;
  readonly priority: number;
  readonly loadOrder: number;
  readonly enabled: boolean;
  readonly status: PluginLifecycleState;
  readonly lastError: string | null;
  readonly capabilities: readonly PluginCapability[];
  readonly requires: readonly string[];
  readonly after: readonly string[];
  readonly before: readonly string[];
  readonly settingsSchema: DirijenPluginManifest['settingsSchema'];
  readonly settings: unknown;
  readonly clientUrl?: string;
  readonly stylesUrl?: string;
  readonly grantedCaps: readonly PluginCapability[];
}

/** Shared identity/ordering core of a snapshot; bootstrap entries are a sparse view of it. */
type PluginSnapshotCore = Pick<PluginSnapshot, 'id' | 'layer' | 'priority' | 'loadOrder'>;

export interface PluginBootstrapEntry extends PluginSnapshotCore {
  readonly rev?: string | undefined;
  readonly clientUrl?: PluginSnapshot['clientUrl'];
  readonly stylesUrl?: PluginSnapshot['stylesUrl'];
  readonly settings?: PluginSnapshot['settings'];
  readonly capabilities?: PluginSnapshot['capabilities'];
  readonly grantedCaps?: PluginSnapshot['grantedCaps'];
}

export type PluginInstallPreview = Pick<
  PluginSnapshot,
  'id' | 'displayName' | 'version' | 'capabilities' | 'requires' | 'sourcePath'
> & {
  /** `null` when the plugin declares no settings schema (wire uses null, snapshot undefined). */
  readonly settingsSchema: NonNullable<PluginSnapshot['settingsSchema']> | null;
};

export interface PluginListResponse {
  readonly plugins: readonly PluginSnapshot[];
  readonly safeMode: boolean;
}

export interface PluginBootstrapResponse {
  readonly plugins: readonly PluginBootstrapEntry[];
  readonly safeMode: boolean;
}

export interface PluginInstallPreviewResponse {
  readonly plugin: PluginInstallPreview;
  readonly preview: true;
  readonly restartRequired: false;
}

export interface PluginInstallResponse {
  readonly plugin: PluginSnapshot | PluginInstallPreview;
  readonly restartRequired: boolean;
}

export interface PluginToggleResponse {
  readonly plugin: PluginSnapshot;
  readonly restartRequired: boolean;
}

export interface PluginReorderResponse {
  readonly plugins: readonly PluginSnapshot[];
}

export interface PluginSettingsResponse {
  readonly plugin: PluginSnapshot;
}

/** Install from a local folder (`path`) or an already-installed package (`package`), never both. */
export type PluginInstallBody = (
  | { readonly path: string; readonly package?: undefined }
  | { readonly package: string; readonly path?: undefined }
) & {
  readonly overwrite?: boolean;
  readonly preview?: boolean;
};

export interface PluginReorderBody {
  readonly order: readonly string[];
}

export interface PluginSettingsUpdateBody {
  readonly settings: Record<string, unknown>;
}

/** Canonical plugin KV scope key (`global`, `workspace:<id>`, or `session:<id>`). */
export type PluginKvScope = 'global' | `workspace:${string}` | `session:${string}`;
/** Backwards-compatible alias for {@link PluginKvScope}. */
export type PluginKvScopeKey = PluginKvScope;

export interface PluginKvGetResponse<T = unknown> {
  readonly scope: PluginKvScope;
  readonly key?: string;
  readonly value?: T;
  readonly entries?: Record<string, T>;
}

export interface PluginKvPutBody<T = unknown> {
  readonly scope?: PluginKvScope | undefined;
  readonly key: string;
  readonly value: T;
}

export interface PluginKvPutResponse<T = unknown> {
  readonly scope: PluginKvScope;
  readonly key: string;
  readonly value: T;
}
