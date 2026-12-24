/**
 * The `bun run conformance` entrypoint.
 *
 *   bun src/conformance/run.ts --adapter <module> [<adapter-id> …]
 *
 * Core ships no harness, so the wrappers to check are loaded the same way the
 * CLI loads them (`--adapter`, `DIRIJEN_ADAPTERS`). With no ids, every loaded
 * adapter is checked.
 */
import { createDirijen } from '@dirijen/runtime';
import { parseArgs } from '../cli/args.ts';
import { conformanceFailed, conformanceMark, selectConformanceTargets } from '../cli/conformance-format.ts';
import { loadWrappers, wrapperSpecifiers } from '../cli/wrappers.ts';
import { runConformance } from './suite.ts';

const args = parseArgs(['conformance', ...process.argv.slice(2)]);
const wrappers = await loadWrappers(wrapperSpecifiers(args.all('adapter'), process.env['DIRIJEN_ADAPTERS']));
const dirijen = await createDirijen({ ...wrappers, interactive: false });
try {
  const ids = (await dirijen.adapters.list()).map((a) => a.id);
  const wanted: string[] = [];
  for (let i = 0; args.positional(i) !== undefined; i += 1) wanted.push(args.positional(i) as string);
  const targets = selectConformanceTargets(wanted, ids);
  if (targets.length === 0) console.log('no adapters loaded — pass --adapter <module>');

  for (const id of targets) {
    console.log(`\n=== ${id} ===`);
    const results = await runConformance(dirijen, id);
    for (const result of results) {
      if (conformanceFailed(result)) process.exitCode = 1;
      console.log(`${conformanceMark(result)} ${result.id.padEnd(10)} ${result.name}`);
      if (result.detail) console.log(`     ${result.detail}`);
    }
  }
} finally {
  await dirijen.close();
}
