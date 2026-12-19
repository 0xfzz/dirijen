import {
  type CommandDefinition,
  commandExtensionPoint,
  getRegisteredThemes,
  getThemeRegistrySnapshot,
  type KeybindingRegistration,
  keybindingExtensionPoint,
  subscribeThemeRegistry,
} from '@dirijen/web-sdk/client';
import { useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import {
  Alert,
  AlertDescription,
  Button,
  Kbd,
  Overridable,
  SegmentedControl,
  Select,
  SelectItem,
  Slot,
} from '@dirijen/web-sdk/ui';
import { ArrowSquareOut, SignOut, UserCircle } from '@phosphor-icons/react';
import { type ReactNode, useEffect, useState, useSyncExternalStore } from 'react';
import {
  CrewMascotDialog,
  CrewPreferencesForm,
  CrewResetDefaultsButton,
  DEFAULT_ROLE_MASCOT_TARGETS,
} from '../coordination/lifecycle/crew-customizer.tsx';
import { useCrewPreferences } from '../coordination/lifecycle/preferences.ts';
import { useOptionalApp } from '../hooks/app-context.tsx';
import { IS_APPLE_PLATFORM, modKeyLabel } from '../lib/platform.ts';
import { PolicyPanel } from '../panels/policy-panel.tsx';
import {
  applyRegisteredThemeClasses,
  setRegisteredTheme,
  setThemePreference,
  storedRegisteredThemeId,
  storedThemePreference,
  type ThemePreference,
} from '../theme/index.ts';
import {
  loadPaneSwipeMode,
  PANE_SWIPE_MODE_OPTIONS,
  type PaneSwipeMode,
  savePaneSwipeMode,
} from '../thread/pane-swipe-intent.ts';
import { HarnessToolsPanel } from './harness-tools-panel.tsx';
import { useSettingsHost } from './settings-host.tsx';

export function SettingRow({
  title,
  description,
  control,
}: {
  readonly title: string;
  readonly description: string;
  readonly control: ReactNode;
}) {
  return (
    <div className="flex flex-col justify-between gap-3 py-3.5 first:pt-0 last:pb-0 compact:flex-row compact:items-center">
      <div className="min-w-0 flex-1">
        <div className="text-ui-sm font-medium text-foreground">{title}</div>
        <div className="mt-0.5 text-ui-xs text-muted-foreground">{description}</div>
      </div>
      <div className="w-full shrink-0 compact:w-auto">{control}</div>
    </div>
  );
}

function PaneHeading({
  title,
  description,
  action,
}: {
  readonly title: string;
  readonly description: string;
  readonly action?: ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-2">
      <div>
        <h3 className="text-ui-md font-semibold text-foreground">{title}</h3>
        <p className="text-ui-xs text-muted-foreground">{description}</p>
      </div>
      {action}
    </div>
  );
}

export function GeneralSettingsPane() {
  const { onLogout, onClose } = useSettingsHost();
  const [swipeMode, setSwipeMode] = useState<PaneSwipeMode>(() => loadPaneSwipeMode());

  const handleSwipeChange = (value: string): void => {
    if (value === 'off' || value === 'bar' || value === 'anywhere') {
      setSwipeMode(value);
      savePaneSwipeMode(value);
    }
  };

  return (
    <div className="space-y-4">
      <PaneHeading title="General" description="Workspace navigation, touch gestures, and session account." />
      <div className="divide-y divide-border/70">
        <SettingRow
          title="Touch page swipe"
          description="Control how horizontal swipes switch between open mobile panes."
          control={
            <Select
              aria-label="Touch page swipe"
              value={swipeMode}
              onValueChange={handleSwipeChange}
              align="end"
              className="w-full compact:w-48"
            >
              {PANE_SWIPE_MODE_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value} title={opt.description}>
                  {opt.label}
                </SelectItem>
              ))}
            </Select>
          }
        />
        <SettingRow
          title="Composer submit"
          description={`Desktop sends on Enter (Shift+Enter inserts a newline); touch keyboards send with ${modKeyLabel()}⏎.`}
          control={<span className="font-mono text-ui-xs text-muted-foreground">Automatic</span>}
        />
        {onLogout !== undefined ? (
          <SettingRow
            title="Session access"
            description="Sign out of the authenticated Dirijen workspace on this browser."
            control={
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-ui="settings-signout"
                onClick={() => {
                  onClose();
                  onLogout();
                }}
                className="gap-1.5 text-destructive hover:text-destructive"
              >
                <SignOut size={14} aria-hidden="true" />
                <span>Sign out</span>
              </Button>
            }
          />
        ) : null}
      </div>
    </div>
  );
}

