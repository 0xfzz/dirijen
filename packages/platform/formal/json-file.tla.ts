/**
 * MODELED — mirrors `packages/platform/src/json-file.ts` (`parseJsonText`).
 * `json-file.ts` imports the `nodeFileSystem` binding (which imports `node:fs`
 * host I/O) and `./atomic-write.ts`, whose `node:crypto` import TLA-ts rejects
 * at load, so `parseJsonText` cannot be reached directly; the single JSON
 * parse/decode rule is reproduced here. Filesystem reads/writes and
 * lock/atomicity rules are excluded.
 *
 * State: `textCase` selects representative JSON text.
 * Bounds: 4 text cases (object, array, malformed, decoder).
 * No constraints or symmetry reductions.
 * Exclusions: filesystem reads/writes, atomic rename, lock registry.
 */
type TextCase = 'object' | 'array' | 'malformed' | 'decoded';

let textCase: TextCase = 'object';

export const chooseText = (next: TextCase) => {
  textCase = next;
};

// json-file.ts parseJsonText: JSON.parse, then the decoder when one is supplied.
const parseJsonTextModeled = (text: string, decode?: (value: unknown) => unknown): unknown => {
  const parsed: unknown = JSON.parse(text);
  return decode === undefined ? parsed : decode(parsed);
};

export const parseJsonTextRules = () => {
  if (textCase === 'malformed') {
    try {
      parseJsonTextModeled('{"a":');
      return false;
    } catch {
      return true;
    }
  }
  if (textCase === 'object') {
    const parsed = parseJsonTextModeled('{"a":1}');
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed);
  }
  if (textCase === 'array') {
    const parsed = parseJsonTextModeled('[1,2]');
    return Array.isArray(parsed) && parsed.length === 2;
  }
  let decodeCalls = 0;
  const decoded = parseJsonTextModeled('{"a":1}', (value) => {
    decodeCalls += 1;
    return typeof value === 'object' && value !== null && 'a' in value ? Number(value.a) : -1;
  });
  return decoded === 1 && decodeCalls === 1;
};
