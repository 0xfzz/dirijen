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
 */
import { resolve } from 'node:path';
import { errorMessage } from '@dirijen/protocol';
import { createDirijen, createDirijenReadOnly } from '@dirijen/runtime';
import { parseArgs } from './cli/args.ts';
import { type CliContext, COMMANDS, HELP } from './cli/commands.ts';
import { lookupCommand } from './cli/registry.ts';
import {
  loadReadOnlyAdapters,
  loadWrappers as loadWrapperModules,
  type Wrappers,
  wrapperSpecifiers,
} from './cli/wrappers.ts';
import { readPolicyRules } from './run-once.ts';

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const stateDirArg = args.flag('state-dir');
  const stateDir = stateDirArg !== undefined ? resolve(stateDirArg) : undefined;

  let wrappersPromise: Promise<Wrappers> | undefined;
  let loadedWrappers: Wrappers | undefined;
  const loadWrappersOnce = (): Promise<Wrappers> => {
    wrappersPromise ??= loadWrapperModules(
      wrapperSpecifiers(args.all('adapter'), process.env['DIRIJEN_ADAPTERS']),
    ).then((wrappers) => {
      loadedWrappers = wrappers;
      return wrappers;
    });
    return wrappersPromise;
  };

  const ctx: CliContext = {
    args,
    out: (line) => console.log(line),
    loadWrappers: loadWrappersOnce,
    async withRuntime(fn) {
      const dirijen = await createDirijen({
        ...(loadedWrappers ?? {}),
        ...(stateDir !== undefined ? { stateDir } : {}),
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
      const needsAdapters =
        args.command === 'read' ||
        args.command === 'recall' ||
        (args.command === 'sessions' && args.positional(0) === 'search');
      const adapters = needsAdapters
        ? await loadReadOnlyAdapters({
            explicitSpecifiers: wrapperSpecifiers(args.all('adapter'), process.env['DIRIJEN_ADAPTERS']),
            cwd: process.cwd(),
            ...(process.argv[1] !== undefined ? { cliEntryPath: process.argv[1] } : {}),
          })
        : [];
      const dirijen = await createDirijenReadOnly({
        ...(adapters.length > 0 ? { adapters } : {}),
        ...(stateDir !== undefined ? { stateDir } : {}),
      });
      try {
        await fn(dirijen);
      } finally {
        await dirijen.close();
      }
    },
  };
  const command = lookupCommand(COMMANDS, args.command);
  if (!command) return ctx.out(HELP);
  await command(ctx);
}

main().catch((error: unknown) => {
  const message = errorMessage(error);
  process.stderr.write(`dirijen: ${message}\n`);
  process.exitCode = 1;
});
