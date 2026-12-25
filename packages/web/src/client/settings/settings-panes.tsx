import { APP_NAME } from '@dirijen/web-sdk';
import {
  type CommandDefinition,
  commandExtensionPoint,
  describeError,
  type KeybindingRegistration,
  keybindingExtensionPoint,
  RECALL_DEFAULT_MAX_TOKENS,
  RECALL_MIN_MAX_TOKENS,
  RECALL_TOKEN_BUDGETS,
} from '@dirijen/web-sdk/client';
import { useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Kbd,
  ListFrame,
  Overridable,
  PaneHeading,
  SegmentedControl,
  Select,
  SelectItem,
  Slot,
  Switch,
} from '@dirijen/web-sdk/ui';
import { ArrowSquareOut, SignOut, UserCircle } from '@phosphor-icons/react';
import { type ReactNode, useEffect, useId, useState } from 'react';
import {
  CrewMascotDialog,
  CrewPreferencesForm,
  CrewResetDefaultsButton,
  DEFAULT_ROLE_MASCOT_TARGETS,
} from '../coordination/lifecycle/crew-customizer.tsx';
import { useCrewPreferences } from '../coordination/lifecycle/preferences.ts';
import { useOptionalApp } from '../hooks/app-context.tsx';
import { formatChordForPlatform } from '../lib/keyboard-chord.ts';
import { IS_APPLE_PLATFORM, modKeyLabel } from '../lib/platform.ts';
import { settingsSectionFrameMode } from '../lib/settings-sections.ts';
import { PolicyPanel } from '../panels/policy-panel.tsx';
import { SettingsPaneTemplate } from '../templates/index.ts';
import { setAnimationsEnabled, useAnimationsEnabled } from '../theme/animations.ts';
import { useThemeController } from '../theme/theme-controller.ts';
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
  const id = useId();
  const labelId = `${id}-label`;
  const descId = `${id}-desc`;
  return (
    <fieldset
      aria-labelledby={labelId}
      aria-describedby={descId}
      className="m-0 flex flex-col justify-between gap-3 border-0 p-0 py-3.5 first:pt-0 last:pb-0 compact:flex-row compact:items-center"
    >
      <div className="min-w-0 flex-1">
        <div id={labelId} className="text-ui-sm font-medium text-foreground">
          {title}
        </div>
        <div id={descId} className="mt-0.5 text-ui-xs text-muted-foreground">
          {description}
        </div>
      </div>
      <div className="w-full shrink-0 compact:w-auto">{control}</div>
    </fieldset>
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
    <SettingsPaneTemplate
      title="General"
      description="Workspace navigation, touch gestures, and session account."
    >
      <ListFrame variant="bare">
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
          control={
            <Badge variant="secondary" size="xs" mono>
              Automatic
            </Badge>
          }
        />
        {onLogout !== undefined ? (
          <SettingRow
            title="Session access"
            description={`Sign out of the authenticated ${APP_NAME} workspace on this browser.`}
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
      </ListFrame>
    </SettingsPaneTemplate>
  );
}

export function RecallSettingsPane() {
  const app = useOptionalApp();
  const [maxTokens, setMaxTokens] = useState(String(RECALL_DEFAULT_MAX_TOKENS));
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
        setMaxTokens(String(config.maxTokens ?? RECALL_DEFAULT_MAX_TOKENS));
      })
      .catch((caught: unknown) => {
        if (!cancelled) {
          setError(describeError(caught, 'Could not load recall settings.'));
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
        setError(describeError(caught, 'Could not save recall settings.'));
      })
      .finally(() => setSaving(false));
  };

  const budgetOptions = Array.from(new Set([...RECALL_TOKEN_BUDGETS.map(String), maxTokens])).sort(
    (a, b) => Number(a) - Number(b),
  );

  return (
    <SettingsPaneTemplate
      title="Recall"
      description="Sessions are recalled only when you mention or drag them into the composer."
    >
      <ListFrame variant="bare">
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
                onValueChange={(value) => saveMaxTokens(Math.max(RECALL_MIN_MAX_TOKENS, Number(value)))}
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
      </ListFrame>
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
    </SettingsPaneTemplate>
  );
}

