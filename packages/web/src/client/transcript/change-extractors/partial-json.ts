export const PATH_KEYS = [
  'file_path',
  'filePath',
  'Path',
  'TargetFile',
  'targetFile',
  'target_file',
  'notebook_path',
  'path',
  'filepath',
  'AbsolutePath',
] as const;

export const OLD_TEXT_KEYS = [
  'old_string',
  'oldString',
  'oldText',
  'old_text',
  'old_str',
  'old_content',
  'oldContent',
  'Target',
  'target',
  'TargetContent',
  'targetContent',
  'target_content',
  'original',
  'originalText',
  'search',
  'search_text',
  'find',
  'before',
] as const;

export const NEW_TEXT_KEYS = [
  'new_string',
  'newString',
  'newText',
  'new_text',
  'new_str',
  'new_content',
  'newContent',
  'Replacement',
  'replacement',
  'ReplacementContent',
  'replacementContent',
  'replacement_content',
  'modified',
  'updatedText',
  'replace',
  'replace_text',
  'after',
  'new_source',
] as const;

export const WRITE_CONTENT_KEYS = [
  'CodeContent',
  'code_content',
  'content',
  'Content',
  'file_content',
  'fileContent',
  'text',
  'newContent',
  'new_source',
  'source',
  'body',
] as const;

export const DIFF_TEXT_KEYS = ['diff', 'unified', 'patch', 'patchText'] as const;

function decodeJsonStringBody(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i] ?? '';
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = raw[i + 1];
    if (next === undefined) break;
    i += 1;
    switch (next) {
      case '"':
      case '\\':
      case '/':
        out += next;
        break;
      case 'n':
        out += '\n';
        break;
      case 'r':
        out += '\r';
        break;
      case 't':
        out += '\t';
        break;
      case 'b':
        out += '\b';
        break;
      case 'f':
        out += '\f';
        break;
      case 'u': {
        const hex = raw.slice(i + 1, i + 5);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) {
          out += String.fromCharCode(Number.parseInt(hex, 16));
          i += 4;
        } else {
          out += '\\u';
        }
        break;
      }
      default:
        out += next;
        break;
    }
  }
  return out;
}

/**
 * Recover `"Key": "..."` string fields when a harness sends a front- or tail-truncated
 * JSON payload string over ACP/RPC (e.g. clipped `rawInput` on huge edits).
 */
export function recoverPartialJsonRecord(rawText: string): Record<string, unknown> | undefined {
  const rec: Record<string, unknown> = {};
  const keyRe = /"([A-Za-z_][A-Za-z0-9_]*)"\s*:\s*/g;
  let firstKeyIndex = -1;

  for (;;) {
    const match = keyRe.exec(rawText);
    if (!match) break;
    if (firstKeyIndex < 0) firstKeyIndex = match.index;
    const key = match[1] ?? '';
    let idx = match.index + match[0].length;
    const ch = rawText[idx];
    if (ch === '"') {
      idx += 1;
      const start = idx;
      let closed = false;
      while (idx < rawText.length) {
        if (rawText[idx] === '\\') {
          idx += 2;
          continue;
        }
        if (rawText[idx] === '"') {
          closed = true;
          break;
        }
        idx += 1;
      }
      rec[key] = decodeJsonStringBody(rawText.slice(start, idx));
      keyRe.lastIndex = closed ? idx + 1 : rawText.length;
    } else if (rawText.startsWith('true', idx)) {
      rec[key] = true;
      keyRe.lastIndex = idx + 4;
    } else if (rawText.startsWith('false', idx)) {
      rec[key] = false;
      keyRe.lastIndex = idx + 5;
    } else {
      const numMatch = /^-?\d+(?:\.\d+)?/.exec(rawText.slice(idx));
      if (numMatch) {
        rec[key] = Number(numMatch[0]);
        keyRe.lastIndex = idx + numMatch[0].length;
      }
    }
  }

  if (Object.keys(rec).length === 0) return undefined;

  if (firstKeyIndex > 0) {
    const prefix = rawText.slice(0, firstKeyIndex);
    const commaMatch = /,\s*$/.exec(prefix);
    if (commaMatch) {
      const beforeComma = prefix.slice(0, commaMatch.index).trimEnd();
      if (beforeComma.endsWith('"') && !beforeComma.endsWith('\\"')) {
        const leadingFragment = decodeJsonStringBody(beforeComma.slice(0, -1));
        if (leadingFragment !== '' && (leadingFragment.includes('\n') || !leadingFragment.startsWith('/'))) {
          if (rec['Target'] !== undefined && rec['Replacement'] === undefined) {
            rec['Replacement'] = leadingFragment;
          } else if (rec['Replacement'] !== undefined && rec['Target'] === undefined) {
            rec['Target'] = leadingFragment;
          } else if (rec['old_string'] !== undefined && rec['new_string'] === undefined) {
            rec['new_string'] = leadingFragment;
          } else if (rec['new_string'] !== undefined && rec['old_string'] === undefined) {
            rec['old_string'] = leadingFragment;
          }
        }
      }
    }
  }

  return rec;
}

function tryParseJson(value: unknown, allowPartialRecovery = false): unknown {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      if (allowPartialRecovery) {
        const recovered = recoverPartialJsonRecord(value);
        if (recovered) return recovered;
      }
      return value;
    }
  }
  if (allowPartialRecovery) {
    const recovered = recoverPartialJsonRecord(value);
    if (recovered) return recovered;
  }
  return value;
}

export function asRecord(
  value: unknown,
  depth = 0,
  allowPartialRecovery = false,
): Record<string, unknown> | undefined {
  const parsed = tryParseJson(value, allowPartialRecovery);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const rec = parsed as Record<string, unknown>;
  if (depth >= 2) return rec;
  for (const wrapperKey of ['rawInput', 'raw_input', 'args', 'arguments', 'params', 'payload']) {
    const inner = rec[wrapperKey];
    if (inner === undefined) continue;
    const innerRec = asRecord(inner, depth + 1, allowPartialRecovery);
    if (innerRec) return { ...innerRec, ...rec };
  }
  return rec;
}

export function pickString(
  record: Record<string, unknown> | undefined,
  keys: readonly string[],
): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string' && value !== '') return value;
  }
  return undefined;
}

export function pickRawString(
  record: Record<string, unknown> | undefined,
  keys: readonly string[],
): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const value = record[key];
    if (typeof value === 'string') return value;
  }
  return undefined;
}
