/**
 * Shared pure helpers for harness adapters: home-directory resolution, text block
 * extraction, session title truncation, failure classification, and question detail
 * formatting.
 */

import { homedir } from 'node:os';
import type { FailureClass, Question } from '@dirijen/core/adapter';
import { isRecord } from './get.ts';

/** Resolve a home directory from injected `env`, an explicit `homeDir` fallback, or `os.homedir()`. */
export function resolveHomeDir(env?: Record<string, string | undefined>, homeDir?: string): string {
  const fromEnv = env?.HOME?.trim() ? env.HOME : env?.USERPROFILE?.trim() ? env.USERPROFILE : undefined;
  if (fromEnv !== undefined) return fromEnv;
  if (homeDir !== undefined && homeDir.trim() !== '') return homeDir;
  return homedir();
}

/** Extract joined text from either a plain string or an array of `{ type: 'text', text }` blocks. */
export function extractTextBlocks(blocks: unknown, separator = '\n'): string | undefined {
  if (typeof blocks === 'string') return blocks.length > 0 ? blocks : undefined;
  if (!Array.isArray(blocks)) return undefined;
  const parts: string[] = [];
  for (const item of blocks) {
    if (!isRecord(item)) continue;
    if (item.type === 'text' && typeof item.text === 'string' && item.text !== '') {
      parts.push(item.text);
    }
  }
  return parts.length > 0 ? parts.join(separator) : undefined;
}

/** Collapse whitespace and cap a session title at `maxLen` characters (default 80) with `...`. */
export function truncateSessionTitle(text: string | undefined, maxLen = 80): string | undefined {
  const normalized = (text ?? '').trim().replace(/\s+/g, ' ');
  if (normalized === '') return undefined;
  if (normalized.length <= maxLen) return normalized;
  if (maxLen <= 3) return normalized.slice(0, Math.max(0, maxLen));
  return `${normalized.slice(0, maxLen - 3)}...`;
}

/** Classify a provider/CLI error message into a normalized `FailureClass`. */
export function classifyFailureMessage(message: string | undefined): FailureClass {
  if (!message) return 'provider_error';
  if (/rate[\s_-]*limit|429|too many requests/i.test(message)) return 'rate_limit';
  if (/usage|quota|credit|billing/i.test(message)) return 'usage_limit';
  if (/auth|unauthori|api[\s_-]*key|token|credential|login|401|403/i.test(message)) return 'auth';
  if (/network|econn|etimedout|socket|transport/i.test(message)) return 'transport_error';
  return 'provider_error';
}

/** Format a list of structured `Question` prompts and option labels into human-readable detail text. */
export function formatQuestionsDetail(questions: readonly Question[]): string {
  return questions
    .map((question) => {
      const opts = question.options?.map((option) => `  - ${option.label}`).join('\n');
      return opts ? `${question.prompt}\n${opts}` : question.prompt;
    })
    .join('\n');
}
