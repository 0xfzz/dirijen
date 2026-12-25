/**
 * Core analyzer for schema single-source / parity checks.
 *
 * Extracts Valibot object schemas and TypeScript interface field lists with the
 * shared tokenizer, compares known canonical domains across runtime persisted
 * validators, web-sdk wire decoders, and web server request/state schemas, and
 * ratchets duplicate schema names/field lists.
 */

import type { RatchetBaselineEntry, RatchetFinding } from './ratchet.ts';
import { DOMAIN_PARITY_RULES, type DomainParityRule, type SchemaRef } from './schema-domains.ts';
import { type SourceToken, tokenize } from './tokenizer.ts';

export type SchemaParityRule = 'domain-parity';

export interface SchemaParityFinding extends RatchetFinding {
  readonly rule: SchemaParityRule;
}

export interface SchemaDefinition {
  readonly file: string;
  readonly name: string;
  readonly kind: 'schema' | 'interface';
  readonly line: number;
  readonly fields: readonly string[];
}

export interface SchemaParityScanResult {
  readonly findings: readonly SchemaParityFinding[];
  readonly duplicateGroups: readonly DuplicateSchemaGroup[];
  readonly schemas: readonly SchemaDefinition[];
}

export interface DuplicateSchemaEntry {
  readonly file: string;
  readonly line: number;
  readonly fields: readonly string[];
}

export interface DuplicateSchemaGroup {
  readonly name: string;
  readonly entries: readonly DuplicateSchemaEntry[];
}

export interface DuplicateSchemaBaseline {
  readonly [name: string]: Readonly<Record<string, readonly string[]>>;
}

export type DuplicateSchemaFailureKind = 'new-duplicate-name' | 'new-copy' | 'new-field' | 'new-divergence';

export interface DuplicateSchemaFailure {
  readonly kind: DuplicateSchemaFailureKind;
  readonly name: string;
  readonly file: string;
  readonly detail: string;
}

export interface DuplicateSchemaComparison {
  readonly failures: readonly DuplicateSchemaFailure[];
  readonly groupCount: number;
  readonly baselineGroups: number;
  readonly reducedEntries: number;
}

interface ObjectEntries {
  readonly keys: string[];
  readonly spreads: string[];
}

interface RawSchema {
  readonly name: string;
  readonly line: number;
  readonly keys: string[];
  readonly spreads: string[];
}

const MODIFIER_TOKENS = new Set(['readonly', 'public', 'private', 'protected']);

