/**
 * Syntax highlighting adapter backed by `@speed-highlight/core`.
 *
 * Provides synchronous, zero-DOM tokenization (`tokenizeWith`) across curated
 * languages so React components stay pure and fast, while letting callers swap
 * or mock the `HighlightEngine` port cleanly.
 */

import bash from '@speed-highlight/core/languages/bash.js';
import c from '@speed-highlight/core/languages/c.js';
import css from '@speed-highlight/core/languages/css.js';
import diffLang from '@speed-highlight/core/languages/diff.js';
import docker from '@speed-highlight/core/languages/docker.js';
import git from '@speed-highlight/core/languages/git.js';
import go from '@speed-highlight/core/languages/go.js';
import html from '@speed-highlight/core/languages/html.js';
import ini from '@speed-highlight/core/languages/ini.js';
import java from '@speed-highlight/core/languages/java.js';
import js from '@speed-highlight/core/languages/js.js';
import jsdoc from '@speed-highlight/core/languages/jsdoc.js';
import json from '@speed-highlight/core/languages/json.js';
import log from '@speed-highlight/core/languages/log.js';
import make from '@speed-highlight/core/languages/make.js';
import md from '@speed-highlight/core/languages/md.js';
import plain from '@speed-highlight/core/languages/plain.js';
import py from '@speed-highlight/core/languages/py.js';
import regex from '@speed-highlight/core/languages/regex.js';
import rs from '@speed-highlight/core/languages/rs.js';
import sql from '@speed-highlight/core/languages/sql.js';
import todo from '@speed-highlight/core/languages/todo.js';
import toml from '@speed-highlight/core/languages/toml.js';
import ts from '@speed-highlight/core/languages/ts.js';
import xml from '@speed-highlight/core/languages/xml.js';
import yaml from '@speed-highlight/core/languages/yaml.js';
import {
  type ShjGrammar,
  type ShjLanguageData,
  type ShjRule,
  type ShjToken,
  tokenizeWith,
} from '@speed-highlight/core/tokenize';

export type HighlightTokenKind = ShjToken;

export interface HighlightToken {
  readonly text: string;
  readonly kind?: HighlightTokenKind | undefined;
}

export interface HighlightEngine {
  resolveLanguage(language: string): string;
  tokenizeLine(line: string, language: string): readonly HighlightToken[];
  classNameFor(kind: HighlightTokenKind | undefined, language?: string): string;
}

/**
 * Boundary normalizer for `@speed-highlight/core` language modules.
 *
 * The library's declarations predate `exactOptionalPropertyTypes`: inferred
 * rule unions carry explicit `expand?: undefined` / `sub?: undefined`
 * members that are not assignable to `ShjRule` under exact-optional rules.
 * Rebuilding each rule without undefined-valued keys yields values that are
 * exactly `ShjLanguageData` — no assertions — and is behavior-identical for
 * the tokenizer, which reads those keys by value.
 */
type RawRule = {
  expand?: string | undefined;
  match?: { lastIndex: number; exec: (str: string) => { index: number; 0: string } | null } | undefined;
  type?: ShjToken | undefined;
  sub?: string | readonly RawRule[] | ((code: string) => unknown) | undefined;
};

function normalizeRule(rule: RawRule): ShjRule {
  if (rule.expand !== undefined) {
    switch (rule.expand) {
      case 'num':
      case 'str':
      case 'strDouble':
        return { expand: rule.expand };
      default:
        throw new Error(`unknown speed-highlight expand rule: ${rule.expand}`);
    }
  }
  const match = rule.match;
  if (match === undefined) {
    throw new Error('speed-highlight rule has neither expand nor match');
  }
  const sub = rule.sub;
  return {
    match,
    ...(rule.type !== undefined ? { type: rule.type } : {}),
    ...(sub === undefined
      ? {}
      : typeof sub === 'string'
        ? { sub }
        : typeof sub === 'function'
          ? {
              sub: (code: string): string | ShjLanguageData => {
                const produced: unknown = sub(code);
                return typeof produced === 'string' ? produced : normalizeLanguageData(produced);
              },
            }
          : { sub: normalizeGrammar(sub) }),
  };
}

function normalizeGrammar(rules: readonly RawRule[]): ShjGrammar {
  return rules.map(normalizeRule);
}

function normalizeLanguageData(data: unknown): ShjLanguageData {
  if (Array.isArray(data)) return normalizeGrammar(data as RawRule[]);
  const record = data as { type?: ShjToken | undefined; sub?: readonly RawRule[] | undefined };
  return {
    ...(record.type !== undefined ? { type: record.type } : {}),
    sub: normalizeGrammar(record.sub ?? []),
  };
}

const SHJ_LANGUAGES: Readonly<Record<string, ShjLanguageData>> = {
  bash: normalizeLanguageData(bash),
  c: normalizeLanguageData(c),
  css: normalizeLanguageData(css),
  diff: normalizeLanguageData(diffLang),
  docker: normalizeLanguageData(docker),
  git: normalizeLanguageData(git),
  go: normalizeLanguageData(go),
  html: normalizeLanguageData(html),
  ini: normalizeLanguageData(ini),
  java: normalizeLanguageData(java),
  js: normalizeLanguageData(js),
  jsdoc: normalizeLanguageData(jsdoc),
  json: normalizeLanguageData(json),
  log: normalizeLanguageData(log),
  make: normalizeLanguageData(make),
  md: normalizeLanguageData(md),
  plain: normalizeLanguageData(plain),
  py: normalizeLanguageData(py),
  regex: normalizeLanguageData(regex),
  rs: normalizeLanguageData(rs),
  sql: normalizeLanguageData(sql),
  todo: normalizeLanguageData(todo),
  toml: normalizeLanguageData(toml),
  ts: normalizeLanguageData(ts),
  xml: normalizeLanguageData(xml),
  yaml: normalizeLanguageData(yaml),
};

