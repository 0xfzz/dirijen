/**
 * Which fenced code languages OpenUI claims. Imported by code that loads at startup, so it
 * must stay free of zod and the OpenUI engine: those load only when a block renders.
 */

export function isOpenUiFenceLanguage(language: string): boolean {
  const norm = language.trim().toLowerCase();
  return norm === 'openui' || norm === 'openui-lang';
}
