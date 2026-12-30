/**
 * Startup configuration resolution for `startServer()`.
 *
 * Separates explicit programmatic options from ambient environment values
 * (programmatic callers stay isolated from `.env` credentials unless they
 * inject `opts.env`), resolves the state directory, and enforces fail-closed
 * auth bind rules before any resources are opened.
 */

import { DEFAULT_WEB_PORT } from '@dirijen/platform/config';
import { legacyStateDirs, resolveHomeDir, resolveStateDir } from '@dirijen/platform/env';
import { type FileSystem, nodeFileSystem } from '@dirijen/platform/fs';
import {
  DEFAULT_WEB_ATTENTION_TIMEOUT_MS,
  DEFAULT_WEB_PLUGIN_HOOK_TIMEOUT_MS,
} from '@dirijen/platform/timeouts';
import { LOOPBACK_HOSTS } from './auth/loopback-guard.ts';
import type { ServerPathPort, StartOptions } from './server-types.ts';
import { parseWebEnv, type WebEnvConfig } from './state/server-env.ts';

export interface ResolvedStartConfig {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly envConfig: WebEnvConfig;
  readonly applyEnvOptions: boolean;
  readonly fs: FileSystem;
  readonly now: () => number;
  readonly host: string;
  readonly port: number;
  readonly cwd: string;
  readonly homeDir: string;
  readonly stateDir: string;
  readonly legacyStateRoots: readonly string[];
  readonly attentionTimeoutMs: number;
  readonly pluginHookTimeoutMs: number;
  readonly isLoopback: boolean;
  readonly explicitNoAuth: boolean;
  readonly trustProxy: boolean;
  readonly safeMode: boolean;
  readonly rawPassword: string | undefined;
}

async function resolvePasswordOption(
  opts: { password?: string | undefined; token?: string | undefined; passwordFile?: string | undefined },
  fs: FileSystem = nodeFileSystem,
): Promise<string | undefined> {
  const inline = opts.password ?? opts.token;
  if (inline !== undefined) return inline;
  if (opts.passwordFile !== undefined) {
    const raw = await fs.readFile(opts.passwordFile, 'utf8');
    return raw.replace(/\r?\n$/, '');
  }
  return undefined;
}

export async function resolveStartConfig(
  opts: StartOptions,
  paths: ServerPathPort,
): Promise<ResolvedStartConfig> {
  const env = opts.env ?? process.env;
  const envConfig = parseWebEnv(env);
  // Programmatic/test callers stay isolated from ambient `.env` credentials;
  // the CLI entrypoint resolves env values into explicit `StartOptions`, and an
  // explicitly injected `opts.env` opts into env-derived runtime settings.
  const applyEnvOptions = opts.env !== undefined;
  const envHost = applyEnvOptions ? envConfig.host : undefined;
  const envPort = applyEnvOptions ? envConfig.port : undefined;
  const envNoAuth = applyEnvOptions ? envConfig.noAuth : false;
  const envTrustProxy = applyEnvOptions ? envConfig.trustProxy : false;
  const envSafeMode = applyEnvOptions ? envConfig.safeMode : false;
  const envPassword = applyEnvOptions ? (envConfig.password ?? envConfig.token) : undefined;
  const envPasswordFile = applyEnvOptions ? envConfig.passwordFile : undefined;
  const fs = opts.fs ?? nodeFileSystem;
  const now = opts.now ?? Date.now;
  const host = opts.host ?? envHost ?? '127.0.0.1';
  const port = opts.port ?? envPort ?? DEFAULT_WEB_PORT;
  const cwd = paths.resolve(opts.cwd ?? process.cwd());
  const homeDir = opts.homeDir ?? resolveHomeDir(env);
  const stateDir = resolveStateDir({
    flag: opts.stateDir,
    env,
    homeDir,
    cwd,
  });
  const legacyStateRoots = legacyStateDirs({
    flag: opts.stateDir,
    env,
    homeDir,
    cwd,
  }).filter((dir) => dir !== stateDir);
  const attentionTimeoutMs =
    opts.attentionTimeoutMs ??
    opts.turnTimeoutMs ??
    envConfig.attentionTimeoutMs ??
    DEFAULT_WEB_ATTENTION_TIMEOUT_MS;
  const pluginHookTimeoutMs =
    opts.pluginHookTimeoutMs ??
    (applyEnvOptions ? envConfig.pluginHookTimeoutMs : undefined) ??
    DEFAULT_WEB_PLUGIN_HOOK_TIMEOUT_MS;
  const isLoopback = LOOPBACK_HOSTS.has(host);
  const explicitNoAuth = opts.noAuth ?? envNoAuth;
  const trustProxy = opts.trustProxy ?? envTrustProxy;
  const safeMode = opts.safeMode ?? envSafeMode;

  if (!isLoopback && explicitNoAuth) {
    throw new Error(
      `refusing to bind ${host} with --no-auth — pass --password <secret> or set DIRIJEN_WEB_PASSWORD. ` +
        'A non-loopback bind exposes every session on this machine.',
    );
  }

  const inlinePassword = opts.password ?? opts.token ?? envPassword;
  const passwordFile =
    opts.passwordFile ?? (envPasswordFile !== undefined ? paths.resolve(cwd, envPasswordFile) : undefined);
  const rawPassword = await resolvePasswordOption(
    {
      ...(inlinePassword !== undefined ? { password: inlinePassword } : {}),
      ...(passwordFile !== undefined ? { passwordFile } : {}),
    },
    fs,
  );
  if (!explicitNoAuth && (rawPassword === undefined || rawPassword.trim() === '')) {
    throw new Error(
      `refusing to start on ${host} without authentication — set DIRIJEN_WEB_PASSWORD (or pass --password / --password-file). ` +
        'For local loopback development only, pass --no-auth.',
    );
  }

  return {
    env,
    envConfig,
    applyEnvOptions,
    fs,
    now,
    host,
    port,
    cwd,
    homeDir,
    stateDir,
    legacyStateRoots,
    attentionTimeoutMs,
    pluginHookTimeoutMs,
    isLoopback,
    explicitNoAuth,
    trustProxy,
    safeMode,
    rawPassword,
  };
}
