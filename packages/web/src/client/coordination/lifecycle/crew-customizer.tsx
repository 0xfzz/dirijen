/**
 * Agent strip customizer: a compact quick popover plus the full form embedded
 * in Appearance settings. Every change persists immediately through the shared
 * preference store.
 */

import {
  Button,
  cn,
  Dialog,
  DialogBody,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
  SegmentedControl,
  Select,
  SelectItem,
  Switch,
  useToast,
} from '@dirijen/web-sdk/ui';
import { ArrowCounterClockwise, CaretRight, Eye, EyeSlash, GearSix } from '@phosphor-icons/react';
import { useState } from 'react';
import { useShellActions } from '../../lib/shell-actions.ts';
import { AgentAvatarCustomizer } from '../agent-avatar-customizer.tsx';
import type { CrewFloatCorner, CrewPosition, CrewStoryStripMode, CrewVisibleMode } from './preferences.ts';
import {
  hideCrewStrip,
  patchCrewPreferences,
  resetCrewPreferences,
  setCrewStripVisible,
  useCrewPreferences,
} from './preferences.ts';
import { useCrewWorlds } from './worlds.ts';

export interface CrewMascotTarget {
  readonly id: string;
  readonly avatarId: string;
  readonly label: string;
  readonly roleLabel: string;
  readonly role?: string | undefined;
}

export const DEFAULT_ROLE_MASCOT_TARGETS: readonly CrewMascotTarget[] = [
  {
    id: 'coordinator',
    avatarId: 'coordinator',
    label: 'Coordinator default',
    roleLabel: 'Role default',
    role: 'coordinator',
  },
  {
    id: 'researcher',
    avatarId: 'researcher',
    label: 'Researcher default',
    roleLabel: 'Role default',
    role: 'researcher',
  },
  {
    id: 'reviewer',
    avatarId: 'reviewer',
    label: 'Reviewer default',
    roleLabel: 'Role default',
    role: 'reviewer',
  },
  {
    id: 'implementer',
    avatarId: 'implementer',
    label: 'Implementer default',
    roleLabel: 'Role default',
    role: 'implementer',
  },
  { id: 'tester', avatarId: 'tester', label: 'Tester default', roleLabel: 'Role default', role: 'tester' },
];

