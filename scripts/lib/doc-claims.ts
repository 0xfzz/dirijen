/**
 * Documented API export-claim extraction and verification.
 *
 * Extracts explicit claims from export tables (`Key exports`, package/subpath
 * tables, source-module tables) and prose (`exported by/from`, `re-exports ...
 * from`), then verifies them against resolved package/subpath/source exports.
 */

import { posix } from 'node:path';
import {
  claimMatchesExport,
  docPackageDir,
  type ExportScanContext,
  normalizeDocPath,
} from './doc-exports.ts';

export interface ExportFinding {
  readonly rule: 'api-export';
  readonly file: string;
  readonly line: number;
  readonly detail: string;
}

interface ExportClaim {
  readonly target:
    | 'doc-package'
    | { readonly kind: 'package'; readonly specifier: string }
    | { readonly kind: 'file'; readonly path: string };
  readonly symbol: string;
  readonly line: number;
}

interface MarkdownTable {
  readonly headers: string[];
  readonly rows: readonly { readonly line: number; readonly cells: readonly string[] }[];
}

function splitTableRow(line: string): string[] {
  let content = line.trim();
  if (content.startsWith('|')) content = content.slice(1);
  if (content.endsWith('|')) content = content.slice(0, -1);
  const cells: string[] = [];
  let current = '';
  let escaped = false;
  for (const ch of content) {
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === '|') {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  cells.push(current.trim());
  return cells;
}

function parseTables(markdown: string): MarkdownTable[] {
  const lines = markdown.split('\n');
  const tables: MarkdownTable[] = [];
  const isRow = (line: string): boolean => /^\s*\|/.test(line);
  const isSeparator = (line: string): boolean => {
    if (!isRow(line)) return false;
    const cells = splitTableRow(line);
    return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell.trim()));
  };
  for (let index = 0; index < lines.length - 1; index += 1) {
    const header = lines[index] ?? '';
    const separator = lines[index + 1] ?? '';
    if (!isRow(header) || !isSeparator(separator)) continue;
    const headers = splitTableRow(header);
    const rows: { line: number; cells: readonly string[] }[] = [];
    let cursor = index + 2;
    while (cursor < lines.length && isRow(lines[cursor] ?? '')) {
      rows.push({ line: cursor + 1, cells: splitTableRow(lines[cursor] ?? '') });
      cursor += 1;
    }
    tables.push({ headers, rows });
    index = cursor - 1;
  }
  return tables;
}

function cleanHeader(cell: string): string {
  return cell.replace(/`/g, '').trim().toLowerCase();
}

function maskNonExportParentheticals(text: string): string {
  return text.replace(/\(([^()]*)\)/g, (whole, inner: string) => {
    const spans = [...inner.matchAll(/`([^`]+)`/g)].map((match) => (match[1] ?? '').trim());
    if (spans.length === 0) return whole;
    const onlySpans = inner.replace(/`[^`]*`/g, '');
    // Explanatory prose such as "(delegates to platform `HOME` ...)" is not
    // an export list; parentheticals that start with a code span stay eligible.
    if (!/^\s*`/.test(inner) && /[A-Za-z]/.test(onlySpans)) return ' '.repeat(whole.length);
    const enumLike = spans.every((span) => /^[a-z][a-z0-9_-]*$/.test(span)) && /^[\s,/]*$/.test(onlySpans);
    return enumLike ? ' '.repeat(whole.length) : whole;
  });
}

