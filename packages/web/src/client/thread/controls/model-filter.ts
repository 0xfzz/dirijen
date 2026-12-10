import type { Model } from '@dirijen/web-sdk';

/**
 * Model search is token based, not a single substring probe: model ids carry
 * provider, family, version, and variant in separate segments, so "deep open"
 * must find `opencode-go/deepseek-v4.1-flash`.
 */

interface SearchField {
  readonly text: string;
  readonly compact: string;
  readonly tokens: readonly string[];
}

const EXACT_TOKEN = 12;
const PREFIX_TOKEN = 8;
const PARTIAL_TOKEN = 4;
const JOINED_TOKEN = 3;
const CONTIGUOUS_TEXT = 24;
const CONTIGUOUS_COMPACT = 12;

function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase();
}

function tokenize(value: string): string[] {
  const spaced = value.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
  return normalize(spaced).match(/[\p{L}\p{N}]+/gu) ?? [];
}

function indexField(value: string | undefined): SearchField {
  const source = value ?? '';
  const text = normalize(source);
  return {
    text,
    compact: text.replace(/[^\p{L}\p{N}]+/gu, ''),
    tokens: tokenize(source),
  };
}

function scoreTerm(term: string, field: SearchField): number {
  let best = 0;
  for (const token of field.tokens) {
    if (token === term) best = Math.max(best, EXACT_TOKEN);
    else if (token.startsWith(term)) best = Math.max(best, PREFIX_TOKEN);
    else if (token.includes(term)) best = Math.max(best, PARTIAL_TOKEN);
  }
  if (best === 0 && field.compact.includes(term)) best = JOINED_TOKEN;
  return best;
}

function contiguousBonus(field: SearchField, needle: string, compactNeedle: string): number {
  if (needle !== '' && field.text.includes(needle)) return CONTIGUOUS_TEXT;
  if (compactNeedle !== '' && field.compact.includes(compactNeedle)) return CONTIGUOUS_COMPACT;
  return 0;
}

function scoreFields(fields: readonly SearchField[], query: string): number {
  const trimmed = query.trim();
  const terms = tokenize(trimmed);
  if (terms.length === 0) return trimmed === '' ? 1 : 0;

  const needle = normalize(trimmed);
  const compactNeedle = needle.replace(/[^\p{L}\p{N}]+/gu, '');
  let score = 0;

  for (const term of terms) {
    const best = Math.max(...fields.map((field) => scoreTerm(term, field)));
    if (best === 0) return 0;
    score += best;
  }

  const bonus = Math.max(0, ...fields.map((field) => contiguousBonus(field, needle, compactNeedle)));
  return score + bonus;
}

/** Case-insensitive token match across a model's id and display name. */
export function matchesModelQuery(text: string, query: string): boolean {
  return scoreFields([indexField(text)], query) > 0;
}

/** Ranks models whose indexed id/name tokens cover every search term. */
export function filterModels(models: readonly Model[], query: string): Model[] {
  const trimmed = query.trim();
  if (trimmed === '' || tokenize(trimmed).length === 0) return [...models];

  const scored: Array<{ readonly index: number; readonly model: Model; readonly score: number }> = [];
  models.forEach((model, index) => {
    const score = scoreFields([indexField(model.id), indexField(model.name)], trimmed);
    if (score > 0) scored.push({ index, model, score });
  });

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.map((entry) => entry.model);
}

/** Display label for a model id when the catalogue may supply a friendlier name. */
export function modelDisplayName(models: readonly Model[], id: string): string {
  const match = models.find((model) => model.id === id);
  return match?.name ?? id;
}
