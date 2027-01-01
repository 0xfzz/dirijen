import type { FileSystem } from '@dirijen/platform/fs';
import type { AdapterInfo, Dirijen } from '@dirijen/protocol';
import type {
  AdapterIconUrls,
  AdapterInstallPreview,
  AdapterInstallRequest,
  AdapterInstallResponse,
  AdapterToggleResponse,
  DecoratedAdapterInfo,
  ManagedAdapterSnapshot,
} from '@dirijen/web-sdk';
import type { PluginHarnessProvider, ServerHookPipeline, SqlDatabase } from '@dirijen/web-sdk/server';
import type * as Layer from 'effect/Layer';
import type { CodeTrust } from '../../code-trust.ts';
import type { LogBuffer } from '../../log-buffer.ts';
import type { ModuleResolver } from '../../module-resolver.ts';
import type { HostResourceOptions } from '../../plugins/host-resources.ts';
import type { ContainedIconAsset } from '../assets.ts';
import type { HarnessSource } from '../discovery.ts';
import type { HarnessControlServices } from '../services.ts';
import type { HarnessStoragePort } from '../storage.ts';
import type { HarnessLifecycleStore } from '../store.ts';

export interface AdapterHarnessManagerOptions {
  /** Core adapter registry; optional when a `services` Layer supplies it. */
  readonly dirijen?: Dirijen;
  /** SQLite handle; optional when `store` or a `services` Layer is supplied. */
  readonly db?: SqlDatabase;
  readonly sources: readonly HarnessSource[];
  /** Approval gate checked before a harness is loaded; omit only when `sources` are pre-vetted. */
  readonly trust?: CodeTrust;
  /** Working directory used to resolve relative install paths. */
  readonly cwd: string;
  /** `--no-default-adapters`: discovery already skipped builtins; kept for reporting. */
  readonly noDefaultAdapters?: boolean;
  /** Host-shipped adapter roots/packages (trusted `builtin` tier). */
  readonly builtinAdapterDirs?: readonly string[];
  /** Package-relative/manifest host resource overrides for builtin discovery. */
  readonly hostResources?: HostResourceOptions;
  readonly hooks?: ServerHookPipeline;
  readonly logBuffer?: LogBuffer;
  /** Install/uninstall storage; defaults to the user-tier directory. */
  readonly storage?: HarnessStoragePort;
  /** Overridable lifecycle store for tests. */
  readonly store?: HarnessLifecycleStore;
  /** Injectable filesystem port; defaults to the platform Node/Bun binding. */
  readonly fs?: FileSystem;
  /** Injectable package entry resolver; defaults to the Node/Bun binding. */
  readonly moduleResolver?: ModuleResolver;
  /** Clock for record timestamps and staging/backup names; defaults to `Date.now`. */
  readonly now?: () => number;
  /**
   * Invalidation seam fired after a harness adapter is registered/unregistered
   * so host caches (metadata/native search/etc.) can drop stale entries.
   */
  readonly onAdaptersChanged?: (adapterId?: string) => void;
  /**
   * Complete override for the control-plane ports. When omitted, a Layer is
   * built from `store`/`storage`/`adapters` (or their defaults).
   */
  readonly services?: Layer.Layer<HarnessControlServices>;
}

export interface AdapterHarnessManager {
  readonly sources: readonly HarnessSource[];
  readonly noDefaultAdapters: boolean;
  /** Discover, then load and register every enabled harness. */
  start(): Promise<void>;
  list(): Promise<ManagedAdapterSnapshot[]>;
  get(id: string): Promise<ManagedAdapterSnapshot>;
  /** Icon URLs for any known harness, for `/api/info` decoration. */
  iconUrlsFor(id: string): AdapterIconUrls | null;
  /** `AdapterInfo` plus the host-resolved icon URLs. */
  decorate(info: AdapterInfo): DecoratedAdapterInfo;
  /** Serve one icon file from a harness root, contained and size-bounded. */
  readIcon(id: string, relPath: string): Promise<ContainedIconAsset | null>;
  /** A `harness:provider` plugin's contribution; returns a disposer. */
  registerPluginProvider(pluginId: string, provider: PluginHarnessProvider): () => void;
  preview(request: AdapterInstallRequest): Promise<AdapterInstallPreview>;
  install(request: AdapterInstallRequest): Promise<AdapterInstallResponse>;
  enable(id: string): Promise<AdapterToggleResponse>;
  disable(id: string, opts?: { force?: boolean }): Promise<AdapterToggleResponse>;
  reload(id: string): Promise<AdapterToggleResponse>;
  probe(id: string): Promise<AdapterToggleResponse>;
  updateSettings(id: string, settings: Record<string, unknown>): Promise<AdapterToggleResponse>;
  uninstall(id: string): Promise<{ removed: boolean }>;
  /** Stop every plugin contribution (shutdown). */
  dispose(): Promise<void>;
}
