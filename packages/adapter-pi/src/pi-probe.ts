/**
 * Pi binary, version, and credential detection.
 */

import { createCoreCliRunner, isRecord, sanitizeAuthLabel } from '@dirijen/harness-kit';
import { type AdapterCtx, type AuthState, type ProbeResult, parseJson } from '@dirijen/protocol/adapter';
import { PI_DESCRIPTOR } from './descriptor.ts';
import { piAgentDir } from './pi-sessions.ts';

/** Read Pi's semantic version via `createCoreCliRunner` (drains stderr cleanly). */
export async function readPiVersion(
  ctx: AdapterCtx,
  binary: string,
  env?: Record<string, string>,
): Promise<string> {
  const run = createCoreCliRunner(ctx);
  try {
    const { stdout } = await run(binary, ['--version'], {
      ...(env === undefined ? {} : { env }),
      timeoutMs: PI_DESCRIPTOR.timeouts.versionProbeMs,
    });
    const match = PI_DESCRIPTOR.versionRegex.exec(stdout);
    return match?.[1] ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Detect Pi credentials from `auth.json` or injected/process provider env vars. */
export async function detectPiAuth(ctx: AdapterCtx, env?: Record<string, string>): Promise<AuthState> {
  const source = env ?? ctx.env();
  const compact: Record<string, string> = {};
  for (const [k, v] of Object.entries(source)) {
    if (v !== undefined) compact[k] = v;
  }
  const authPath = `${piAgentDir(compact, ctx.homeDir())}/${PI_DESCRIPTOR.paths.authFile}`;
  if (await ctx.fs.exists(authPath)) {
    try {
      const content = await ctx.fs.read(authPath);
      const parsed = parseJson(content);
      if (isRecord(parsed) && Object.keys(parsed).length > 0) {
        const provider = sanitizeAuthLabel(
          Object.keys(parsed).slice(0, PI_DESCRIPTOR.limits.authProviderKeys).join(', '),
        );
        return {
          state: 'authenticated',
          mode: 'oauth-personal',
          ...(provider ? { provider } : {}),
        };
      }
    } catch {
      /* fall back to env var check */
    }
  }
  for (const name of PI_DESCRIPTOR.apiKeyEnvVars) {
    const val = source[name];
    if (val && val.trim() !== '') {
      return { state: 'authenticated', mode: 'api-key', provider: `env:${name}` };
    }
  }
  return { state: 'unauthenticated', reason: 'no Pi credentials in auth.json or provider env vars' };
}

/** Probe Pi installation, version, and authentication state. */
export async function probePi(
  ctx: AdapterCtx,
  binaryName: string,
  env?: Record<string, string>,
): Promise<ProbeResult> {
  const binary = await ctx.which(binaryName);
  if (!binary) return { installed: false, reason: `'${binaryName}' is not on PATH` };
  const version = await readPiVersion(ctx, binary, env);
  const auth = await detectPiAuth(ctx, env);
  return { installed: true, binary, version, auth };
}