export function ToolsSettingsPane() {
  return (
    <SettingsPaneTemplate
      title="Tools"
      description={`Install built-in ${APP_NAME} skills and MCP servers across every harness.`}
    >
      <HarnessToolsPanel />
    </SettingsPaneTemplate>
  );
}

export function AppearanceSettingsPane() {
  const { onOpenGallery, onClose } = useSettingsHost();
  const crewPrefs = useCrewPreferences();
  const crewVisible = crewPrefs.mode !== 'off';
  const [mascotsOpen, setMascotsOpen] = useState(false);
  const animationsEnabled = useAnimationsEnabled();
  const theme = useThemeController();
  const { preference, registeredThemeId, registeredThemes, options: themeOptions } = theme;

  const choosePreference = (next: string): void => {
    if (next === 'light' || next === 'dark' || next === 'system') {
      theme.setPreference(next);
    }
  };

  const choosePluginTheme = (value: string): void => {
    theme.setRegisteredTheme(value === '__default__' ? null : value);
  };

  return (
    <SettingsPaneTemplate
      title="Appearance"
      description="Adjust light/dark surfaces, motion, and installed extension themes."
    >
      <ListFrame variant="bare">
        <SettingRow
          title="Color mode"
          description={`Match your operating system or lock ${APP_NAME} to light or dark surfaces.`}
          control={
            <SegmentedControl
              aria-label="Color mode"
              value={preference}
              onValueChange={choosePreference}
              options={themeOptions.map((option) => ({ value: option.value, label: option.label }))}
            />
          }
        />
        <SettingRow
          title="Animations"
          description="Animate transcript arrivals, disclosures, and interface motion. Your system's reduced-motion setting is always respected."
          control={
            <Switch
              aria-label="Animations"
              data-ui="settings-animations"
              checked={animationsEnabled}
              onCheckedChange={setAnimationsEnabled}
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
                searchable
                searchPlaceholder="Search themes…"
                value={registeredThemeId ?? '__default__'}
                onValueChange={choosePluginTheme}
                align="end"
                className="w-full compact:w-48"
              >
                <SelectItem value="__default__">{`${APP_NAME} Default`}</SelectItem>
                {registeredThemes.map((theme) => (
                  <SelectItem key={theme.id} value={theme.id}>
                    {theme.name}
                  </SelectItem>
                ))}
              </Select>
            }
          />
        ) : null}
      </ListFrame>
      <div className="space-y-3 border-t border-border pt-4">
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
    </SettingsPaneTemplate>
  );
}

export function PolicySettingsPane() {
  const { sessionId } = useSettingsHost();
  return (
    <SettingsPaneTemplate
      title="Policy & Rules"
      description="Inspect approval decisions or add automated rules for AI assistants."
    >
      <PolicyPanel sessionId={sessionId} />
    </SettingsPaneTemplate>
  );
}

/** Render a registry chord (`mod+shift+p`) the way this platform prints it. */
export function formatChord(chord: string): string {
  return formatChordForPlatform(chord, IS_APPLE_PLATFORM, modKeyLabel());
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
    <SettingsPaneTemplate
      title="Shortcuts"
      description="Global navigation and pane focus keyboard bindings, read live from the registries."
    >
      <ListFrame variant="bare">
        {rows.map((item) => (
          <SettingRow
            key={item.id}
            title={item.title}
            description={item.description}
            control={<Kbd size="md">{item.shortcut}</Kbd>}
          />
        ))}
      </ListFrame>
    </SettingsPaneTemplate>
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
  const content = (
    <div className="space-y-4">
      {children}
      <Slot id={`settings.${id}.below`} />
    </div>
  );
  if (settingsSectionFrameMode(id) === 'self') return content;
  return <Overridable id={`settings.${id}`} props={{ sectionId: id }} fallback={() => content} />;
}
