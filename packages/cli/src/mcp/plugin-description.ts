/**
 * Pure active-plugin description formatter for `plugin_guide` and `plugin_execute`.
 *
 * Keeps `tools/list` bounded, sanitized, and deterministic while surfacing
 * active plugins holding the `agent:tools` capability so agents know what
 * plugins exist without guessing.
 */
import { isPlainRecord } from './protocol.ts';

export const MAX_LISTED_PLUGINS = 12;
export const MAX_SUMMARY_CHARS = 100;
export const MAX_TOOLS_PER_PLUGIN = 8;
export const MAX_GUIDE_APPENDED_CHARS = 1600;
export const MAX_EXECUTE_APPENDED_CHARS = 320;

export interface ActivePluginGuideItem {
  readonly id: string;
  readonly displayName?: string;
  readonly summary?: string;
  readonly description?: string;
  readonly toolNames: readonly string[];
}

function sanitizeText(raw: string): string {
  let out = '';
  let previousSpace = true;
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      if (!previousSpace) {
        out += ' ';
        previousSpace = true;
      }
      continue;
    }
    const ch = raw[i] ?? '';
    if (ch === ' ') {
      if (!previousSpace) {
        out += ' ';
        previousSpace = true;
      }
    } else {
      out += ch;
      previousSpace = false;
    }
  }
  return out.trim();
}

function truncateText(raw: string, maxChars: number): string {
  const clean = sanitizeText(raw);
  if (clean.length <= maxChars) return clean;
  if (maxChars <= 1) return clean.slice(0, Math.max(0, maxChars));
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

function extractToolNames(record: Record<string, unknown>): readonly string[] {
  const names: string[] = [];
  const pushName = (value: unknown): void => {
    if (typeof value !== 'string') return;
    const clean = sanitizeText(value);
    if (clean !== '' && !names.includes(clean)) names.push(clean);
  };
  const rawToolNames = record['toolNames'];
  if (Array.isArray(rawToolNames)) {
    for (const item of rawToolNames) pushName(item);
  }
  if (names.length === 0) {
    const rawTools = record['tools'];
    if (Array.isArray(rawTools)) {
      for (const item of rawTools) {
        if (typeof item === 'string') {
          pushName(item);
        } else if (isPlainRecord(item)) {
          pushName(item['name']);
        }
      }
    }
  }
  return names;
}

function parsePluginItem(raw: unknown): ActivePluginGuideItem | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const rawId = raw['id'];
  if (typeof rawId !== 'string') return undefined;
  const id = sanitizeText(rawId);
  if (id === '') return undefined;
  const displayName = typeof raw['displayName'] === 'string' ? sanitizeText(raw['displayName']) : undefined;
  const summary = typeof raw['summary'] === 'string' ? sanitizeText(raw['summary']) : undefined;
  const description = typeof raw['description'] === 'string' ? sanitizeText(raw['description']) : undefined;
  const toolNames = extractToolNames(raw);
  return {
    id,
    ...(displayName !== undefined && displayName !== '' ? { displayName } : {}),
    ...(summary !== undefined && summary !== '' ? { summary } : {}),
    ...(description !== undefined && description !== '' ? { description } : {}),
    toolNames,
  };
}

/**
 * Extract active plugin summaries from either a direct `{ plugins }` payload
 * or the web dispatcher's `{ ok: true, plugins }` envelope.
 */
export function extractActivePluginsFromGuideResult(raw: unknown): readonly ActivePluginGuideItem[] {
  if (!isPlainRecord(raw)) return [];
  if (raw['ok'] === false) return [];
  const list = raw['plugins'];
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const items: ActivePluginGuideItem[] = [];
  for (const entry of list) {
    const parsed = parsePluginItem(entry);
    if (parsed === undefined || seen.has(parsed.id)) continue;
    seen.add(parsed.id);
    items.push(parsed);
  }
  return items;
}

function formatToolsClause(toolNames: readonly string[]): string | undefined {
  if (toolNames.length === 0) return undefined;
  const shown = toolNames.slice(0, MAX_TOOLS_PER_PLUGIN);
  const remaining = toolNames.length - shown.length;
  const list = shown.join(', ');
  return remaining > 0 ? `tools: ${list}, +${remaining} more` : `tools: ${list}`;
}

function formatGuidePluginEntry(plugin: ActivePluginGuideItem): string {
  const details: string[] = [];
  const titleParts: string[] = [];
  if (plugin.displayName !== undefined && plugin.displayName.toLowerCase() !== plugin.id.toLowerCase()) {
    titleParts.push(truncateText(plugin.displayName, 48));
  }
  const summarySource = plugin.summary ?? plugin.description;
  if (summarySource !== undefined && summarySource !== '') {
    titleParts.push(truncateText(summarySource, MAX_SUMMARY_CHARS));
  }
  if (titleParts.length > 0) details.push(titleParts.join(' — '));
  const toolsClause = formatToolsClause(plugin.toolNames);
  if (toolsClause !== undefined) details.push(toolsClause);
  return details.length > 0 ? `${plugin.id} (${details.join('; ')})` : plugin.id;
}

function joinBounded(
  prefix: string,
  entries: readonly string[],
  maxChars: number,
  overflowSuffix: (remaining: number) => string,
  totalCount: number,
): string {
  const selected: string[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry === undefined) continue;
    const candidate = [...selected, entry].join(', ');
    const remainingAfter = totalCount - (i + 1);
    const tail = remainingAfter > 0 ? overflowSuffix(remainingAfter) : '.';
    if (prefix.length + candidate.length + tail.length > maxChars) {
      if (selected.length === 0) {
        const budget = Math.max(16, maxChars - prefix.length - tail.length);
        selected.push(truncateText(entry, budget));
      }
      break;
    }
    selected.push(entry);
  }
  const remaining = totalCount - selected.length;
  const tail = remaining > 0 ? overflowSuffix(remaining) : '.';
  return `${prefix}${selected.join(', ')}${tail}`;
}

/** Enrich `plugin_guide`'s tool description with active plugins holding `agent:tools`. */
export function formatPluginGuideDescription(
  baseDescription: string,
  plugins: readonly ActivePluginGuideItem[],
): string {
  if (plugins.length === 0) return baseDescription;
  const capped = plugins.slice(0, MAX_LISTED_PLUGINS);
  const entries = capped.map(formatGuidePluginEntry);
  const suffix = joinBounded(
    ' Active plugins with agent:tools: ',
    entries,
    MAX_GUIDE_APPENDED_CHARS,
    (remaining) => ` (+${remaining} more; call plugin_guide({})).`,
    plugins.length,
  );
  return `${baseDescription}${suffix}`;
}

/** Enrich `plugin_execute`'s tool description with active plugin ids. */
export function formatPluginExecuteDescription(
  baseDescription: string,
  plugins: readonly ActivePluginGuideItem[],
): string {
  if (plugins.length === 0) return baseDescription;
  const capped = plugins.slice(0, MAX_LISTED_PLUGINS);
  const ids = capped.map((plugin) => truncateText(plugin.id, 64));
  const suffix = joinBounded(
    ' Active plugins: ',
    ids,
    MAX_EXECUTE_APPENDED_CHARS,
    (remaining) => ` (+${remaining} more).`,
    plugins.length,
  );
  return `${baseDescription}${suffix}`;
}
