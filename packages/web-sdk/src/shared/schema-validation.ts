/**
 * JSON-schema field constraints and their validators.
 *
 * Shared by both browser forms (`@dirijen/web-sdk/ui`) and server/lifecycle
 * settings validation (`shared/plugin-settings.ts`) so a field never validates
 * differently between client and server.
 */

export interface SchemaFieldConstraints {
  kind: 'string' | 'number' | 'integer' | 'boolean' | 'enum' | 'multi-enum' | 'array';
  required?: boolean | undefined;
  requireTrueBoolean?: boolean | undefined;
  itemType?: string | undefined;
  minLength?: number | undefined;
  maxLength?: number | undefined;
  minimum?: number | undefined;
  maximum?: number | undefined;
  pattern?: string | undefined;
  format?: string | undefined;
}

/**
 * Whether a field's error should be visible yet.
 * Touched-or-attempted prevents noisy errors before user interaction.
 */
export function shouldShowFieldError(
  touched: boolean,
  attempted: boolean,
  error: string | null,
): string | null {
  return touched || attempted ? error : null;
}

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function matchesItemType(item: unknown, itemType: string): boolean {
  switch (itemType) {
    case 'string':
      return typeof item === 'string';
    case 'number':
      return typeof item === 'number' && Number.isFinite(item);
    case 'integer':
      return typeof item === 'number' && Number.isInteger(item);
    case 'boolean':
      return typeof item === 'boolean';
    default:
      return true;
  }
}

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

  if (constraints.kind === 'array') {
    if (value === undefined) {
      return required ? 'This field is required.' : null;
    }
    if (!Array.isArray(value)) {
      return 'Enter a list of items (one per line).';
    }
    if (required && value.length === 0) {
      return 'Add at least one item.';
    }
    if (
      constraints.itemType !== undefined &&
      value.some((item) => !matchesItemType(item, constraints.itemType as string))
    ) {
      return `Every item must be of type ${constraints.itemType}.`;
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
