/**
 * `@dirijen/adapter-opencode` — wraps OpenCode for the Dirijen Protocol.
 *
 * Two wrappers, for two ways to drive OpenCode:
 *   - `createAdapter()` / `createOpencodeAdapter()` — `opencode acp` over ACP: runs
 *     and long-lived sessions, live model and mode changes, interrupt, permission
 *     asks. This is the package's default export.
 *   - `opencodeSpec` — `opencode run`, one process per turn. Kept as a named export
 *     for explicit one-shot callers.
 *
 * The default export used to be `opencodeSpec`, so a generic `--adapter
 * @dirijen/adapter-opencode` silently loaded the DEGRADED one-shot wrapper.
 */
import { type AcpAdapterSpec, defineAcpAdapter } from '@dirijen/acp';
import { withModelWindows } from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import {
  type AdapterLaunchOptions,
  type AgentAdapter,
  normalizeLaunchEnv,
  withLaunchEnv,
} from '@dirijen/protocol/adapter';
import { opencodeDescriptor } from './descriptor.ts';
import { opencodeProbeAuth } from './opencode.ts';
import { bindOpencodeAcpSpec, opencodeAcpSpec } from './opencode-acp.ts';
import { readOpencodeHistory } from './opencode-history.ts';
import { readOpencodeModelWindows } from './opencode-model-windows.ts';
import { withOpencodeNormalization } from './opencode-normalize.ts';
import { listOpencodeSessions } from './opencode-sessions.ts';

export { OPENCODE_PROBE_AUTH, opencodeProbeAuth, opencodeSpec, parseOpencodeAuthList } from './opencode.ts';
export { createOpencodeAdapter, opencodeAcpSpec } from './opencode-acp.ts';

export interface OpencodeAdapterOptions extends AdapterLaunchOptions {
  /** Pass `--standalone` to supported CLI probes (auth) to bypass background `opencode service` daemons (default `true`). */
  standalone?: boolean;
  /** Optional `XDG_CONFIG_HOME` override. */
  configDir?: string;
  /** Optional `XDG_DATA_HOME` override. */
  dataDir?: string;
}

/** The spec with the caller's launch settings folded into argv, probe and login. */
function opencodeAcpSpecFor(options: OpencodeAdapterOptions, binary: string): AcpAdapterSpec {
  const extra = options.extraArgs ?? [];
  const standalone = options.standalone !== false;
  const login = opencodeAcpSpec.login;
  return {
    ...opencodeAcpSpec,
    // `opencode acp` rejects `--standalone` and already runs standalone over stdio.
    argv: [binary, ...opencodeDescriptor.acpArgs, ...extra],
    probe: { ...opencodeAcpSpec.probe, binary, auth: opencodeProbeAuth(standalone) },
    ...(login ? { login: { ...login, argv: [binary, ...login.argv.slice(1)] } } : {}),
    ...(options.binary
      ? {
          nativeSessions: (opts) => listOpencodeSessions({ ...opts, binary }),
          nativeHistory: (opts) => readOpencodeHistory({ ...opts, binary }),
        }
      : {}),
  };
}

/** BYOH factory: the long-lived ACP adapter, with the host's launch settings. */
export function createAdapter(options: OpencodeAdapterOptions = {}): AgentAdapter {
  const ctx = options.ctx ?? createCtx({ quiet: true });
  const binary = options.binary ?? opencodeDescriptor.binary;
  const spec = bindOpencodeAcpSpec(opencodeAcpSpecFor(options, binary), ctx, { binary });
  const adapter = withModelWindows(withOpencodeNormalization(defineAcpAdapter(spec, { ctx })), (env) =>
    readOpencodeModelWindows(ctx, binary, env),
  );
  const baseEnv = normalizeLaunchEnv(options.env);
  const env: Record<string, string> = { ...baseEnv };
  if (options.configDir?.trim()) {
    env[opencodeDescriptor.configDir.envVar] = options.configDir.trim();
  }
  if (options.dataDir?.trim()) env[opencodeDescriptor.dataDir.envVar] = options.dataDir.trim();
  return withLaunchEnv(adapter, Object.keys(env).length > 0 ? env : undefined);
}

export default createAdapter();
