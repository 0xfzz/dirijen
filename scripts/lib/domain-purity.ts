/**
 * Core analyzer for the domain-purity guard.
 *
 * Bans ambient time/randomness access in domain modules and new top-level
 * mutable `let` declarations in non-UI modules. UI/client paths, tests,
 * fixtures, docs, and formal models are out of scope.
 */

import { lineNumberAt, stripSourceComments } from './source.ts';
import { tokenize } from './tokenizer.ts';

export type DomainPurityRule = 'ambient-time' | 'top-level-let';

export interface DomainPurityFinding {
  readonly rule: DomainPurityRule;
  readonly file: string;
  readonly line: number;
  readonly detail: string;
}

const AMBIENT_TIME_PATTERN = /\bDate\.now\s*\(|\bMath\.random\s*\(|\bnew\s+Date\b/g;
const EXCLUDED_DIRECTORY_PATTERN =
  /(?:^|\/)(?:node_modules|dist|coverage|test|tests|bench|benches|docs|examples|formal|fixtures|__fixtures__|\.state|\.git)(?:\/|$)/;
const EXCLUDED_FILE_PATTERN = /\.(?:test|spec)\./;

const DOMAIN_AMBIENT_PREFIXES = [
  'packages/runtime/src/',
  'packages/coordination/src/',
  'packages/acp/src/',
  'packages/exec/src/',
  'packages/harness-kit/src/',
  'packages/protocol/src/',
  'packages/web-sdk/src/shared/',
  'packages/web-sdk/src/contracts/',
  'packages/web-sdk/src/plugins/',
  'packages/web-sdk/src/server/',
  'packages/web/src/server/state/',
  'packages/web/src/server/auth/',
] as const;

const DOMAIN_AMBIENT_FILES = new Set(['packages/web/src/server/auth.ts']);

export function isDomainPurityCandidateFile(rawFile: string): boolean {
  const file = rawFile.replace(/\\/g, '/');
  if (EXCLUDED_DIRECTORY_PATTERN.test(file)) return false;
  if (EXCLUDED_FILE_PATTERN.test(file)) return false;
  return true;
}

export function isDomainAmbientPath(rawFile: string): boolean {
  const file = rawFile.replace(/\\/g, '/');
  if (DOMAIN_AMBIENT_FILES.has(file)) return true;
  if (DOMAIN_AMBIENT_PREFIXES.some((prefix) => file.startsWith(prefix))) return true;
  return /^packages\/adapter-[^/]+\/src\//.test(file);
}

const UI_PATH_PREFIXES = [
  'packages/web/src/client/',
  'packages/web-sdk/src/client/',
  'packages/web-sdk/src/ui/',
  'packages/plugin-annotation/src/',
] as const;
const UI_PLUGIN_PATH = /^plugins\/[^/]+\/src\/(.+)$/;
const UI_PLUGIN_BASENAME =
  /(?:^use-|view|stage|canvas|renderer|backdrop|dialog|mirror|annotation|client|ui)/i;

export function isUiModulePath(rawFile: string): boolean {
  const file = rawFile.replace(/\\/g, '/');
  if (UI_PATH_PREFIXES.some((prefix) => file.startsWith(prefix))) return true;
  const match = UI_PLUGIN_PATH.exec(file);
  if (match === null) return false;
  const inner = match[1] ?? '';
  if (/\.(?:tsx|jsx)$/i.test(inner)) return true;
  if (!/\.(?:ts|[cm]?js)$/i.test(inner)) return false;
  const basename = inner.slice(inner.lastIndexOf('/') + 1);
  return UI_PLUGIN_BASENAME.test(basename);
}

function scanAmbientTime(file: string, source: string, findings: DomainPurityFinding[]): void {
  if (!isDomainAmbientPath(file)) return;
  const codeOnly = stripSourceComments(source, { maskStrings: true });
  for (const match of codeOnly.matchAll(AMBIENT_TIME_PATTERN)) {
    const raw = match[0];
    const detail = raw.startsWith('Date.now')
      ? 'Date.now'
      : raw.startsWith('Math.random')
        ? 'Math.random'
        : 'new Date';
    findings.push({
      rule: 'ambient-time',
      file,
      line: lineNumberAt(codeOnly, match.index ?? 0),
      detail,
    });
  }
}

function scanTopLevelLet(file: string, source: string, findings: DomainPurityFinding[]): void {
  if (isUiModulePath(file)) return;
  const tokens = tokenize(source);
  let braceDepth = 0;
  let parenDepth = 0;
  let bracketDepth = 0;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined) continue;
    if (token.kind === 'punct') {
      if (token.text === '{') braceDepth += 1;
      else if (token.text === '}') braceDepth = Math.max(0, braceDepth - 1);
      else if (token.text === '(') parenDepth += 1;
      else if (token.text === ')') parenDepth = Math.max(0, parenDepth - 1);
      else if (token.text === '[') bracketDepth += 1;
      else if (token.text === ']') bracketDepth = Math.max(0, bracketDepth - 1);
      continue;
    }
    if (token.kind !== 'identifier' || token.text !== 'let') continue;
    if (braceDepth !== 0 || parenDepth !== 0 || bracketDepth !== 0) continue;
    const previous = tokens[index - 1];
    if (previous?.text === '.' || previous?.text === '?.' || previous?.text === ':') continue;
    const next = tokens[index + 1];
    const name = next?.kind === 'identifier' ? next.text : '<pattern>';
    findings.push({
      rule: 'top-level-let',
      file,
      line: token.line,
      detail: `let:${name}`,
    });
  }
}

export function scanDomainPurityFiles(files: Readonly<Record<string, string>>): DomainPurityFinding[] {
  const findings: DomainPurityFinding[] = [];
  for (const [rawFile, source] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    const file = rawFile.replace(/\\/g, '/');
    if (!isDomainPurityCandidateFile(file)) continue;
    scanAmbientTime(file, source, findings);
    scanTopLevelLet(file, source, findings);
  }
  return findings.sort(
    (a, b) =>
      a.rule.localeCompare(b.rule) ||
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.detail.localeCompare(b.detail),
  );
}