export function RecallSettingsPane() {
  const app = useOptionalApp();
  const [maxTokens, setMaxTokens] = useState('1200');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (app === null) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    void app.client
      .recallConfig()
      .then((config) => {
        if (cancelled) return;
        setMaxTokens(String(config.maxTokens ?? 1200));
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setError(caught instanceof Error ? caught.message : 'Could not load recall settings.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [app]);

  const saveMaxTokens = (value: number): void => {
    if (app === null || saving) return;
    const previous = maxTokens;
    setMaxTokens(String(value));
    setSaving(true);
    setSaved(null);
    setError(null);
    void app.client
      .updateRecallConfig({ maxTokens: value })
      .then(() => setSaved('Saved'))
      .catch((caught: unknown) => {
        setMaxTokens(previous);
        setError(caught instanceof Error ? caught.message : 'Could not save recall settings.');
      })
      .finally(() => setSaving(false));
  };

  const budgetOptions = Array.from(new Set(['600', '1200', '2400', '4000', maxTokens])).sort(
    (a, b) => Number(a) - Number(b),
  );

  return (
    <div className="space-y-4">
      <PaneHeading
        title="Recall"
        description="Sessions are recalled only when you mention or drag them into the composer."
      />
      <div className="divide-y divide-border/70">
        <SettingRow
          title="Context token budget"
          description="Total token budget for context attached to a mentioned session."
          control={
            loading ? (
              <span role="status" className="text-ui-xs text-muted-foreground">
                Loading…
              </span>
            ) : (
              <Select
                aria-label="Recall token budget"
                value={maxTokens}
                onValueChange={(value) => saveMaxTokens(Math.max(120, Number(value)))}
                align="end"
                disabled={saving}
                className="w-full compact:w-32"
              >
                {budgetOptions.map((value) => (
                  <SelectItem key={value} value={value}>
                    {value}
                  </SelectItem>
                ))}
              </Select>
            )
          }
        />
      </div>
      {saving ? <div className="text-ui-xs text-muted-foreground">Saving…</div> : null}
      {saved !== null ? (
        <div role="status" className="text-ui-xs text-muted-foreground">
          {saved}
        </div>
      ) : null}
      {error !== null ? (
        <Alert variant="destructive" className="py-2">
          <AlertDescription className="text-ui-xs text-destructive">{error}</AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

export function ToolsSettingsPane() {
  return (
    <div className="space-y-4">
      <PaneHeading
        title="Tools"
        description="Install built-in Dirijen skills and MCP servers across every harness."
      />
      <HarnessToolsPanel />
    </div>
  );
}

export function AppearanceSettingsPane() {
  const { onOpenGallery, onClose } = useSettingsHost();
  const crewPrefs = useCrewPreferences();
  const crewVisible = crewPrefs.mode !== 'off';
  const [mascotsOpen, setMascotsOpen] = useState(false);
  const [preference, setPreference] = useState<ThemePreference>(() => storedThemePreference() ?? 'system');
  const [registeredThemeId, setRegisteredThemeId] = useState<string | null>(() => storedRegisteredThemeId());
  const themeVersion = useSyncExternalStore(
    subscribeThemeRegistry,
    getThemeRegistrySnapshot,
    getThemeRegistrySnapshot,
  );

  useEffect(() => {
    void themeVersion;
    applyRegisteredThemeClasses(registeredThemeId);
  }, [registeredThemeId, themeVersion]);

  const registeredThemes = getRegisteredThemes();

  const choosePreference = (next: ThemePreference): void => {
    setThemePreference(next);
    setPreference(next);
  };

  const choosePluginTheme = (value: string): void => {
    const nextId = value === '__default__' ? null : value;
    setRegisteredTheme(nextId);
    setRegisteredThemeId(nextId);
  };

  return (
    <div className="space-y-4">
      <PaneHeading
        title="Appearance"
        description="Adjust light/dark surfaces and installed extension themes."
      />
      <div className="divide-y divide-border/70">
        <SettingRow
          title="Color mode"
          description="Match your operating system or lock Dirijen to light or dark surfaces."
          control={
            <SegmentedControl
              aria-label="Color mode"
              value={preference}
              onValueChange={choosePreference}
              options={[
                { value: 'light', label: 'Light' },
                { value: 'dark', label: 'Dark' },
                { value: 'system', label: 'System' },
              ]}
            />
          }
        />
        {onOpenGallery === undefined ? null : (
          <SettingRow
            title="Design System & Component Gallery"
            description="Browse every live primitive, shared component, and workspace surface in one place."
            control={
              <Button
                type="button"
                variant="outline"
                size="sm"
                data-ui="settings-open-gallery"
                onClick={() => {
                  onClose();
                  onOpenGallery();
                }}
                className="gap-1.5"
              >
                <ArrowSquareOut size={14} aria-hidden="true" />
                <span>Open Gallery</span>
              </Button>
            }
          />
        )}
        {registeredThemes.length > 0 ? (
          <SettingRow
            title="Extension theme"
            description="Apply a theme palette registered by an active plugin."
            control={
              <Select
                aria-label="Extension theme"
                value={registeredThemeId ?? '__default__'}
                onValueChange={choosePluginTheme}
                align="end"
                className="w-full compact:w-48"
              >
                <SelectItem value="__default__">Dirijen Default</SelectItem>
                {registeredThemes.map((theme) => (
                  <SelectItem key={theme.id} value={theme.id}>
                    {theme.name}
                  </SelectItem>
                ))}
              </Select>
            }
          />
        ) : null}
      </div>
      <div className="space-y-3 border-t border-border/70 pt-4">
        <PaneHeading
          title="Agents"
          description="Control the agent strip, its scene and motion, and inline chat updates."
          action={<CrewResetDefaultsButton />}
        />
        <CrewPreferencesForm />
        {crewVisible ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            data-ui="settings-crew-mascots"
            onClick={() => setMascotsOpen(true)}
            className="h-8 gap-1.5"
          >
            <UserCircle size={13} aria-hidden="true" />
            <span>Customize agent avatars →</span>
          </Button>
        ) : null}
        <CrewMascotDialog
          open={mascotsOpen}
          onOpenChange={setMascotsOpen}
          targets={DEFAULT_ROLE_MASCOT_TARGETS}
        />
      </div>
    </div>
  );
}

export function PolicySettingsPane() {
  const { sessionId } = useSettingsHost();
  return (
    <div className="space-y-4">
      <PaneHeading
        title="Policy & Rules"
        description="Inspect approval decisions or add automated rules for AI assistants."
      />
      <PolicyPanel sessionId={sessionId} />
    </div>
  );
}

/** `mod` is ⌘ on Apple platforms and Ctrl everywhere else. */
const IS_APPLE = IS_APPLE_PLATFORM;

const MODIFIER_LABEL: Readonly<Record<string, string>> = {
  mod: modKeyLabel(),
  cmd: modKeyLabel(),
  meta: IS_APPLE ? '⌘' : 'Meta',
  ctrl: 'Ctrl',
  alt: IS_APPLE ? '⌥' : 'Alt',
  shift: IS_APPLE ? '⇧' : 'Shift',
};

const KEY_LABEL: Readonly<Record<string, string>> = {
  ',': ',',
  enter: IS_APPLE ? '⏎' : 'Enter',
  escape: 'Esc',
  tab: 'Tab',
  space: 'Space',
};

/** Render a registry chord (`mod+shift+p`) the way this platform prints it. */
export function formatChord(chord: string): string {
  const parts = chord
    .split('+')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  const modifiers: string[] = [];
  let key = '';
  for (const part of parts) {
    const modifier = MODIFIER_LABEL[part];
    if (modifier !== undefined) modifiers.push(modifier);
    else key = part;
  }
  const printable = KEY_LABEL[key] ?? (key.length === 1 ? key.toUpperCase() : key);
  return IS_APPLE ? `${modifiers.join('')}${printable}` : [...modifiers, printable].join('+');
}

interface ShortcutRow {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly shortcut: string;
}

/**
 * Live keybindings, not a hardcoded list: every built-in and plugin binding that
 * names a registered command shows up, including chords contributed at runtime.
 */
function useShortcutRows(): readonly ShortcutRow[] {
  const bindings = useExtensionContributions(keybindingExtensionPoint);
  const commands = useExtensionContributions<CommandDefinition>(commandExtensionPoint);

  return bindings.flatMap((entry) => {
    const spec = entry.spec as KeybindingRegistration;
    const command = commands.find((candidate) => candidate.spec.id === spec.commandId)?.spec;
    if (command === undefined) return [];
    // One row per chord; `pane.focusSlot` announces which slot via `args`.
    const suffix = typeof spec.args === 'number' ? ` ${spec.args + 1}` : '';
    return [
      {
        id: entry.id,
        title: `${command.title}${suffix}`,
        description: command.description ?? command.category ?? '',
        shortcut: formatChord(spec.key),
      },
    ];
  });
}

export function ShortcutsSettingsPane() {
  const rows = useShortcutRows();
  return (
    <div className="space-y-4">
      <PaneHeading
        title="Shortcuts"
        description="Global navigation and pane focus keyboard bindings, read live from the registries."
      />
      <div className="divide-y divide-border/70">
        {rows.map((item) => (
          <SettingRow
            key={item.id}
            title={item.title}
            description={item.description}
            control={
              <Kbd className="inline-flex min-w-12 items-center justify-center px-2 py-1 text-ui-xs text-foreground">
                {item.shortcut}
              </Kbd>
            }
          />
        ))}
      </div>
    </div>
  );
}

/** Wraps a built-in pane in the plugin override surface plus a slot below it. */
export function SettingsSectionFrame({
  id,
  children,
}: {
  readonly id: string;
  readonly children: ReactNode;
}) {
  if (id === 'harnesses' || id === 'plugins') {
    return (
      <div className="space-y-4">
        {children}
        <Slot id={`settings.${id}.below`} />
      </div>
    );
  }
  return (
    <Overridable
      id={`settings.${id}`}
      props={{ sectionId: id }}
      fallback={() => (
        <div className="space-y-4">
          {children}
          <Slot id={`settings.${id}.below`} />
        </div>
      )}
    />
  );
}
