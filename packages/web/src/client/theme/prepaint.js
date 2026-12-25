// Generated from src/client/theme/theme-contract.ts — do not edit by hand.
(() => {
  const prefersLight = window.matchMedia('(prefers-color-scheme: light)').matches;
  let stored = null;
  let animations = null;
  try {
    stored = localStorage.getItem('dirijen-web:theme');
    animations = localStorage.getItem('dirijen-web:animations');
  } catch {
    // Private-mode storage failures keep the system/default choices.
  }
  const dark = stored === 'dark' || (stored !== 'light' && !prefersLight);
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.setAttribute('data-animations', animations === 'off' ? 'off' : 'on');
})();
