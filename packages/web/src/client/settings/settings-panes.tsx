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
  defineSurface,
  Kbd,
  ListFrame,
  Select,
  SelectItem,
  Skeleton,
  Slot,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@dirijen/web-sdk/ui';
import { ArrowSquareOut, ArrowsClockwise, SignOut } from '@phosphor-icons/react';
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import { useOptionalApp } from '../hooks/app-context.tsx';
import { formatChordForPlatform } from '../lib/keyboard-chord.ts';
import { setOpenUiConfigLocal, useOpenUiEnabled } from '../lib/openui-config.ts';
import { IS_APPLE_PLATFORM, modKeyLabel } from '../lib/platform.ts';
import { settingsSectionFrameMode } from '../lib/settings-sections.ts';
import { SettingsPaneTemplate } from '../templates/index.ts';
import { setAnimationsEnabled, useAnimationsEnabled } from '../theme/animations.ts';
import { useThemeController } from '../theme/theme-controller.ts';
import {
  loadPaneSwipeMode,
  PANE_SWIPE_MODE_OPTIONS,
  type PaneSwipeMode,
  savePaneSwipeMode,
} from '../thread/pane-swipe-intent.ts';
import { PolicyExplainCard } from './policy/policy-explain-card.tsx';
import { PolicyAddRulesForm, PolicyLoadFileForm } from './policy/policy-rule-forms.tsx';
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
      className="m-0 flex flex-col justify-between gap-3 p-0 py-3 compact:flex-row compact:items-center"
    >
      <div className="min-w-0 flex-1">
        <div id={labelId} className="text-ui-sm font-medium text-foreground">
          {title}
        </div>
        <div id={descId} className="mt-1 text-ui-xs text-muted-foreground">
          {description}
        </div>
      </div>
      <div className="w-full shrink-0 compact:w-auto">{control}</div>
    </fieldset>
  );
}

export const GeneralSettingsPane = defineSurface('settingsPane.general', GeneralSettingsPaneView);

function GeneralSettingsPaneView() {
  const app = useOptionalApp();
  const { onLogout, onClose } = useSettingsHost();
  const [swipeMode, setSwipeMode] = useState<PaneSwipeMode>(() => loadPaneSwipeMode());
  const openUiEnabled = useOpenUiEnabled();
  const [openUiSaving, setOpenUiSaving] = useState(false);
  const [openUiError, setOpenUiError] = useState<string | null>(null);

  const handleOpenUiToggle = (checked: boolean): void => {
    setOpenUiError(null);
    if (app === null) {
      setOpenUiConfigLocal({ enabled: checked });
      return;
    }
    setOpenUiSaving(true);
    void app.client
      .setOpenUiConfig({ enabled: checked })
      .then((saved) => {
        setOpenUiConfigLocal(saved);
      })
      .catch((err) => {
        setOpenUiError(describeError(err, 'Could not update OpenUI setting.'));
      })
      .finally(() => {
        setOpenUiSaving(false);
      });
  };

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
      <ListFrame variant="bare" className="bg-card pt-3">
        <SettingRow
          title="Composer submit"
          description={`Desktop sends on Enter (Shift+Enter inserts a newline); touch keyboards send with ${modKeyLabel()}⏎.`}
          control={
            <Badge variant="secondary" size="xs">
              Automatic
            </Badge>
          }
        />
        <SettingRow
          title="Rich UI blocks (OpenUI)"
          description="Let agents emit interactive OpenUI blocks in transcripts and render ```openui code fences as native components."
          control={
            <Switch
              aria-label="Rich UI blocks (OpenUI)"
              data-ui="settings-openui-toggle"
              checked={openUiEnabled}
              disabled={openUiSaving}
              onCheckedChange={handleOpenUiToggle}
            />
          }
        />
        {openUiError !== null ? (
          <Alert variant="destructive" className="my-2">
            <AlertDescription className="type-caption">{openUiError}</AlertDescription>
          </Alert>
        ) : null}
        <h3 className="mt-1 mb-0 pt-3 text-left text-ui-xs font-semibold text-foreground">
          Mobile &amp; Touch
        </h3>
        <SettingRow
          title="Touch page swipe"
          description="Control how horizontal swipes switch between open mobile panes."
          control={
            <Select
              aria-label="Touch page swipe"
              value={swipeMode}
              onValueChange={handleSwipeChange}
              align="end"
              className="w-full compact:w-42.5"
            >
              {PANE_SWIPE_MODE_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value} title={opt.description}>
                  {opt.label}
                </SelectItem>
              ))}
            </Select>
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

export const RecallSettingsPane = defineSurface('settingsPane.recall', RecallSettingsPaneView);

