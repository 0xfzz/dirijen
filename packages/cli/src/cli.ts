#!/usr/bin/env bun
/**
 * The dev/ops binary.
 *
 * Deliberately thin: it wires argv to the command table and a runtime. Core ships
 * no harness, so the wrappers to drive are named with `--adapter` or
 * `DIRIJEN_ADAPTERS`.
 *
 * Wrappers are loaded lazily: parsing argv and opening a runtime never import
 * a wrapper module. Only a command that asks (`loadWrappers` in the context —
 * `run`, `adapters`, `models`, `model`, `conformance`)
 * pays for it, so state-only commands (`recall`, `sessions`, `read`,
 * `attention`, `skills`) work with no wrapper configured
 * at all — and read-only ones work while another process holds the state lock.
 *
 * This file is also the single OS adapter for `CliContext`: process/env/cwd,
 * clock/sleep, child-process daemon launch and signal handling are bound here
 * once; commands only see the injected ports.
 */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import {
  createCoordClient,
  isPidAlive,
  pingCoordHost,
  readCoordHostDescriptor,
  readCoordToken,
} from '@dirijen/coordination';
import { shutdownSignals } from '@dirijen/platform';
import { resolveHomeDir } from '@dirijen/platform/env';
import { nodeFileSystem, readFileSync } from '@dirijen/platform/fs';
import { type AgentAdapter, errorMessage } from '@dirijen/protocol';
import { createDirijen, createDirijenReadOnly } from '@dirijen/runtime';
import { startCoordDaemon } from './cli/agent/daemon-host.ts';
import { parseArgs } from './cli/args.ts';
import { type CliContext, COMMAND_DESCRIPTOR_TABLE, HELP } from './cli/commands.ts';
import { resolveCliConfig } from './cli/config.ts';
import { lookupCommand, runtimePolicyFor } from './cli/registry.ts';
import { loadReadOnlyAdapters, loadWrappers as loadWrapperModules, type Wrappers } from './cli/wrappers.ts';
import { readPolicyRules } from './run-once.ts';

function createOsContext(args: ReturnType<typeof parseArgs>): CliContext {
  const argv = process.argv;
  const env = process.env;
  const cwd = process.cwd();
  const homeDir = resolveHomeDir(env);
  const config = resolveCliConfig({ args, env, cwd, homeDir });
  const stateDir = config.stateDir;
  const readOnlyStateDir =
    config.stateDirs.candidates.find((candidate) =>
      nodeFileSystem.existsSync(join(candidate, 'dirijen.db')),
    ) ?? stateDir;

  let wrappersPromise: Promise<Wrappers> | undefined;
  let loadedWrappers: Wrappers | undefined;
  const loadWrappersOnce = (): Promise<Wrappers> => {
    wrappersPromise ??= loadWrapperModules(config.adapters, cwd).then((wrappers) => {
      loadedWrappers = wrappers;
      return wrappers;
    });
    return wrappersPromise;
  };

  let readOnlyAdaptersPromise: Promise<AgentAdapter[]> | undefined;
  const loadReadOnlyAdaptersOnce = (): Promise<AgentAdapter[]> => {
    readOnlyAdaptersPromise ??= loadReadOnlyAdapters({
      explicitSpecifiers: config.adapters,
      cwd,
      home: homeDir,
      ...(argv[1] !== undefined ? { cliEntryPath: argv[1] } : {}),
    });
    return readOnlyAdaptersPromise;
  };

  return {
    args,
    cwd,
    env,
    homeDir,
    execPath: process.execPath,
    ...(argv[1] !== undefined ? { entryPath: argv[1] } : {}),
    out: (line) => console.log(line),
    stderr: (text) => {
      process.stderr.write(text);
    },
    setExitCode: (code) => {
      process.exitCode = code;
    },
    readStdin: () => readFileSync(0, 'utf8'),
    now: () => Date.now(),
    sleep: (ms) =>
      new Promise<void>((done) => {
        setTimeout(done, ms);
      }),
    coordClientFactory: (options) => createCoordClient(options),
    spawnDaemon: (request) => {
      const child = spawn(request.execPath, [...request.argv], {
        detached: true,
        stdio: 'ignore',
        cwd: request.cwd,
        env: { ...request.env },
      });
      child.unref();
    },
    killProcess: (pid, signal = 'SIGTERM') => {
      process.kill(pid, signal);
    },
    waitForShutdownSignal: () =>
      new Promise<void>((done) => {
        const signals = shutdownSignals();
        const finish = (): void => {
          for (const signal of signals) process.off(signal, finish);
          done();
        };
        for (const signal of signals) process.once(signal, finish);
      }),
    coordHost: {
      readDescriptor: (dir) => readCoordHostDescriptor(dir),
      readToken: (dir) => readCoordToken(dir),
      ping: (dir, timeoutMs) => pingCoordHost(dir, timeoutMs),
      isPidAlive: (pid, startId) => isPidAlive(pid, undefined, startId),
    },
    startCoordDaemon: (request) => startCoordDaemon(request),
    loadWrappers: loadWrappersOnce,
    async withRuntime(fn) {
      const dirijen = await createDirijen({
        ...(loadedWrappers ?? {}),
        stateDir,
      });
      try {
        const policyFile = args.flag('policy');
        if (policyFile) dirijen.policy.add(await readPolicyRules(policyFile));
        await fn(dirijen);
      } finally {
        await dirijen.close();
      }
    },
    async withReadOnlyRuntime(fn) {
      const descriptor = lookupCommand(COMMAND_DESCRIPTOR_TABLE, args.command);
      const policy =
        descriptor !== undefined
          ? runtimePolicyFor(descriptor, args)
          : { readOnly: false, needsAdapters: false };
      const adapters = policy.readOnly && policy.needsAdapters ? await loadReadOnlyAdaptersOnce() : [];
      const dirijen = await createDirijenReadOnly({
        ...(adapters.length > 0 ? { adapters } : {}),
        stateDir: readOnlyStateDir,
      });
      try {
        await fn(dirijen);
      } finally {
        await dirijen.close();
      }
    },
    loadReadOnlyAdapters: loadReadOnlyAdaptersOnce,
  };
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const ctx = createOsContext(args);
  try {
    if (args.has('help') && args.command !== 'agent') {
      ctx.out(HELP);
      return;
    }
    const command = lookupCommand(COMMAND_DESCRIPTOR_TABLE, args.command);
    if (!command) {
      ctx.out(HELP);
      return;
    }
    await command.run(ctx);
  } catch (error) {
    ctx.stderr(`dirijen: ${errorMessage(error)}\n`);
    ctx.setExitCode(1);
  }
}

main().catch((error: unknown) => {
  process.stderr.write(`dirijen: ${errorMessage(error)}\n`);
  process.exitCode = 1;
});
