/**
 * Policy rule file loader (`POST /api/policy/load`).
 */

import { readFile } from 'node:fs/promises';
import { HttpError } from './http.ts';

/** Read a policy JSON file (`[...]`, `{ policy: [...] }`, or `{ rules: [...] }`). */
export async function readPolicyRulesFile(file: string): Promise<unknown[]> {
  let rawText: string;
  try {
    rawText = await readFile(file, 'utf8');
  } catch (error) {
    throw new HttpError(400, 'INVALID_BODY', `could not read policy file '${file}': ${String(error)}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch (error) {
    throw new HttpError(400, 'INVALID_BODY', `not valid JSON in '${file}': ${String(error)}`);
  }
  const obj = typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : null;
  const rules = Array.isArray(parsed)
    ? parsed
    : Array.isArray(obj?.['policy'])
      ? obj['policy']
      : Array.isArray(obj?.['rules'])
        ? obj['rules']
        : undefined;
  if (!rules || rules.length === 0) {
    throw new HttpError(400, 'INVALID_BODY', `${file}: expected a JSON array of rules`);
  }
  return rules;
}