function RecallSettingsPaneView() {
  const app = useOptionalApp();
  const [maxTokens, setMaxTokens] = useState(String(RECALL_DEFAULT_MAX_TOKENS));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  const loadConfig = useCallback(() => {
    if (app === null) {
      setLoading(false);
      return;
    }
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    void app.client
      .recallConfig()
      .then((config) => {
        if (requestSeqRef.current !== seq) return;
        setMaxTokens(String(config.maxTokens ?? RECALL_DEFAULT_MAX_TOKENS));
      })
      .catch((caught: unknown) => {
        if (requestSeqRef.current === seq) {
          setError(describeError(caught, 'Could not load recall settings.'));
        }
      })
      .finally(() => {
        if (requestSeqRef.current === seq) setLoading(false);
      });
  }, [app]);

  useEffect(() => {
    loadConfig();
    return () => {
      requestSeqRef.current += 1;
    };
  }, [loadConfig]);

  const saveMaxTokens = (value: number): void => {
    if (app === null || saving) return;
    const previous = maxTokens;
    setMaxTokens(String(value));
    setSaving(true);
    setError(null);
    void app.client
      .updateRecallConfig({ maxTokens: value })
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
      <ListFrame variant="bare" className="bg-card pt-3">
        <SettingRow
          title="Context token budget"
          description="Total token budget for context attached to a mentioned session."
          control={
            loading ? (
              <div
                role="status"
                aria-label="Loading recall settings"
                className="flex flex-col gap-1.5 compact:items-end"
              >
                <Skeleton className="h-8 w-full rounded-md compact:w-32" />
              </div>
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
                    {Number(value).toLocaleString('en-US')}
                  </SelectItem>
                ))}
              </Select>
            )
          }
        />
        {loading ? null : (
          <SettingRow
            title="Saved budget"
            description="Budget is applied to new recalled sessions started in this workspace."
            control={
              <Badge variant={saving ? 'secondary' : 'success-subtle'} size="xs" role="status">
                {saving ? 'Saving…' : 'Saved'}
              </Badge>
            }
          />
        )}
      </ListFrame>
      {error !== null ? (
        <Alert variant="destructive" className="py-2">
          <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-ui-xs text-destructive">
            <span className="min-w-0 flex-1">{error}</span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={loading}
              onClick={loadConfig}
              className="shrink-0 gap-1"
            >
              <ArrowsClockwise size={12} aria-hidden="true" />
              <span>Retry</span>
            </Button>
          </AlertDescription>
        </Alert>
      ) : null}
    </SettingsPaneTemplate>
  );
}

export const AppearanceSettingsPane = defineSurface('settingsPane.appearance', AppearanceSettingsPaneView);

function AppearanceSettingsPaneView() {
  const { onOpenGallery, onClose } = useSettingsHost();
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
      <ListFrame variant="bare" className="bg-card pt-3">
        <SettingRow
          title="Color mode"
          description={`Match your operating system or lock ${APP_NAME} to light or dark surfaces.`}
          control={
            <Select
              aria-label="Color mode"
              value={preference}
              onValueChange={choosePreference}
              align="end"
              className="w-full compact:w-42.5"
            >
              {themeOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </Select>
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
                className="w-full compact:w-42.5"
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
    </SettingsPaneTemplate>
  );
}

export const PolicySettingsPane = defineSurface('settingsPane.policy', PolicySettingsPaneView);

function PolicySettingsPaneView() {
  const { sessionId } = useSettingsHost();
  return (
    <SettingsPaneTemplate
      title="Policy & Rules"
      description="Explain approval decisions and manage structured policy rules for AI assistants."
    >
      <Tabs defaultValue="explain" className="space-y-4">
        <TabsList>
          <TabsTrigger value="explain">Explain</TabsTrigger>
          <TabsTrigger value="add">Add rules</TabsTrigger>
          <TabsTrigger value="load">Load file</TabsTrigger>
        </TabsList>
        <TabsContent value="explain">
          <PolicyExplainCard sessionId={sessionId} />
        </TabsContent>
        <TabsContent value="add">
          <PolicyAddRulesForm />
        </TabsContent>
        <TabsContent value="load">
          <PolicyLoadFileForm />
        </TabsContent>
      </Tabs>
      <p className="type-caption text-muted-foreground">
        Session approval is changed per chat in Details. It is not a global policy default.
      </p>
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
/**
 * Plain-language subtitles for the built-in bindings. Client-side copy: the
 * command registry only carries titles and categories, so the subtitle lives
 * here and falls back to the registry text for anything unlisted (plugins).
 */
const SHORTCUT_SUBTITLES: Readonly<Record<string, string>> = {
  'settings.open': 'Open the settings sheet',
  'palette.open': 'Open the command palette',
  'details.toggle': 'Show or hide the right panel',
  'sidebar.toggle': 'Show or hide the sidebar',
  'theme.toggle': 'Switch between light and dark',
  'attention.jumpNext': 'Move to the next agent that needs you',
};

function shortcutSubtitle(commandId: string, command: CommandDefinition, args: unknown): string {
  if (commandId === 'pane.focusSlot' && typeof args === 'number') return `Move focus to pane ${args + 1}`;
  return SHORTCUT_SUBTITLES[commandId] ?? command.description ?? command.category ?? '';
}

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
        description: shortcutSubtitle(spec.commandId, command, spec.args),
        shortcut: formatChord(spec.key),
      },
    ];
  });
}

export const ShortcutsSettingsPane = defineSurface('settingsPane.shortcuts', ShortcutsSettingsPaneView);

function ShortcutsSettingsPaneView() {
  const rows = useShortcutRows();
  return (
    <SettingsPaneTemplate
      title="Shortcuts"
      description="Global navigation and pane focus keyboard bindings, read live from the registries."
    >
      <ListFrame variant="bare" className="bg-card pt-3">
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

const SettingsSectionSurface = defineSurface(
  (props: { readonly sectionId: string; readonly children: ReactNode }): `settings.${string}` =>
    `settings.${props.sectionId}`,
  ({ children }: { readonly sectionId: string; readonly children: ReactNode }) => children,
);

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
  return <SettingsSectionSurface sectionId={id}>{content}</SettingsSectionSurface>;
}