function extractSymbolsFromText(text: string): string[] {
  const symbols: string[] = [];
  for (const match of maskNonExportParentheticals(text).matchAll(/`([^`]+)`/g)) {
    let value = (match[1] ?? '').trim();
    if (value === '' || /\s/.test(value)) continue;
    value = value.replace(/\(.*\)$/, '').replace(/<.*>$/, '');
    if (value.includes('/')) {
      const parts = value.split('/');
      if (parts.length > 0 && parts.every((part) => /^[A-Za-z_$][A-Za-z0-9_$*-]*$/.test(part))) {
        symbols.push(...parts);
      }
      continue;
    }
    if (/^[A-Za-z_$][A-Za-z0-9_$*-]*$/.test(value)) symbols.push(value);
  }
  return symbols;
}

function identifierFromSpan(span: string): string | undefined {
  const trimmed = span.trim().replace(/\(\)$/, '');
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(trimmed) ? trimmed : undefined;
}

function extractProseExportClaims(lineText: string, line: number): ExportClaim[] {
  const claims: ExportClaim[] = [];
  const add = (specifier: string, symbol: string): void => {
    claims.push({ target: { kind: 'package', specifier }, symbol, line });
  };

  for (const match of lineText.matchAll(
    /`(@[A-Za-z0-9._/-]+)`\s+(?:re-?exports?|exports?)\s+([^.\n]+?)\s+from\s+`(@[A-Za-z0-9._/-]+)`/g,
  )) {
    const source = match[1] ?? '';
    const target = match[3] ?? '';
    for (const matchSpan of (match[2] ?? '').matchAll(/`([^`]+)`/g)) {
      const symbol = identifierFromSpan(matchSpan[1] ?? '');
      if (symbol === undefined) continue;
      add(source, symbol);
      add(target, symbol);
    }
  }

  for (const match of lineText.matchAll(
    /((?:`[A-Za-z_$][\w$]*`(?:[\s,/]|\band\b)*)+?)\s*\(?\s*(?:is|are\s+)?(?:re-?exported|exported)\s+(?:directly\s+)?(?:from|by)\s+`(@[A-Za-z0-9._/-]+)`/g,
  )) {
    const specifier = match[2] ?? '';
    for (const matchSpan of (match[1] ?? '').matchAll(/`([^`]+)`/g)) {
      const symbol = identifierFromSpan(matchSpan[1] ?? '');
      if (symbol !== undefined) add(specifier, symbol);
    }
  }

  for (const match of lineText.matchAll(
    /(?:re-?exported|exported)\s+(?:directly\s+)?(?:from|by)\s+`(@[A-Za-z0-9._/-]+)`/g,
  )) {
    const specifier = match[1] ?? '';
    const before = lineText.slice(0, match.index ?? 0);
    const sentenceStart = Math.max(before.lastIndexOf('. '), before.lastIndexOf('; ')) + 1;
    const sentence = before.slice(sentenceStart);
    for (const paren of sentence.matchAll(/\(([^()]*)\)/g)) {
      const ids: string[] = [];
      for (const span of (paren[1] ?? '').matchAll(/`([^`]+)`/g)) {
        const symbol = identifierFromSpan(span[1] ?? '');
        if (symbol !== undefined) ids.push(symbol);
      }
      if (ids.length === 0) continue;
      if (ids.length === 1 && /^[a-z][a-z0-9-]*$/.test(ids[0] ?? '')) continue;
      for (const id of ids) add(specifier, id);
    }
  }

  return claims;
}

