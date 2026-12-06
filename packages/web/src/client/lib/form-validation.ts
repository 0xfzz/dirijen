/**
 * Shared client-side form validation helpers so dialogs, settings panels, and
 * dynamic schema forms apply consistent, specific real-time rules.
 */

export function shouldShowFieldError(
  touched: boolean,
  attempted: boolean,
  error: string | null,
): string | null {
  return touched || attempted ? error : null;
}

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
    const detail = error instanceof Error ? error.message : String(error);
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

export interface SchemaFieldConstraints {
  kind: 'string' | 'number' | 'integer' | 'boolean' | 'enum' | 'multi-enum' | 'array';
  required?: boolean | undefined;
  requireTrueBoolean?: boolean | undefined;
  minLength?: number | undefined;
  maxLength?: number | undefined;
  minimum?: number | undefined;
  maximum?: number | undefined;
  pattern?: string | undefined;
  format?: string | undefined;
}

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateSchemaValue(constraints: SchemaFieldConstraints, value: unknown): string | null {
  const required = constraints.required === true;

  if (constraints.kind === 'boolean') {
    if (required && constraints.requireTrueBoolean === true && value !== true) {
      return 'This field is required.';
    }
    return null;
  }

  if (constraints.kind === 'multi-enum') {
    const selected = Array.isArray(value) ? value : [];
    if (required && selected.length === 0) {
      return 'Select at least one option.';
    }
    return null;
  }

  const text =
    typeof value === 'string'
      ? value
      : typeof value === 'number' && Number.isFinite(value)
        ? String(value)
        : '';

  if (text.trim() === '') {
    return required ? 'This field is required.' : null;
  }

  if (constraints.kind === 'number' || constraints.kind === 'integer') {
    const num = typeof value === 'number' ? value : Number(text);
    if (!Number.isFinite(num)) {
      return 'Enter a valid number.';
    }
    if (constraints.kind === 'integer' && !Number.isInteger(num)) {
      return 'Enter a whole number.';
    }
    if (constraints.minimum !== undefined && num < constraints.minimum) {
      return `Must be at least ${constraints.minimum}.`;
    }
    if (constraints.maximum !== undefined && num > constraints.maximum) {
      return `Must be at most ${constraints.maximum}.`;
    }
    return null;
  }

  if (constraints.kind === 'string') {
    if (constraints.minLength !== undefined && text.length < constraints.minLength) {
      return `Must be at least ${constraints.minLength} character${constraints.minLength === 1 ? '' : 's'}.`;
    }
    if (constraints.maxLength !== undefined && text.length > constraints.maxLength) {
      return `Must be at most ${constraints.maxLength} character${constraints.maxLength === 1 ? '' : 's'}.`;
    }
    if (constraints.format === 'email' && !SIMPLE_EMAIL_RE.test(text.trim())) {
      return 'Enter a valid email address (e.g. user@example.com).';
    }
    if (constraints.format === 'uri' || constraints.format === 'url') {
      try {
        new URL(text.trim());
      } catch {
        return 'Enter a valid URL (e.g. https://example.com).';
      }
    }
    if (constraints.pattern !== undefined) {
      try {
        if (!new RegExp(constraints.pattern).test(text)) {
          return 'Value does not match the expected format.';
        }
      } catch {
        // Ignore invalid untrusted schema regexes safely.
      }
    }
  }

  return null;
}
