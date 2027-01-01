/**
 * Dresses OpenUI in Dirijen's design tokens: its stylesheet is added when the
 * engine first draws, and its theme points at the app's CSS variables.
 */

import styles from '@openuidev/react-ui/layered/styles/index.css' with { type: 'text' };
import { ThemeProvider } from '@openuidev/react-ui/ThemeProvider';
import { type ReactNode, useInsertionEffect, useSyncExternalStore } from 'react';

const STYLE_ID = 'openui-styles';

const OVERRIDES = {
  background: 'var(--background)',
  foreground: 'var(--card)',
  popoverBackground: 'var(--popover)',
  textNeutralPrimary: 'var(--foreground)',
  textNeutralSecondary: 'var(--muted-foreground)',
  textNeutralTertiary: 'var(--muted-foreground)',
  borderDefault: 'var(--border)',
  interactiveAccentDefault: 'var(--primary)',
  interactiveAccentHover: 'var(--primary)',
  textAccentPrimary: 'var(--primary-foreground)',
  defaultChartPalette: [
    'var(--chart-1)',
    'var(--chart-2)',
    'var(--chart-3)',
    'var(--chart-4)',
    'var(--chart-5)',
  ],
};

function subscribeDarkMode(onChange: () => void): () => void {
  const Observer = document.defaultView?.MutationObserver;
  const observer = Observer === undefined ? undefined : new Observer(onChange);
  observer?.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
  return () => observer?.disconnect();
}

const isDarkMode = (): boolean => document.documentElement.classList.contains('dark');

export function OpenUiTheme({ children }: { readonly children: ReactNode }) {
  const dark = useSyncExternalStore(subscribeDarkMode, isDarkMode, () => false);

  useInsertionEffect(() => {
    if (document.getElementById(STYLE_ID) !== null) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = styles;
    document.head.append(style);
  }, []);

  return (
    <ThemeProvider
      mode={dark ? 'dark' : 'light'}
      lightTheme={OVERRIDES}
      darkTheme={OVERRIDES}
      cssSelector="[data-slot='openui-fence']"
    >
      {children}
    </ThemeProvider>
  );
}
