/**
 * Public programmatic surface types for the Dirijen web server entrypoint.
 *
 * Kept in a leaf module so CLI/config/boot helpers can share them without
 * importing the composition root (`server.ts`).
 */
import type { RunBudgetPatch } from '@dirijen/coordination';
import type { AdapterSpec } from '@dirijen/exec';
import type { FileSystem } from '@dirijen/platform/fs';
import type { Dirijen } from '@dirijen/protocol';
import type { AgentAdapter } from '@dirijen/protocol/adapter';
import type { AuthOptions } from './auth.ts';
import type { IntegrationRegistry } from './builtin-tools.ts';
import type { MetadataCache } from './caches.ts';
import type { CodeTrust } from './code-trust.ts';
import type { GitPanelReader } from './git/git-panel.ts';
import type { HarnessProvider } from './harness-registry.ts';
import type { HarnessSource } from './harnesses/discovery.ts';
import type { AdapterHarnessManager } from './harnesses/manager.ts';
import type { HttpServerAdapter } from './http-server.ts';
import type { LogBuffer, StderrWritePort } from './log-buffer.ts';
import type { ModuleResolver } from './module-resolver.ts';
import type { PluginSource } from './plugins/discovery.ts';
import type { HostResourceOptions } from './plugins/host-resources.ts';
import type { PluginManager } from './plugins/manager.ts';
import type { NativeSearchCache } from './routes/native-session-search.ts';
import type { StaticFetchOptions } from './static.ts';
import type { WireModule } from './wire.ts';

/** Minimal host path-resolution port injected from the composition root. */
export interface ServerPathPort {
  resolve(...parts: string[]): string;
}

