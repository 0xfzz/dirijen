/** Pure Agent Skills frontmatter parsing and file-path rules. */
import { SKILL_FILE_NAME } from './constants.ts';

export interface SkillFrontmatter {
  readonly name: string;
  readonly description: string;
  readonly triggers: readonly string[];
  readonly version?: string;
  readonly [key: string]: unknown;
}

function parseFrontmatterValue(raw: string): string {
  const trimmed = raw.trim();
  const quoted =
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'")))
      ? trimmed.slice(1, -1)
      : trimmed;
  return quoted;
}

function parseFrontmatterFields(body: string): Record<string, string> | null {
  const fields: Record<string, string> = {};
  for (const line of body.split('\n')) {
    if (line.trim() === '' || line.trimStart().startsWith('#')) continue;
    const colon = line.indexOf(':');
    if (colon <= 0) return null;
    const key = line.slice(0, colon).trim();
    const value = parseFrontmatterValue(line.slice(colon + 1));
    if (key === '' || value === '') return null;
    fields[key] = value;
  }
  return fields;
}

function parseTriggerList(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  return raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '');
}

/** Parse the flat `key: value` YAML frontmatter used by Agent Skills. */
export function parseSkillFrontmatter(content: string): SkillFrontmatter | null {
  const normalized = content.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return null;
  const end = normalized.indexOf('\n---\n', 4);
  if (end === -1) return null;
  const fields = parseFrontmatterFields(normalized.slice(4, end));
  if (fields === null) return null;
  const name = fields['name'];
  const description = fields['description'];
  if (name === undefined || description === undefined) return null;
  return {
    ...fields,
    name,
    description,
    triggers: parseTriggerList(fields['triggers']),
    ...(fields['version'] !== undefined ? { version: fields['version'] } : {}),
  };
}

/** True when a bundle-relative path is a permitted skill file path. */
export function isValidSkillFilePath(path: string): boolean {
  if (path === SKILL_FILE_NAME) return true;
  if (!path.startsWith('references/')) return false;
  if (path.includes('\\') || path.includes('\0')) return false;
  const segments = path.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return false;
  return path.endsWith('.md');
}

/** True when a recipe bundle-relative path is a permitted `references/<name>.md` file. */
export function isValidRecipeReferencePath(path: string): boolean {
  return path !== SKILL_FILE_NAME && isValidSkillFilePath(path);
}