const LANGUAGE_ALIASES: Readonly<Record<string, string>> = {
  typescript: 'ts',
  tsx: 'ts',
  mts: 'ts',
  cts: 'ts',
  javascript: 'js',
  jsx: 'js',
  mjs: 'js',
  cjs: 'js',
  jsonc: 'json',
  python: 'py',
  rust: 'rs',
  golang: 'go',
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  fish: 'bash',
  dockerfile: 'docker',
  makefile: 'make',
  markdown: 'md',
  mdx: 'md',
  yml: 'yaml',
  scss: 'css',
  less: 'css',
  htm: 'html',
  svg: 'xml',
  cpp: 'c',
  h: 'c',
  hpp: 'c',
  conf: 'ini',
  properties: 'ini',
  env: 'ini',
  text: 'plain',
  txt: 'plain',
};

const TOKEN_CLASS_NAMES: Readonly<Record<ShjToken, string>> = {
  cmnt: 'text-code-comment italic',
  kwd: 'text-code-keyword font-medium',
  str: 'text-code-string',
  esc: 'text-code-string',
  num: 'text-code-number',
  bool: 'text-code-number',
  type: 'text-code-type',
  class: 'text-code-type',
  func: 'text-code-function',
  var: 'text-code-variable',
  section: 'text-code-attribute font-medium',
  oper: 'text-code-punctuation',
  insert: 'text-positive',
  deleted: 'text-destructive',
  err: 'text-destructive',
};

const HIGHLIGHT_LINE_CACHE_MAX = 8192;
const HIGHLIGHT_LINE_MAX_CHARS = 512;

/** Create a `HighlightEngine` backed by `@speed-highlight/core` with a bounded line LRU cache. */
export function createSpeedHighlightEngine(
  extraLanguages: Readonly<Record<string, ShjLanguageData>> = {},
): HighlightEngine {
  const languages: Record<string, ShjLanguageData> = { ...SHJ_LANGUAGES, ...extraLanguages };
  const tokenizeOpts = { languages };
  const langCache = new Map<string, string>();
  const lineCacheByLang = new Map<string, Map<string, readonly HighlightToken[]>>();
  let totalCachedLines = 0;

  const resolveLanguage = (language: string): string => {
    const cached = langCache.get(language);
    if (cached !== undefined) return cached;
    const normalized = language.trim().toLowerCase();
    let resolved = 'plain';
    if (normalized !== '') {
      const mapped = LANGUAGE_ALIASES[normalized] ?? normalized;
      if (mapped in languages) resolved = mapped;
    }
    if (langCache.size < 128) langCache.set(language, resolved);
    return resolved;
  };

  const evictOldest = (): void => {
    // Empty per-language maps are deleted eagerly, so the first map always has an entry.
    for (const [lang, perLang] of lineCacheByLang) {
      const oldestKey = perLang.keys().next().value as string;
      perLang.delete(oldestKey);
      totalCachedLines -= 1;
      if (perLang.size === 0) lineCacheByLang.delete(lang);
      return;
    }
  };

  return {
    resolveLanguage,

    tokenizeLine(line: string, language: string): readonly HighlightToken[] {
      if (line === '') return [];
      const langKey = resolveLanguage(language);
      const grammar = languages[langKey] ?? plain;
      if (grammar === plain) return [{ text: line }];

      const cacheable = line.length <= HIGHLIGHT_LINE_MAX_CHARS;
      let perLang: Map<string, readonly HighlightToken[]> | undefined;
      if (cacheable) {
        perLang = lineCacheByLang.get(langKey);
        if (perLang !== undefined) {
          const cached = perLang.get(line);
          if (cached !== undefined) {
            perLang.delete(line);
            perLang.set(line, cached);
            return cached;
          }
        }
      }

      const tokens: HighlightToken[] = [];
      tokenizeWith(
        line,
        grammar,
        (text, kind) => {
          if (text === '') return;
          tokens.push(kind !== undefined ? { text, kind } : { text });
        },
        tokenizeOpts,
      );

      if (cacheable) {
        if (!perLang) {
          perLang = new Map();
          lineCacheByLang.set(langKey, perLang);
        }
        if (totalCachedLines >= HIGHLIGHT_LINE_CACHE_MAX) {
          evictOldest();
        }
        perLang.set(line, tokens);
        totalCachedLines += 1;
      }
      return tokens;
    },

    classNameFor(kind: HighlightTokenKind | undefined, language = ''): string {
      if (kind === undefined) return '';
      if (kind === 'var' && resolveLanguage(language) === 'json') {
        return 'text-code-attribute';
      }
      if (kind === 'class' && resolveLanguage(language) === 'html') {
        return 'text-code-attribute';
      }
      if (kind === 'var' && (resolveLanguage(language) === 'html' || resolveLanguage(language) === 'xml')) {
        return 'text-code-tag';
      }
      return TOKEN_CLASS_NAMES[kind] ?? '';
    },
  };
}

export const highlightEngine: HighlightEngine = createSpeedHighlightEngine();

export function tokenizeHighlightLine(line: string, language: string): readonly HighlightToken[] {
  return highlightEngine.tokenizeLine(line, language);
}