export interface StartOptions {
  port?: number;
  host?: string;
  /** Working directory for default `.dirijen` state and project-local discovery; defaults to `process.cwd()`. */
  cwd?: string;
  /** Home directory for user-level state/discovery; defaults to `HOME`/`USERPROFILE`/`os.homedir()`. */
  homeDir?: string;
  /** Folder of built client files to serve; defaults to this package's `public/`. */
  webRoot?: string;
  /** Where core persists sessions, auth families, attachments, and the event log. Defaults to `<home>/.dirijen`. */
  stateDir?: string;
  /** Passphrase verified at `/api/auth/login` to issue access + refresh tokens. */
  password?: string;
  /** File path containing the passphrase (trailing newline stripped). */
  passwordFile?: string;
  /** Alias for `password` (e.g. from `--token` / `DIRIJEN_WEB_TOKEN`). */
  token?: string;
  /** Explicitly disable auth on loopback only (forbidden on non-loopback binds). */
  noAuth?: boolean;
  /** Trust `X-Forwarded-Proto`, `X-Forwarded-Host`, and `X-Forwarded-For` behind an HTTPS reverse proxy. */
  trustProxy?: boolean;
  /** Optional auth lifetime / rate-limit overrides. */
  auth?: Omit<AuthOptions, 'enabled' | 'password' | 'stateDir' | 'trustProxy'>;
  /** How long an attention ask waits before it is denied, in ms. `0` (default) waits. */
  attentionTimeoutMs?: number;
  /** @deprecated Use `attentionTimeoutMs`: it bounds attention waits, not turns. */
  turnTimeoutMs?: number;
  /** Bound the embedded runtime's retained event window (tests / constrained hosts). */
  historyLimit?: number;
  /** Silence the boot banner (the test wants clean output). */
  quiet?: boolean;
  /** Replace the discovered wrappers (an empty list runs with only `adapterSpecs`). */
  wrappers?: { adapters: AgentAdapter[]; adapterSpecs: AdapterSpec[] };
  /** Pluggable harness provider registry (used when `wrappers` is not supplied). */
  providers?: readonly HarnessProvider[];
  /**
   * `--adapter` specifiers: npm package names, directories, or single
   * `.ts`/`.mjs` module files. Same semantics as `@dirijen/cli`, so a harness
   * named here works in both clients.
   */
  adapters?: string[];
  /** `--adapter-dir` directories to scan for harness packages. */
  adapterDirs?: string[];
  /** `--no-default-adapters`: skip the builtin discovery scope for workspace/installed wrappers. */
  noDefaultAdapters?: boolean;
  /** Override harness discovery roots entirely (embedding / tests). */
  harnessSources?: readonly HarnessSource[];
  /** Additional Hono wire route modules mounted onto the API server. */
  extraModules?: readonly WireModule[];
  /** Override HTTP server adapter (defaults to `Bun.serve`). */
  httpServer?: HttpServerAdapter;
  /** `--safe-mode`: boot only `layer === 'builtin'` plugins (PRD §8.3). */
  safeMode?: boolean;
  /**
   * `--trust-local-code`: approve the plugins/adapters loaded from outside the
   * host bundle and `~/.dirijen`, and the `.dirijen/worktree.json` of the
   * repository at `cwd`, at their current contents.
   */
  trustLocalCode?: boolean;
  /** `--skip-integration-hooks`: integrate participant work without running git hooks. */
  skipIntegrationHooks?: boolean;
  /** `--run-token-budget` / `--run-cost-budget`: spend limit for each run, kept until changed. */
  runBudget?: RunBudgetPatch;
  /** Replace the approval gate (embedders that vet their own plugin/adapter sources). */
  codeTrust?: CodeTrust;
  /** Maximum time a plugin `onLoad`/`onStart` hook may run before quarantine. */
  pluginHookTimeoutMs?: number;
  /** Explicit CLI/config plugin directories (each a plugin root or a dir of plugin roots). */
  pluginDirs?: string[];
  /** Override the discovered plugin sources entirely (embedding / tests). */
  pluginSources?: readonly PluginSource[];
  /** Host-shipped bundled plugins root, discovered as the trusted `builtin` tier. */
  builtinPluginsDir?: string;
  /** Host-shipped harness adapter roots/packages, discovered as `builtin`. */
  builtinAdapterDirs?: readonly string[];
  /** Host resource layout overrides (manifest/package-relative discovery). */
  hostResources?: HostResourceOptions;
  /** Injectable filesystem port (embedding/tests); defaults to the platform binding. */
  fs?: FileSystem;
  /** Environment captured at start; defaults to `process.env`. */
  env?: Readonly<Record<string, string | undefined>>;
  /** Injectable clock for timestamps/cache TTLs; defaults to `Date.now`. */
  now?: () => number;
  /** Inject a host logger sink; defaults to a fresh `LogBuffer`. */
  logBuffer?: LogBuffer;
  /**
   * Opt in to tapping `process.stderr` (or `stderr`) into the log buffer.
   * The CLI entrypoint enables this; embedded hosts/tests stay isolated by default.
   */
  tapStderr?: boolean;
  /** Stderr-like port used when `tapStderr` is enabled (defaults to process.stderr). */
  stderr?: StderrWritePort;
  /** Injectable integration registry (host-scoped tools + cache). */
  integrations?: IntegrationRegistry;
  /** Injectable adapter metadata cache. */
  metadataCache?: MetadataCache;
  /** Injectable native-session search cache. */
  nativeSearchCache?: NativeSearchCache;
  /** Injectable git-panel reader/cache. */
  git?: GitPanelReader;
  /** Injectable package entry resolver for harness installs. */
  moduleResolver?: ModuleResolver;
  /** Static asset handler overrides (injected Bun/FS capabilities). */
  staticOptions?: StaticFetchOptions;
  /**
   * Extra typed specs, registered after the wrappers.
   *
   * This is also how the test stays deterministic: it passes the fixture harness
   * instead of requiring a real CLI and an API key.
   */
  adapterSpecs?: AdapterSpec[];
}

export interface Running {
  url: string;
  port: number;
  host: string;
  dirijen: Dirijen;
  /** The plugin manager, for tests and embedding (also reachable over HTTP). */
  plugins: PluginManager;
  /**
   * The harness control plane: discovery, install, hot enable/disable.
   *
   * `null` when the host supplied explicit `wrappers` — discovery would register
   * harnesses the host never asked for, so it does not run at all.
   */
  harnesses: AdapterHarnessManager | null;
  /** Host-scoped integration registry (for embedding/tests/plugin tools). */
  integrations: IntegrationRegistry;
  close(): Promise<void>;
}
