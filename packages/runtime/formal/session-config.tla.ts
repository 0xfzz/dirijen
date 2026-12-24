/**
 * DIRECT — exercises pure session option helpers in
 * `packages/runtime/src/sessions/session/config.ts` (`normalise`, `byRecency`,
 * `assertConfigValue`).
 *
 * State: raw value preset (null/blank/spaced/plain), config option type, and
 * value preset.
 * Bounds: 4 raw values × 3 option types × 5 value shapes.
 * No constraints or symmetry reductions.
 * Properties: `normalise` trims and maps blank/null to null and is idempotent;
 * recency compares `updatedAt`; config validation accepts only values matching
 * the option type and rejects mismatches with `DirijenError INVALID_STATE`.
 * Exclusions: filter matching (`session-filter.tla.ts`), manager plumbing, error
 * message wording.
 * @covers packages/runtime/src/sessions/session/config.ts
 */
import type { ConfigOption, Session } from '@dirijen/protocol';
import { assertConfigValue, byRecency, normalise } from '../src/sessions/session/config.ts';

type RawKind = 'null' | 'blank' | 'spaced' | 'plain';
type OptionKind = 'boolean' | 'text' | 'select';
type ValueKind = 'bool_true' | 'bool_false' | 'text_a' | 'text_b' | 'text_x';

let rawKind: RawKind = 'plain';
let optionKind: OptionKind = 'boolean';
let valueKind: ValueKind = 'bool_true';

export const chooseRaw = (next: RawKind) => {
  rawKind = next;
};

export const chooseConfig = (option: OptionKind, value: ValueKind) => {
  optionKind = option;
  valueKind = value;
};

const rawValue = (): string | null => {
  if (rawKind === 'null') return null;
  if (rawKind === 'blank') return '   ';
  if (rawKind === 'spaced') return ' x ';
  return 'x';
};

const expectedNormalised = (): string | null => (rawKind === 'null' || rawKind === 'blank' ? null : 'x');

const optionOf = (): ConfigOption => {
  if (optionKind === 'boolean') return { id: 'flag', name: 'Flag', type: 'boolean', current: true };
  if (optionKind === 'text') return { id: 'text', name: 'Text', type: 'text', current: '' };
  return {
    id: 'mode',
    name: 'Mode',
    type: 'select',
    current: 'a',
    choices: [
      { value: 'a', name: 'A' },
      { value: 'b', name: 'B' },
    ],
  };
};

const configValue = (): string | boolean => {
  if (valueKind === 'bool_true') return true;
  if (valueKind === 'bool_false') return false;
  if (valueKind === 'text_a') return 'a';
  if (valueKind === 'text_b') return 'b';
  return 'x';
};

const expectedConfigAccept = (): boolean => {
  if (optionKind === 'boolean') return valueKind === 'bool_true' || valueKind === 'bool_false';
  if (optionKind === 'text')
    return valueKind === 'text_a' || valueKind === 'text_b' || valueKind === 'text_x';
  return valueKind === 'text_a' || valueKind === 'text_b';
};

export const normaliseTrimsAndClearsBlank = () => normalise(rawValue()) === expectedNormalised();

export const normaliseIsIdempotent = () => {
  const once = normalise(rawValue());
  return normalise(once) === once;
};

export const byRecencyOrdersByUpdatedAt = () => {
  const a = { updatedAt: 0 } as Session;
  const b = { updatedAt: 2 } as Session;
  const c = { updatedAt: 0 } as Session;
  return byRecency(a, b) === 2 && byRecency(b, a) === -2 && byRecency(a, c) === 0;
};

export const assertConfigValueAcceptsMatchingTypes = () => {
  const option = optionOf();
  const value = configValue();
  const expected = expectedConfigAccept();
  try {
    assertConfigValue(option, value);
    return expected;
  } catch (error) {
    return !expected && (error as { code?: string }).code === 'INVALID_STATE';
  }
};
