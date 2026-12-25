/**
 * Default theme/animation preference snapshot for the pre-paint script.
 * Kept DOM-free so tests can assert parity with the generated `prepaint.js`.
 */
import { PREPAINT_CONTRACT } from './theme-contract.ts';

const c = PREPAINT_CONTRACT;

/** Render the classic `/theme-init.js` script embedded before stylesheets load. */
export function renderPrepaintScript(): string {
  return `// Generated from src/client/theme/theme-contract.ts — do not edit by hand.
(() => {
  const prefersLight = window.matchMedia('${c.lightQuery}').matches;
  let stored = null;
  let animations = null;
  try {
    stored = localStorage.getItem('${c.themeStorageKey}');
    animations = localStorage.getItem('${c.animationsStorageKey}');
  } catch {
    // Private-mode storage failures keep the system/default choices.
  }
  const dark = stored === '${c.darkStoredValue}' || (stored !== '${c.lightStoredValue}' && !prefersLight);
  document.documentElement.classList.toggle('${c.darkClass}', dark);
  document.documentElement.setAttribute('${c.animationsAttribute}', animations === '${c.animationsOffValue}' ? '${c.animationsOffValue}' : '${c.animationsOnValue}');
})();
`;
}
