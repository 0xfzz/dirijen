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
import { type AdapterLaunchOptions, type AgentAdapter, withLaunchEnv } from '@dirijen/core/adapter';
import { opencodeSpec } from './opencode.ts';
import { opencodeAcpSpec } from './opencode-acp.ts';
import { readOpencodeHistory } from './opencode-history.ts';
import { listOpencodeSessions } from './opencode-sessions.ts';

export { createOpencodeAdapter, opencodeAcpSpec } from './opencode-acp.ts';
export { opencodeSpec };

/** The spec with the caller's launch settings folded into argv, probe and login. */
function opencodeAcpSpecFor(options: AdapterLaunchOptions): AcpAdapterSpec {
  const binary = options.binary ?? opencodeAcpSpec.argv[0] ?? 'opencode';
  const extra = options.extraArgs ?? [];
  if (binary === opencodeAcpSpec.argv[0] && extra.length === 0) return opencodeAcpSpec;
  const login = opencodeAcpSpec.login;
  return {
    ...opencodeAcpSpec,
    argv: [binary, ...opencodeAcpSpec.argv.slice(1), ...extra],
    probe: { ...opencodeAcpSpec.probe, binary },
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
export function createAdapter(options: AdapterLaunchOptions = {}): AgentAdapter {
  const spec = opencodeAcpSpecFor(options);
  const adapter = defineAcpAdapter(spec, options.ctx ? { ctx: options.ctx } : {});
  return withLaunchEnv(adapter, options.env);
}

export default createAdapter();
