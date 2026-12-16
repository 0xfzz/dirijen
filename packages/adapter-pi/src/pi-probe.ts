/**
 * Pi binary, version, and credential detection.
 */

import { createCoreCliRunner, isRecord, sanitizeAuthLabel } from '@dirijen/adapter-utils';
import type { AdapterCtx, AuthState, ProbeResult } from '@dirijen/protocol/adapter';
import { piAgentDir } from './pi-sessions.ts';

const API_KEY_ENV_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'ANTHROPIC_OAUTH_TOKEN',
  'OPENAI_API_KEY',
  'GEMINI_API_KEY',
  'OPENROUTER_API_KEY',
  'GROQ_API_KEY',
  'DEEPSEEK_API_KEY',
  'MISTRAL_API_KEY',
  'XAI_API_KEY',
  'AWS_ACCESS_KEY_ID',
  'AWS_BEARER_TOKEN_BEDROCK',
];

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
      timeoutMs: 5_000,
    });
    const match = /(\d+\.\d+\.\d+)/.exec(stdout);
    return match?.[1] ?? match?.[0] ?? 'unknown';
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
  const authPath = `${piAgentDir(compact, ctx.homeDir())}/auth.json`;
  if (await ctx.fs.exists(authPath)) {
    try {
      const content = await ctx.fs.read(authPath);
      const parsed = JSON.parse(content) as unknown;
      if (isRecord(parsed) && Object.keys(parsed).length > 0) {
        const provider = sanitizeAuthLabel(Object.keys(parsed).slice(0, 3).join(', '));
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
  for (const name of API_KEY_ENV_VARS) {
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