function PreferenceRow({ label, children }: { readonly label: string; readonly children: React.ReactNode }) {
  return (
    <div className="space-y-1">
      <span className="block text-ui-2xs font-medium text-muted-foreground">{label}</span>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function useHideAgentStripHint(): () => void {
  const toast = useToast();
  return () => {
    hideCrewStrip();
    toast.push('Agent strip hidden. Re-enable in Settings → Appearance.', 'info');
  };
}

export function CrewHideButton({ className }: { readonly className?: string | undefined }) {
  const hide = useHideAgentStripHint();
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      data-ui="crew-hide"
      aria-label="Hide agent strip"
      title="Hide agent strip"
      onClick={hide}
      className={cn('shrink-0', className)}
    >
      <EyeSlash size={14} aria-hidden="true" />
    </Button>
  );
}

function CrewSceneSelect() {
  const prefs = useCrewPreferences();
  const worlds = useCrewWorlds();
  const worldValue = worlds.some((world) => world.id === prefs.world) ? prefs.world : 'studio';
  return (
    <Select
      aria-label="Agent scene"
      value={worldValue}
      onValueChange={(value) => patchCrewPreferences({ world: value })}
      align="end"
      className="w-full"
    >
      {worlds.map((world) => (
        <SelectItem key={world.id} value={world.id}>
          {world.label}
        </SelectItem>
      ))}
    </Select>
  );
}

export interface CrewPreferencesFormProps {
  readonly variant?: 'full' | 'quick' | undefined;
  /** Quick popover link into full Appearance settings. */
  readonly onOpenMoreSettings?: (() => void) | undefined;
  readonly onRequestClose?: (() => void) | undefined;
  readonly className?: string | undefined;
}

/** Reusable settings/customizer fields, shared by the popover and Appearance settings. */
export function CrewPreferencesForm({
  variant = 'full',
  onOpenMoreSettings,
  onRequestClose,
  className,
}: CrewPreferencesFormProps) {
  const prefs = useCrewPreferences();
  const hide = useHideAgentStripHint();
  const visible = prefs.mode !== 'off';
  const activeView: CrewVisibleMode = prefs.mode === 'off' ? prefs.lastVisibleMode : prefs.mode;

  if (variant === 'quick') {
    return (
      <div data-ui="crew-preferences-form" data-variant="quick" className={className ?? 'space-y-2.5'}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-ui-xs font-semibold text-foreground">Agents</span>
          {visible ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-ui="crew-quick-hide"
              onClick={() => {
                hide();
                onRequestClose?.();
              }}
              className="h-7 gap-1 px-2 text-ui-2xs"
            >
              <EyeSlash size={12} aria-hidden="true" />
              <span>Hide</span>
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-ui="crew-quick-show"
              onClick={() => setCrewStripVisible(true)}
              className="h-7 gap-1 px-2 text-ui-2xs"
            >
              <Eye size={12} aria-hidden="true" />
              <span>Show</span>
            </Button>
          )}
        </div>
        <PreferenceRow label="View">
          <SegmentedControl
            fullWidth
            aria-label="Agent strip view"
            value={activeView}
            onValueChange={(value) => patchCrewPreferences({ mode: value as CrewVisibleMode })}
            options={[
              { value: 'pill', label: 'Pill', title: 'Minimal animated cluster' },
              { value: 'dock', label: 'Dock', title: 'Slim agent strip above the composer' },
              { value: 'stage', label: 'Stage', title: 'Expanded interactive agent stage' },
            ]}
          />
        </PreferenceRow>
        <PreferenceRow label="Motion">
          <SegmentedControl
            fullWidth
            aria-label="Agent motion energy"
            value={prefs.motion}
            onValueChange={(value) => patchCrewPreferences({ motion: value as typeof prefs.motion })}
            options={[
              { value: 'lively', label: 'Lively' },
              { value: 'calm', label: 'Calm' },
              { value: 'still', label: 'Still' },
            ]}
          />
        </PreferenceRow>
        <PreferenceRow label="Scene">
          <CrewSceneSelect />
        </PreferenceRow>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-ui="crew-more-settings"
          onClick={() => {
            onRequestClose?.();
            onOpenMoreSettings?.();
          }}
          className="h-7 w-full justify-between gap-1.5 px-1.5 text-ui-xs text-muted-foreground"
        >
          <span>More settings…</span>
          <CaretRight size={12} aria-hidden="true" />
        </Button>
      </div>
    );
  }

  return (
    <div data-ui="crew-preferences-form" className={className ?? 'space-y-3'}>
      <div
        data-ui="crew-master-toggle"
        className="flex items-start justify-between gap-3 rounded-lg border border-border/60 bg-card/40 px-2.5 py-2"
      >
        <div className="min-w-0 space-y-0.5">
          <Label
            htmlFor="crew-pref-visible"
            className="cursor-pointer text-ui-xs font-semibold text-foreground"
          >
            Show agent strip
          </Label>
          <p className="m-0 text-ui-2xs leading-ui-tight text-muted-foreground">
            Display animated status for active agents above the composer or header. Hiding this never stops
            running agents — full details always stay in the Agents sidebar.
          </p>
        </div>
        <Switch
          id="crew-pref-visible"
          aria-label="Show agent strip"
          checked={visible}
          onCheckedChange={(checked) => setCrewStripVisible(checked)}
        />
      </div>

      {visible ? (
        <>
          <PreferenceRow label="View">
            <SegmentedControl
              fullWidth
              aria-label="Agent strip view"
              value={activeView}
              onValueChange={(value) => patchCrewPreferences({ mode: value as CrewVisibleMode })}
              options={[
                { value: 'pill', label: 'Pill', title: 'Minimal animated cluster' },
                { value: 'dock', label: 'Dock', title: 'Slim agent strip above the composer' },
                { value: 'stage', label: 'Stage', title: 'Expanded interactive agent stage' },
              ]}
            />
          </PreferenceRow>

          <PreferenceRow label="Placement">
            <SegmentedControl
              fullWidth
              aria-label="Agent strip placement"
              value={prefs.position}
              onValueChange={(value) => patchCrewPreferences({ position: value as CrewPosition })}
              options={[
                { value: 'composer', label: 'Composer' },
                { value: 'header', label: 'Header' },
                { value: 'float', label: 'Float' },
              ]}
            />
          </PreferenceRow>

          {prefs.position === 'float' ? (
            <PreferenceRow label="Float corner">
              <SegmentedControl
                fullWidth
                aria-label="Float corner"
                value={prefs.floatCorner}
                onValueChange={(value) => patchCrewPreferences({ floatCorner: value as CrewFloatCorner })}
                options={[
                  { value: 'bottom-right', label: 'Bottom right' },
                  { value: 'top-right', label: 'Top right' },
                  { value: 'bottom-left', label: 'Bottom left' },
                ]}
              />
            </PreferenceRow>
          ) : null}

          <PreferenceRow label="Scene">
            <CrewSceneSelect />
          </PreferenceRow>

          <PreferenceRow label="Motion">
            <SegmentedControl
              fullWidth
              aria-label="Agent motion energy"
              value={prefs.motion}
              onValueChange={(value) => patchCrewPreferences({ motion: value as typeof prefs.motion })}
              options={[
                { value: 'lively', label: 'Lively' },
                { value: 'calm', label: 'Calm' },
                { value: 'still', label: 'Still' },
              ]}
            />
          </PreferenceRow>

          <PreferenceRow label="Labels">
            <SegmentedControl
              fullWidth
              aria-label="Agent name labels"
              value={prefs.labels}
              onValueChange={(value) => patchCrewPreferences({ labels: value as typeof prefs.labels })}
              options={[
                { value: 'hover', label: 'Hover' },
                { value: 'active', label: 'Active' },
                { value: 'always', label: 'Always' },
              ]}
            />
          </PreferenceRow>

          <PreferenceRow label="When done">
            <SegmentedControl
              fullWidth
              aria-label="When done agent visibility"
              value={prefs.settled}
              onValueChange={(value) => patchCrewPreferences({ settled: value as typeof prefs.settled })}
              options={[
                { value: 'dim', label: 'Dim' },
                { value: 'fold', label: 'Fold 30s' },
                { value: 'hide', label: 'Hide' },
              ]}
            />
          </PreferenceRow>
        </>
      ) : (
        <p
          data-ui="crew-hidden-hint"
          className="m-0 rounded-lg border border-dashed border-border/70 px-2.5 py-2 text-ui-2xs text-muted-foreground"
        >
          Agent strip is hidden. Show it again above to adjust view, placement, scene, motion, labels, and
          when-done behavior.
        </p>
      )}

      <PreferenceRow label="Chat updates">
        <SegmentedControl
          fullWidth
          aria-label="Chat updates"
          value={prefs.storyStrip}
          onValueChange={(value) => patchCrewPreferences({ storyStrip: value as CrewStoryStripMode })}
          options={[
            { value: 'rich', label: 'Rich' },
            { value: 'compact', label: 'Compact' },
            { value: 'plain', label: 'Plain' },
            { value: 'hidden', label: 'Hidden' },
          ]}
        />
      </PreferenceRow>

      {visible ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
          <div className="flex items-center gap-2">
            <Switch
              id="crew-pref-role-flair"
              aria-label="Show role icons on agents"
              checked={prefs.roleFlair}
              onCheckedChange={(checked) => patchCrewPreferences({ roleFlair: checked })}
            />
            <Label
              htmlFor="crew-pref-role-flair"
              className="cursor-pointer text-ui-xs font-normal text-foreground"
            >
              Role icons
            </Label>
          </div>
          <div className="flex items-center gap-2">
            <Switch
              id="crew-pref-sound"
              aria-label="Play agent sound cues"
              checked={prefs.sound}
              onCheckedChange={(checked) => patchCrewPreferences({ sound: checked })}
            />
            <Label
              htmlFor="crew-pref-sound"
              className="cursor-pointer text-ui-xs font-normal text-foreground"
            >
              Sound cues
            </Label>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export interface CrewMascotDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly targets: readonly CrewMascotTarget[];
}

export function CrewMascotDialog({ open, onOpenChange, targets }: CrewMascotDialogProps) {
  const roleTargets = new Map<string, CrewMascotTarget>();
  for (const target of targets) {
    const role = target.role?.trim().toLowerCase();
    if (role !== undefined && role !== '' && !roleTargets.has(role)) {
      roleTargets.set(role, {
        id: role,
        avatarId: role,
        label: `${target.roleLabel || role} default`,
        roleLabel: 'Role default',
        role,
      });
    }
  }
  const resolvedRoleTargets = roleTargets.size > 0 ? [...roleTargets.values()] : DEFAULT_ROLE_MASCOT_TARGETS;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <>
          <DialogHeader>
            <DialogTitle>Agent avatars</DialogTitle>
            <DialogDescription>
              Pick a silhouette, eyes, and 2-color palette for each agent or role default.
            </DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            {targets.length > 0 ? (
              <div className="space-y-1.5">
                {targets.map((target) => (
                  <div
                    key={target.id}
                    className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-card/60 px-2.5 py-1.5"
                  >
                    <div className="min-w-0">
                      <div className="truncate text-ui-xs font-medium text-foreground">{target.label}</div>
                      <div className="truncate text-ui-2xs text-muted-foreground">{target.roleLabel}</div>
                    </div>
                    <AgentAvatarCustomizer
                      id={target.avatarId}
                      title={target.label}
                      size={26}
                      triggerClassName="touch-or-compact:min-h-11 touch-or-compact:min-w-11"
                    />
                  </div>
                ))}
              </div>
            ) : null}
            <div className="space-y-1.5">
              <div className="text-ui-2xs font-semibold tracking-wide text-muted-foreground uppercase">
                Role defaults
              </div>
              {resolvedRoleTargets.map((target) => (
                <div
                  key={`role:${target.id}`}
                  className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-card/60 px-2.5 py-1.5"
                >
                  <div className="min-w-0">
                    <div className="truncate text-ui-xs font-medium text-foreground">{target.label}</div>
                    <div className="truncate text-ui-2xs text-muted-foreground">{target.roleLabel}</div>
                  </div>
                  <AgentAvatarCustomizer
                    id={target.avatarId}
                    storageId={`role:${target.id}`}
                    title={target.label}
                    size={26}
                    triggerClassName="touch-or-compact:min-h-11 touch-or-compact:min-w-11"
                  />
                </div>
              ))}
            </div>
          </DialogBody>
        </>
      ) : null}
    </Dialog>
  );
}

export interface CrewCustomizePopoverProps {
  readonly targets?: readonly CrewMascotTarget[] | undefined;
}

export function CrewCustomizePopover(_props: CrewCustomizePopoverProps) {
  const [open, setOpen] = useState(false);
  const shellActions = useShellActions();

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild variant="ghost" size="icon-sm">
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          data-ui="crew-customize-trigger"
          aria-label="Customize agent strip"
          title="Customize agent strip"
          className="shrink-0"
        >
          <GearSix size={14} aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" className="w-[min(20rem,calc(100vw-16px))] p-3">
        <CrewPreferencesForm
          variant="quick"
          onRequestClose={() => setOpen(false)}
          onOpenMoreSettings={() => shellActions?.openSettingsSection('appearance')}
        />
      </PopoverContent>
    </Popover>
  );
}

export function CrewResetDefaultsButton() {
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      data-ui="settings-crew-reset"
      className="h-7 gap-1 px-2 text-ui-2xs"
      onClick={() => resetCrewPreferences()}
    >
      <ArrowCounterClockwise size={11} aria-hidden="true" />
      <span>Reset defaults</span>
    </Button>
  );
}
