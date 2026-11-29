#!/usr/bin/env node
/**
 * The dev/ops binary (ch. 5 §5.1).
 *
 * Deliberately thin: it wires argv to the command table and a runtime. A CLI is
 * **not** a product surface in v1 — if a command needs logic that is not in core,
 * the logic belongs in core (rule R2, ch. 7 §7.4). Core ships no harness, so the
 * wrappers to drive are named with `--adapter` or `DIRIJEN_ADAPTERS`.
 */
import { parseArgs } from './cli/args.ts';
import { type CliContext, COMMANDS, HELP } from './cli/commands.ts';
import { loadWrappers, wrapperSpecifiers } from './cli/wrappers.ts';
import { createDirijen } from './index.ts';

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const wrappers = await loadWrappers(wrapperSpecifiers(args.all('adapter'), process.env.DIRIJEN_ADAPTERS));
  const ctx: CliContext = {
    args,
    wrappers,
    out: (line) => console.log(line),
    async withRuntime(fn) {
      const dirijen = await createDirijen({
        ...wrappers,
        policyFile: args.flag('policy'),
        statusOsc: args.has('status-osc'),
      });
      try {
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