function findMatchingToken(
  tokens: readonly SourceToken[],
  openIndex: number,
  open: string,
  close: string,
): number {
  let depth = 0;
  for (let index = openIndex; index < tokens.length; index += 1) {
    const text = tokens[index]?.text;
    if (text === open) depth += 1;
    else if (text === close) {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function isTopLevel(last: SourceToken | undefined, current: SourceToken): boolean {
  if (last === undefined) return true;
  if (last.text === '{' || last.text === ',' || last.text === ';') return true;
  if (MODIFIER_TOKENS.has(last.text)) return true;
  if (last.line >= current.line) return false;
  if (last.kind === 'identifier') return true;
  if (last.kind === 'string' || last.kind === 'number' || last.kind === 'template') return true;
  return last.text === ')' || last.text === ']' || last.text === '}';
}

function collectObjectEntries(tokens: readonly SourceToken[], openIndex: number): ObjectEntries {
  const keys: string[] = [];
  const spreads: string[] = [];
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  let lastTop: SourceToken | undefined;
  for (let index = openIndex + 1; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === undefined) break;
    if (token.kind === 'punct') {
      if (token.text === '}') {
        if (brace === 0 && paren === 0 && bracket === 0) break;
        brace = Math.max(0, brace - 1);
        continue;
      }
      if (token.text === '{') {
        if (brace === 0 && paren === 0 && bracket === 0) lastTop = token;
        brace += 1;
        continue;
      }
      if (token.text === '(') {
        paren += 1;
        continue;
      }
      if (token.text === ')') {
        paren = Math.max(0, paren - 1);
        if (brace === 0 && paren === 0 && bracket === 0) lastTop = token;
        continue;
      }
      if (token.text === '[') {
        bracket += 1;
        continue;
      }
      if (token.text === ']') {
        bracket = Math.max(0, bracket - 1);
        if (brace === 0 && paren === 0 && bracket === 0) lastTop = token;
        continue;
      }
      if (brace > 0 || paren > 0 || bracket > 0) continue;
      if (token.text === '...') {
        const spreadToken = tokens[index + 1];
        const afterSpread = tokens[index + 2];
        let spreadName = spreadToken?.kind === 'identifier' ? spreadToken.text : '';
        if (spreadName !== '' && afterSpread?.text === '.' && tokens[index + 3]?.text === 'entries') {
          spreadName = `${spreadName}.entries`;
        }
        if (spreadName !== '') spreads.push(spreadName);
        lastTop = token;
        continue;
      }
      lastTop = token;
      continue;
    }
    if (brace > 0 || paren > 0 || bracket > 0) continue;
    const keyToken = token;
    const next = tokens[index + 1];
    const nextNext = tokens[index + 2];
    const keyLike =
      (keyToken.kind === 'identifier' || keyToken.kind === 'string') &&
      (next?.text === ':' || (next?.text === '?' && nextNext?.text === ':'));
    if (keyLike && isTopLevel(lastTop, keyToken)) {
      const key = keyToken.kind === 'string' ? (keyToken.value ?? '') : keyToken.text;
      if (key !== '') keys.push(key);
    }
    lastTop = keyToken;
  }
  return { keys, spreads };
}

function resolveSpread(
  spread: string,
  tables: ReadonlyMap<string, ObjectEntries>,
  rawSchemas: ReadonlyMap<string, RawSchema>,
  seen: Set<string>,
): string[] {
  if (seen.has(spread)) return [];
  seen.add(spread);
  if (spread.endsWith('.entries')) {
    const base = spread.slice(0, -'.entries'.length);
    const schema = rawSchemas.get(base);
    if (schema === undefined) return [];
    return resolveFields(schema, tables, rawSchemas, seen);
  }
  const table = tables.get(spread);
  if (table !== undefined) {
    const fields = new Set(table.keys);
    for (const nested of table.spreads) {
      for (const field of resolveSpread(nested, tables, rawSchemas, seen)) fields.add(field);
    }
    return [...fields];
  }
  const schema = rawSchemas.get(spread);
  if (schema !== undefined) return resolveFields(schema, tables, rawSchemas, seen);
  return [];
}

function resolveFields(
  schema: RawSchema,
  tables: ReadonlyMap<string, ObjectEntries>,
  rawSchemas: ReadonlyMap<string, RawSchema>,
  seen: Set<string>,
): string[] {
  const fields = new Set(schema.keys);
  for (const spread of schema.spreads) {
    for (const field of resolveSpread(spread, tables, rawSchemas, seen)) fields.add(field);
  }
  return [...fields];
}

function parseFileSchemas(file: string, tokens: readonly SourceToken[]): SchemaDefinition[] {
  const defined: SchemaDefinition[] = [];
  const tables = new Map<string, ObjectEntries>();
  const rawSchemas = new Map<string, RawSchema>();
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token?.kind !== 'identifier' || token.text !== 'const') continue;
    const nameToken = tokens[index + 1];
    if (nameToken?.kind !== 'identifier') continue;
    let cursor = index + 2;
    while (cursor < tokens.length && tokens[cursor]?.text !== '=' && tokens[cursor]?.text !== ';') {
      cursor += 1;
    }
    if (tokens[cursor]?.text !== '=') continue;
    const initial = tokens[cursor + 1];
    const afterInitial = tokens[cursor + 2];
    if (initial?.text === '{') {
      tables.set(nameToken.text, collectObjectEntries(tokens, cursor + 1));
      continue;
    }
    if (
      initial?.kind === 'identifier' &&
      initial.text === 'v' &&
      afterInitial?.text === '.' &&
      tokens[cursor + 3]?.kind === 'identifier' &&
      ['object', 'looseObject', 'strictObject'].includes(tokens[cursor + 3]?.text ?? '') &&
      tokens[cursor + 4]?.text === '(' &&
      tokens[cursor + 5]?.text === '{'
    ) {
      const entries = collectObjectEntries(tokens, cursor + 5);
      rawSchemas.set(nameToken.text, {
        name: nameToken.text,
        line: nameToken.line,
        keys: entries.keys,
        spreads: entries.spreads,
      });
    }
  }
  for (const raw of rawSchemas.values()) {
    const fields = resolveFields(raw, tables, rawSchemas, new Set([raw.name]));
    defined.push({
      file,
      name: raw.name,
      kind: 'schema',
      line: raw.line,
      fields: fields.sort(),
    });
  }
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token?.kind !== 'identifier' || token.text !== 'interface') continue;
    const nameToken = tokens[index + 1];
    if (nameToken?.kind !== 'identifier') continue;
    let open = index + 2;
    while (open < tokens.length && tokens[open]?.text !== '{') open += 1;
    if (open >= tokens.length) continue;
    const close = findMatchingToken(tokens, open, '{', '}');
    if (close === -1) continue;
    const entries = collectObjectEntries(tokens, open);
    defined.push({
      file,
      name: nameToken.text,
      kind: 'interface',
      line: nameToken.line,
      fields: entries.keys.sort(),
    });
  }
  return defined;
}

