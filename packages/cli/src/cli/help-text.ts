/** Descriptor-generated CLI help. */
import { renderCommandLines } from './help-format.ts';
import { CLI_COMMAND_SPECS, type CommandSpec } from './registry.ts';

export function renderCliHelp(specs: readonly CommandSpec[] = CLI_COMMAND_SPECS): string {
  const lines = [
    'dirijen — the Dirijen Protocol, from a terminal',
    '',
    '  Core ships no harness. Load wrappers with --adapter <module> (repeatable) or',
    '  DIRIJEN_ADAPTERS=<module>,<module>; each module default-exports an adapter, an',
    '  exec spec, or an array of them.',
    '',
  ];
  for (const spec of specs) lines.push(...renderCommandLines(spec));
  lines.push('', 'Core opens no listeners. A UI is a client built on @dirijen/protocol.');
  return `${lines.join('\n')}\n`;
}

export const HELP_TEXT = renderCliHelp(CLI_COMMAND_SPECS);
