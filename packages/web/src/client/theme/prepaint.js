// Apply the stored or system theme before stylesheets load, so the first
// painted frame already has the right tokens. This script and
// src/client/theme/index.ts share the storage key, media query and the
// `.dark` class on <html>; change one and you must change the other.
(() => {
  const prefersLight = window.matchMedia('(prefers-color-scheme: light)').matches;
  let stored = null;
  try {
    stored = localStorage.getItem('dirijen-web:theme');
  } catch {
    // Private-mode storage failures keep the system choice.
  }
  const dark = stored === 'dark' || (stored !== 'light' && !prefersLight);
  document.documentElement.classList.toggle('dark', dark);
})();
