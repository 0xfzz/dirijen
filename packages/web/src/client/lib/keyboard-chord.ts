/**
 * Pure keybinding chord rendering shared by the Shortcuts settings pane.
 *
 * `mod`/`cmd` follow the platform modifier glyph; `meta`/`alt`/`shift` and
 * special keys use the platform's symbolic labels on Apple platforms and text
 * labels elsewhere.
 */
/** Render a registry chord (`mod+shift+p`) for an explicitly chosen platform. */
export function formatChordForPlatform(chord: string, isApple: boolean, modLabel: string): string {
  const modifierLabel: Readonly<Record<string, string>> = {
    mod: modLabel,
    cmd: modLabel,
    meta: isApple ? '⌘' : 'Meta',
    ctrl: 'Ctrl',
    alt: isApple ? '⌥' : 'Alt',
    shift: isApple ? '⇧' : 'Shift',
  };
  const keyLabel: Readonly<Record<string, string>> = {
    ',': ',',
    enter: isApple ? '⏎' : 'Enter',
    escape: 'Esc',
    tab: 'Tab',
    space: 'Space',
  };
  const parts = chord
    .split('+')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  const modifiers: string[] = [];
  let key = '';
  for (const part of parts) {
    const modifier = modifierLabel[part];
    if (modifier !== undefined) modifiers.push(modifier);
    else key = part;
  }
  const printable = keyLabel[key] ?? (key.length === 1 ? key.toUpperCase() : key);
  return isApple ? `${modifiers.join('')}${printable}` : [...modifiers, printable].join('+');
}
