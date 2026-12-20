import { errorMessage } from '@dirijen/protocol';

/**
 * Shared client-side form validation helpers so dialogs, settings panels, and
 * dynamic schema forms apply consistent, specific real-time rules.
 *
 * The schema-driven validators (and the "show the error yet?" rule) are NOT
 * duplicated here: they live in `@dirijen/web-sdk/ui` alongside the form that
 * uses them, so a plugin rendering its own settings form validates exactly like
 * a host dialog.
 */
export {
  type SchemaFieldConstraints,
  shouldShowFieldError,
  validateSchemaValue,
} from '@dirijen/web-sdk/ui';

export function validateRequiredText(value: string, label: string): string | null {
  return value.trim() === '' ? `${label} is required.` : null;
}

const INVALID_GIT_REF_CHARS_RE = /[~^:?*[\]\\]|\.\.|@\{/;

export function validateGitBranchName(value: string, options: { required?: boolean } = {}): string | null {
  const trimmed = value.trim();
  if (trimmed === '') {
    return options.required === false ? null : 'Branch name is required.';
  }
  if (/\s/.test(trimmed)) {
    return 'Branch name cannot contain spaces.';
  }
  if (trimmed.startsWith('-') || trimmed.startsWith('/') || trimmed.endsWith('/')) {
    return 'Branch name cannot start with "-" or start or end with "/".';
  }
  if (INVALID_GIT_REF_CHARS_RE.test(trimmed)) {
    return 'Branch name contains unsupported git reference characters.';
  }
  if (trimmed.endsWith('.') || trimmed.endsWith('.lock') || trimmed.includes('//')) {
    return 'Branch name cannot contain "//" or end with "." or ".lock".';
  }
  return null;
}

export function validateJsonInput(
  raw: string,
  expected: 'array' | 'object',
  fieldLabel: string,
): string | null {
  if (raw.trim() === '') {
    return `${fieldLabel} is required.`;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    const detail = errorMessage(error);
    return `Not valid JSON — ${detail}`;
  }
  if (expected === 'array' && !Array.isArray(parsed)) {
    return `${fieldLabel} must be a JSON array.`;
  }
  if (expected === 'object' && (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))) {
    return `${fieldLabel} must be a JSON object.`;
  }
  return null;
}
