/**
 * Which fenced code languages OpenUI claims. Imported by code that loads at startup, so it
 * must stay free of zod and the OpenUI engine: those load only when a block renders.
 */

/** Recognise fenced code block languages claimed by the built-in OpenUI renderer. */
export const OPENUI_FENCE_LANGUAGES = ['openui', 'openui-lang'] as const;

export function isOpenUiFenceLanguage(language: string): boolean {
  const norm = language.trim().toLowerCase();
  return norm === 'openui' || norm === 'openui-lang';
}
