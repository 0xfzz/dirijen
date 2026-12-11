#!/usr/bin/env bun
/**
 * The dev/ops binary.
 *
 * Deliberately thin: it wires argv to the command table and a runtime. Core ships
 * no harness, so the wrappers to drive are named with `--adapter` or
 * `DIRIJEN_ADAPTERS`.
 */
import { resolve } from 'node:path';
import { createDirijen } from '@dirijen/core';
import { parseArgs } from './cli/args.ts';
import { type CliContext, COMMANDS, HELP } from './cli/commands.ts';
import { loadWrappers, wrapperSpecifiers } from './cli/wrappers.ts';
import { readPolicyRules } from './run-once.ts';

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const wrappers = await loadWrappers(wrapperSpecifiers(args.all('adapter'), process.env.DIRIJEN_ADAPTERS));
  const ctx: CliContext = {
    args,
    wrappers,
    out: (line) => console.log(line),
    async withRuntime(fn) {
      const stateDirArg = args.flag('state-dir');
      const dirijen = await createDirijen({
        ...wrappers,
        ...(stateDirArg !== undefined ? { stateDir: resolve(stateDirArg) } : {}),
      });
      try {
        const policyFile = args.flag('policy');
        if (policyFile) dirijen.policy.add(await readPolicyRules(policyFile));
        await fn(dirijen);
      } finally {
        await dirijen.close();
      }
    },
  };
  const command = COMMANDS[args.command];
  if (!command) return ctx.out(HELP);
  await command(ctx);
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`dirijen: ${message}\n`);
  process.exitCode = 1;
});
