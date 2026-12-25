/**
 * Descriptor-driven help formatting shared by top-level and `agent` help.
 */
import type { CommandSpec, OptionSpec } from './registry.ts';

export function formatOptionToken(option: OptionSpec): string {
  if (option.type === 'boolean') return `--${option.name}`;
  return `--${option.name} ${option.value ?? '<value>'}`;
}

function wrapTokens(tokens: readonly string[], width: number): string[] {
  const lines: string[] = [];
  let current = '';
  for (const token of tokens) {
    const next = current === '' ? token : `${current}  ${token}`;
    if (current !== '' && next.length > width) {
      lines.push(current);
      current = token;
    } else {
      current = next;
    }
  }
  if (current !== '') lines.push(current);
  return lines;
}

function usageLine(usage: string, summary: string | undefined, indent = '  '): string {
  const label = `${indent}dirijen ${usage}`;
  if (summary === undefined) return label;
  return label.length <= 38 ? `${label.padEnd(38)}${summary}` : `${label}  ${summary}`;
}

/** Render one descriptor's usage variants, summary, details, and option tokens. */
export function renderCommandLines(spec: CommandSpec): string[] {
  const lines: string[] = [usageLine(spec.help.usage, spec.help.summary)];
  for (const variant of spec.help.variants ?? []) {
    lines.push(usageLine(variant.usage, variant.summary));
  }
  for (const detail of spec.help.details ?? []) {
    lines.push(`       ${detail}`);
  }
  if (spec.help.showOptions !== false && spec.options.length > 0) {
    for (const line of wrapTokens(spec.options.map(formatOptionToken), 105)) {
      lines.push(`       ${line}`);
    }
  }
  return lines;
}