function packageSpecifierFromCell(cell: string): string | undefined {
  const trimmed = cell.trim().replace(/^`/, '').replace(/`$/, '');
  if (/\s/.test(trimmed)) return undefined;
  return /^@[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/.test(trimmed) ? trimmed : undefined;
}

function sourcePathFromCell(cell: string, docPath: string): string | undefined {
  let raw = cell.trim();
  const code = /^`([^`]+)`$/.exec(raw);
  if (code?.[1] !== undefined) raw = code[1].trim();
  if (!/\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(raw) && !raw.includes('*')) return undefined;
  if (raw.startsWith('packages/') || raw.startsWith('plugins/') || raw.startsWith('scripts/')) {
    return normalizeDocPath(raw);
  }
  const docDir = docPackageDir(docPath);
  return docDir === undefined ? undefined : normalizeDocPath(posix.join(docDir, raw));
}

function extractExportClaims(docPath: string, markdown: string): ExportClaim[] {
  const claims: ExportClaim[] = [];
  const seen = new Set<string>();
  const push = (claim: ExportClaim): void => {
    const targetKey =
      claim.target === 'doc-package'
        ? 'doc-package'
        : claim.target.kind === 'package'
          ? `pkg:${claim.target.specifier}`
          : `file:${claim.target.path}`;
    const key = `${claim.line}\u0000${targetKey}\u0000${claim.symbol}`;
    if (seen.has(key)) return;
    seen.add(key);
    claims.push(claim);
  };

  for (const table of parseTables(markdown)) {
    const headers = table.headers.map(cleanHeader);
    const exportColumn = headers.findIndex((header) =>
      /^(?:key\s+)?exports?(?:\s+at\s+a\s+glance)?$/.test(header),
    );
    const fileColumn = headers.findIndex((header) => /^(?:file|source)$/.test(header));
    const firstColumnSpecifier = /^(?:entrypoint|subpath|import)$/.test(headers[0] ?? '');
    const contentsColumn = headers.includes('contents');

    if (exportColumn !== -1) {
      for (const row of table.rows) {
        const exportCell = row.cells[exportColumn] ?? '';
        const symbols = extractSymbolsFromText(exportCell);
        if (symbols.length === 0) continue;
        let target: ExportClaim['target'] = 'doc-package';
        if (fileColumn !== -1) {
          const rawFileCell = row.cells[fileColumn] ?? '';
          const path = sourcePathFromCell(rawFileCell, docPath);
          if (path !== undefined) target = { kind: 'file', path };
        }
        for (const symbol of symbols) push({ target, symbol, line: row.line });
      }
      continue;
    }

    if (firstColumnSpecifier && !contentsColumn) {
      // Package export maps (Entrypoint | Target | Notes) without a contents column.
    } else if (!firstColumnSpecifier || !contentsColumn) {
      continue;
    }

    for (const row of table.rows) {
      const specifier = packageSpecifierFromCell(row.cells[0] ?? '');
      if (specifier === undefined) continue;
      for (let column = 1; column < row.cells.length; column += 1) {
        for (const symbol of extractSymbolsFromText(row.cells[column] ?? '')) {
          push({ target: { kind: 'package', specifier }, symbol, line: row.line });
        }
      }
    }
  }

  const lines = markdown.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    if (!/\b(?:exported|re-?exported|re-?exports?)\b/.test(line)) continue;
    for (const claim of extractProseExportClaims(line, index + 1)) push(claim);
  }
  return claims;
}

export function scanExportClaims(
  docPath: string,
  markdown: string,
  context: ExportScanContext,
): ExportFinding[] {
  const findings: ExportFinding[] = [];
  for (const claim of extractExportClaims(docPath, markdown)) {
    if (claim.target === 'doc-package') {
      const target = context.defaultPackageForDoc(docPath);
      if (target === undefined) {
        findings.push({
          rule: 'api-export',
          file: docPath,
          line: claim.line,
          detail: `cannot resolve package for export claim "${claim.symbol}"`,
        });
        continue;
      }
      if (!claimMatchesExport(claim.symbol, target.symbols)) {
        findings.push({
          rule: 'api-export',
          file: docPath,
          line: claim.line,
          detail: `export claim "${claim.symbol}" not found in ${target.label}`,
        });
      }
      continue;
    }
    if (claim.target.kind === 'package') {
      const target = context.resolvePackage(claim.target.specifier);
      if (target === undefined) {
        findings.push({
          rule: 'api-export',
          file: docPath,
          line: claim.line,
          detail: `cannot resolve package "${claim.target.specifier}" for export claim "${claim.symbol}"`,
        });
        continue;
      }
      if (!claimMatchesExport(claim.symbol, target.symbols)) {
        findings.push({
          rule: 'api-export',
          file: docPath,
          line: claim.line,
          detail: `export claim "${claim.symbol}" not found in ${claim.target.specifier}`,
        });
      }
      continue;
    }
    const targets = context.resolveSource(claim.target.path);
    if (targets === undefined || targets.length === 0) {
      findings.push({
        rule: 'api-export',
        file: docPath,
        line: claim.line,
        detail: `cannot resolve source "${claim.target.path}" for export claim "${claim.symbol}"`,
      });
      continue;
    }
    const symbols = new Set<string>();
    for (const target of targets) {
      for (const symbol of target.symbols) symbols.add(symbol);
    }
    if (!claimMatchesExport(claim.symbol, symbols)) {
      findings.push({
        rule: 'api-export',
        file: docPath,
        line: claim.line,
        detail: `export claim "${claim.symbol}" not found in ${claim.target.path}`,
      });
    }
  }
  return findings;
}
