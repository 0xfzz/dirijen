/**
 * What a click inside an OpenUI block may do: draft a message for the person to
 * review, or open a web link. Pure, so it is tested without the renderer.
 */

import { isRecord } from '@dirijen/web-sdk';

/** Maximum characters parsed in a single OpenUI fenced block to keep rendering bounded. */
export const OPENUI_MAX_SOURCE_CHARS = 64_000;

/** Allow only web URLs; block `javascript:`, `data:`, `file:` and friends. */
export function isSafeOpenUiUrl(url: string): boolean {
  try {
    const parsed = new URL(url.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export interface OpenUiEvent {
  readonly type: string;
  readonly params?: Readonly<Record<string, unknown>> | undefined;
  readonly humanFriendlyMessage?: string | undefined;
  readonly formState?: Readonly<Record<string, unknown>> | undefined;
  readonly formName?: string | undefined;
}

export type OpenUiIntent =
  | { readonly kind: 'draft'; readonly label: string; readonly prompt: string }
  | { readonly kind: 'open'; readonly url: string };

/** Form fields arrive as `{ value, componentType }`; unfilled ones are skipped. */
function formLines(event: OpenUiEvent): string[] {
  if (event.formName === undefined) return [];
  const form = event.formState?.[event.formName];
  if (!isRecord(form)) return [];
  return Object.entries(form).flatMap(([name, entry]) => {
    const value = isRecord(entry) && 'value' in entry ? entry['value'] : entry;
    if (value === undefined || value === null || value === '') return [];
    return [`- ${name}: ${typeof value === 'string' ? value : JSON.stringify(value)}`];
  });
}

export function openUiIntent(event: OpenUiEvent): OpenUiIntent | null {
  if (event.type === 'open_url') {
    const url = event.params?.['url'];
    return typeof url === 'string' && isSafeOpenUiUrl(url) ? { kind: 'open', url: url.trim() } : null;
  }
  if (event.type !== 'continue_conversation') return null;
  const label = event.humanFriendlyMessage?.trim() ?? '';
  if (label === '') return null;
  const context = event.params?.['context'];
  const prompt = [
    label,
    ...formLines(event),
    ...(context === undefined ? [] : [`Context: ${JSON.stringify(context)}`]),
  ].join('\n');
  return { kind: 'draft', label, prompt };
}