function findSchema(definitions: readonly SchemaDefinition[], ref: SchemaRef): SchemaDefinition | undefined {
  return definitions.find(
    (schema) => schema.file === ref.file && schema.name === ref.name && schema.kind === ref.kind,
  );
}

function parityFindings(
  definitions: readonly SchemaDefinition[],
  rules: readonly DomainParityRule[],
): SchemaParityFinding[] {
  const findings: SchemaParityFinding[] = [];
  for (const rule of rules) {
    const left = findSchema(definitions, rule.left);
    const right = findSchema(definitions, rule.right);
    if (left === undefined || right === undefined) {
      const missing = left === undefined ? rule.left : rule.right;
      findings.push({
        rule: 'domain-parity',
        file: missing.file,
        line: 1,
        detail: `${rule.domain}:missing-schema:${missing.name}`,
      });
      continue;
    }
    const leftOnly = new Set(rule.leftOnly ?? []);
    const rightOnly = new Set(rule.rightOnly ?? []);
    const leftFields = new Set(left.fields);
    const rightFields = new Set(right.fields);
    for (const field of leftFields) {
      if (rightFields.has(field) || leftOnly.has(field)) continue;
      findings.push({
        rule: 'domain-parity',
        file: rule.right.file,
        line: right.line,
        detail: `${rule.domain}:missing:${field}`,
      });
    }
    for (const field of rightFields) {
      if (leftFields.has(field) || rightOnly.has(field)) continue;
      findings.push({
        rule: 'domain-parity',
        file: rule.left.file,
        line: left.line,
        detail: `${rule.domain}:missing:${field}`,
      });
    }
  }
  return findings;
}

