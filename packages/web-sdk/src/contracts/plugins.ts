/**
 * Client-safe plugin DTOs and wire contracts shared between `@dirijen/web`,
 * `@dirijen/web-sdk/client`, and `@dirijen/web-sdk/server`.
 *
 * Types only — zero server/Node runtime weight.
 */

import type { DirijenPluginManifest, PluginCapability, PluginLifecycleState } from '../plugins/manifest.ts';

export interface PluginSnapshot {
  readonly id: string;
  readonly displayName: string;
  readonly version: string;
  readonly sourceType: string;
  readonly sourcePath: string;
  readonly layer: string;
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

export interface PluginBootstrapEntry {
  readonly id: string;
  readonly layer: string;
  readonly priority: number;
  readonly loadOrder: number;
  readonly rev?: string | undefined;
  readonly clientUrl?: string | undefined;
  readonly stylesUrl?: string | undefined;
  readonly settings?: unknown;
  readonly capabilities?: readonly PluginCapability[] | undefined;
  readonly grantedCaps?: readonly PluginCapability[] | undefined;
}

export interface PluginInstallPreview {
  readonly id: string;
  readonly displayName: string;
  readonly version: string;
  readonly capabilities: readonly PluginCapability[];
  readonly requires: readonly string[];
  readonly settingsSchema: DirijenPluginManifest['settingsSchema'] | null;
  readonly sourcePath: string;
}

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

export interface PluginInstallBody {
  readonly path: string;
  readonly overwrite?: boolean;
  readonly preview?: boolean;
}

export interface PluginReorderBody {
  readonly order: readonly string[];
}

export interface PluginSettingsUpdateBody {
  readonly settings: Record<string, unknown>;
}

export type PluginKvScopeKey = 'global' | `workspace:${string}` | `session:${string}`;

export interface PluginKvGetResponse<T = unknown> {
  readonly scope: PluginKvScopeKey;
  readonly key?: string;
  readonly value?: T;
  readonly entries?: Record<string, T>;
}

export interface PluginKvPutBody<T = unknown> {
  readonly scope?: PluginKvScopeKey | undefined;
  readonly key: string;
  readonly value: T;
}

export interface PluginKvPutResponse<T = unknown> {
  readonly scope: PluginKvScopeKey;
  readonly key: string;
  readonly value: T;
}