function duplicateSchemaGroupsFromDefinitions(
  definitions: readonly SchemaDefinition[],
): DuplicateSchemaGroup[] {
  const byName = new Map<string, SchemaDefinition[]>();
  for (const definition of definitions) {
    if (definition.kind !== 'schema') continue;
    const group = byName.get(definition.name);
    if (group === undefined) byName.set(definition.name, [definition]);
    else group.push(definition);
  }
  const groups: DuplicateSchemaGroup[] = [];
  for (const [name, group] of [...byName.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (group.length < 2) continue;
    const entries = [...group]
      .sort((a, b) => a.file.localeCompare(b.file))
      .map((schema) => ({ file: schema.file, line: schema.line, fields: [...schema.fields] }));
    groups.push({ name, entries });
  }
  return groups;
}

export function duplicateBaselineFromGroups(
  groups: readonly DuplicateSchemaGroup[],
): DuplicateSchemaBaseline {
  const baseline: Record<string, Record<string, string[]>> = {};
  for (const group of groups) {
    const files: Record<string, string[]> = {};
    for (const entry of [...group.entries].sort((a, b) => a.file.localeCompare(b.file))) {
      files[entry.file] = [...entry.fields].sort();
    }
    baseline[group.name] = files;
  }
  return baseline;
}

export function loadDuplicateSchemaBaselineData(raw: unknown): DuplicateSchemaBaseline {
  if (typeof raw !== 'object' || raw === null) return {};
  const rawDuplicate = (raw as { duplicateSchemas?: unknown }).duplicateSchemas;
  if (typeof rawDuplicate !== 'object' || rawDuplicate === null) return {};
  const baseline: Record<string, Record<string, string[]>> = {};
  for (const [name, filesRaw] of Object.entries(rawDuplicate as Record<string, unknown>)) {
    if (typeof filesRaw !== 'object' || filesRaw === null) continue;
    const files: Record<string, string[]> = {};
    for (const [file, fieldsRaw] of Object.entries(filesRaw as Record<string, unknown>)) {
      if (!Array.isArray(fieldsRaw)) continue;
      files[file] = fieldsRaw.filter((field): field is string => typeof field === 'string').sort();
    }
    baseline[name] = files;
  }
  return baseline;
}

function groupDivergence(entries: readonly DuplicateSchemaEntry[]): Map<string, string[]> {
  const counts = new Map<string, number>();
  for (const entry of entries) {
    for (const field of entry.fields) counts.set(field, (counts.get(field) ?? 0) + 1);
  }
  const divergent = new Map<string, string[]>();
  for (const entry of entries) {
    const missing = entry.fields.filter((field) => (counts.get(field) ?? 0) < entries.length);
    if (missing.length > 0) divergent.set(entry.file, missing);
  }
  return divergent;
}

export function compareDuplicateSchemas(
  groups: readonly DuplicateSchemaGroup[],
  baseline: DuplicateSchemaBaseline,
): DuplicateSchemaComparison {
  const failures: DuplicateSchemaFailure[] = [];
  const names = new Set([...Object.keys(baseline), ...groups.map((group) => group.name)]);
  const groupByName = new Map(groups.map((group) => [group.name, group]));
  let reducedEntries = 0;
  for (const name of [...names].sort()) {
    const group = groupByName.get(name);
    const allowed = baseline[name] ?? {};
    if (group === undefined) {
      if (Object.keys(allowed).length > 0) reducedEntries += 1;
      continue;
    }
    const allowedFiles = Object.keys(allowed);
    if (allowedFiles.length === 0) {
      for (const entry of group.entries) {
        failures.push({
          kind: 'new-duplicate-name',
          name,
          file: entry.file,
          detail: `new duplicate schema '${name}'`,
        });
      }
      continue;
    }
    for (const entry of group.entries) {
      const allowedFields = allowed[entry.file];
      if (allowedFields === undefined) {
        failures.push({
          kind: 'new-copy',
          name,
          file: entry.file,
          detail: `new duplicate copy of '${name}'`,
        });
        continue;
      }
      const allowedSet = new Set(allowedFields);
      for (const field of entry.fields) {
        if (!allowedSet.has(field)) {
          failures.push({
            kind: 'new-field',
            name,
            file: entry.file,
            detail: `new duplicate field '${name}.${field}'`,
          });
        }
      }
      const currentSet = new Set(entry.fields);
      for (const field of allowedFields) {
        if (!currentSet.has(field)) reducedEntries += 1;
      }
    }
    for (const file of allowedFiles) {
      if (!group.entries.some((entry) => entry.file === file)) reducedEntries += 1;
    }
    const baselineEntries = Object.entries(allowed).map(([file, fields]) => ({
      file,
      fields,
    }));
    const baselineDivergence = groupDivergence(baselineEntries);
    const currentDivergence = groupDivergence(group.entries);
    const baselineFields = new Set<string>();
    for (const fields of baselineDivergence.values()) {
      for (const field of fields) baselineFields.add(field);
    }
    for (const [file, fields] of currentDivergence) {
      for (const field of fields) {
        if (baselineFields.has(field)) continue;
        failures.push({
          kind: 'new-divergence',
          name,
          file,
          detail: `field '${field}' diverges across '${name}' copies`,
        });
      }
    }
  }
  failures.sort(
    (a, b) =>
      a.name.localeCompare(b.name) ||
      a.file.localeCompare(b.file) ||
      a.kind.localeCompare(b.kind) ||
      a.detail.localeCompare(b.detail),
  );
  return {
    failures,
    groupCount: groups.length,
    baselineGroups: Object.keys(baseline).length,
    reducedEntries,
  };
}

export function scanSchemaParityFiles(
  files: Readonly<Record<string, string>>,
  rules: readonly DomainParityRule[] = DOMAIN_PARITY_RULES,
): SchemaParityScanResult {
  const definitions: SchemaDefinition[] = [];
  for (const [rawFile, source] of Object.entries(files).sort(([a], [b]) => a.localeCompare(b))) {
    const file = rawFile.replace(/\\/g, '/');
    if (!/\.(?:ts|tsx|mts|cts)$/.test(file)) continue;
    if (/(?:^|\/)(?:test|tests|fixtures|__fixtures__|formal|docs)\//.test(file)) continue;
    definitions.push(...parseFileSchemas(file, tokenize(source)));
  }
  const findings = parityFindings(definitions, rules).sort(
    (a, b) =>
      a.rule.localeCompare(b.rule) ||
      a.file.localeCompare(b.file) ||
      a.line - b.line ||
      a.detail.localeCompare(b.detail),
  );
  return {
    findings,
    duplicateGroups: duplicateSchemaGroupsFromDefinitions(definitions),
    schemas: definitions,
  };
}

export function serializeSchemaParityBaseline(
  parityEntries: readonly RatchetBaselineEntry[],
  groups: readonly DuplicateSchemaGroup[],
  note: string,
): string {
  const allowed = [...parityEntries].sort(
    (a, b) =>
      a.rule.localeCompare(b.rule) || a.file.localeCompare(b.file) || a.detail.localeCompare(b.detail),
  );
  const duplicateSchemas = duplicateBaselineFromGroups(groups);
  const sortedDuplicates: Record<string, Record<string, string[]>> = {};
  for (const name of Object.keys(duplicateSchemas).sort()) {
    const files = duplicateSchemas[name] ?? {};
    const fileOut: Record<string, string[]> = {};
    for (const file of Object.keys(files).sort()) {
      fileOut[file] = [...(files[file] ?? [])].sort();
    }
    sortedDuplicates[name] = fileOut;
  }
  return `${JSON.stringify(
    {
      version: 1,
      note,
      allowed,
      duplicateSchemas: sortedDuplicates,
    },
    null,
    2,
  )}\n`;
}
