import type { AdapterInfo, Model, Session } from '@dirijen/web-sdk';
import type { AdapterApi, SessionApi } from '@dirijen/web-sdk/client';
import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  Button,
  defineSurface,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Sheet,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { SheetTitleBar } from '../../components/sheet-title-bar.tsx';
import { HarnessGlyph } from '../../lib/harness-meta.tsx';
import { liveEffortLabel, liveModelLabel, modelLabel } from '../../lib/live-values.ts';
import { availability } from '../../thread/controls/capability.ts';
import type { ControlProps } from '../../thread/controls/control-props.ts';
import { EffortPickerBody, effortLevelsOf } from '../../thread/controls/effort-control.tsx';
import { ModePickerBody } from '../../thread/controls/mode-control.tsx';
import { ModelPickerBody } from '../../thread/controls/model-control.tsx';
import { useModelsList } from '../../thread/controls/use-models-list.ts';
import type { useContextReading } from './composer-context-meter.tsx';

export type ComposerModelPickerClient = Pick<SessionApi, 'setModel' | 'setEffort' | 'setMode'> &
  Pick<AdapterApi, 'adapterModels'>;

/** Harness, "Model · Effort", and how full the context window is. */
function TriggerContent({
  adapterId,
  label,
  context,
}: {
  readonly adapterId: string;
  readonly label: string;
  readonly context: ContextView;
}) {
  return (
    <>
      <HarnessGlyph adapterId={adapterId} size={14.5} className="shrink-0" />
      <span className="min-w-0 truncate">{label}</span>
      {context.hasPercent ? (
        <span
          data-ui="composer-context-percent"
          className={cn(
            'shrink-0 tabular-nums',
            context.level === 'normal' && 'text-muted-foreground',
            context.level === 'warning' && 'text-warning',
            context.level === 'critical' && 'text-destructive',
          )}
        >
          {context.percentLabel}
        </span>
      ) : null}
    </>
  );
}

type ContextView = ReturnType<typeof useContextReading>['view'];

/** Display name of the chosen approval mode, or null while the harness default applies. */
function activeModeName(session: Session, adapter: AdapterInfo | undefined): string | null {
  const modeId = session.permissionMode ?? null;
  if (modeId === null) return null;
  const modes =
    session.availableModes.length > 0 ? session.availableModes : (adapter?.permissions.modes ?? []);
  return modes.find((mode) => mode.id === modeId)?.name ?? modeId;
}

/** What the closed trigger says about the next turn. */
function describeSelection(
  session: Session,
  adapter: AdapterInfo | undefined,
  models: readonly Model[] | undefined,
) {
  const defaultModel = models?.find((model) => model.default) ?? models?.[0];
  const modelName = modelLabel(models, liveModelLabel(session, defaultModel?.id));
  const effortLevels = effortLevelsOf(session, adapter);
  const unset = !session.effort && !session.activeEffort;
  // Name a level only when one is in effect; the unset default says nothing.
  const effortLabel = effortLevels.length === 0 || unset ? '' : liveEffortLabel(session).trim();
  const label = effortLabel === '' ? modelName : `${modelName} · ${effortLabel}`;
  // The mode is named for assistive tech and on hover; the pill itself stays text only.
  const modeName = activeModeName(session, adapter);
  const triggerLabel = modeName === null ? `Model: ${label}` : `Model: ${label} · Approval: ${modeName}`;
  return { effortLevels, label, triggerLabel };
}

export const ComposerModelPicker = defineSurface('composer.modelPicker', ComposerModelPickerView);

/**
 * One toolbar control for the next turn's model, thinking level, and approval mode.
 * The trigger reads the same at every width; it opens a tabbed panel, as a popover
 * with a pointer and as a bottom sheet on touch.
 */
function ComposerModelPickerView({
  client,
  session,
  adapter,
  pill,
  context,
  contextMeter,
}: ControlProps<ComposerModelPickerClient> & {
  readonly pill: boolean;
  readonly context: ContextView;
  /** Context usage, hosted in the popover so the toolbar keeps one control. */
  readonly contextMeter: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const touchOrCompact = useTouchOrCompact();
  const gate = availability(adapter, 'selectModel');
  const blocked = !gate.available;
  const listable = adapter?.models.listable ?? false;
  const { models, listing, listRefusal, refresh } = useModelsList(client, session.adapterId, listable);

  const { effortLevels, label, triggerLabel } = describeSelection(session, adapter, models);

  const trigger = {
    'data-ui': 'composer-model-trigger',
    'aria-label': triggerLabel,
    title: blocked && gate.reason !== null ? gate.reason : triggerLabel,
    className: cn(
      'ml-auto min-w-0 max-w-full shrink gap-2 px-2 text-ui-xs font-medium text-foreground touch-hit-area touch-or-compact:h-11 touch-or-compact:text-ui-sm',
      pill ? 'h-8' : 'h-7.5',
      blocked && 'opacity-70',
    ),
  };
  const triggerContent = <TriggerContent adapterId={session.adapterId} label={label} context={context} />;
  const panel = (
    <SettingsTabs
      model={
        <ModelPickerBody
          client={client}
          session={session}
          adapter={adapter}
          models={models}
          listing={listing}
          listRefusal={listRefusal}
          onRefresh={refresh}
          onApplied={() => setOpen(false)}
          compact
        />
      }
      thinking={
        effortLevels.length > 0 ? (
          <div data-ui="composer-model-effort">
            <EffortPickerBody client={client} session={session} adapter={adapter} heading={false} />
          </div>
        ) : null
      }
      approval={<ModePickerBody client={client} session={session} adapter={adapter} heading={false} />}
      footer={<ContextRow meter={contextMeter} always={touchOrCompact} />}
    />
  );

  if (touchOrCompact) {
    return (
      <>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          shape="pill"
          onClick={() => setOpen(true)}
          {...trigger}
        >
          {triggerContent}
        </Button>
        <Sheet
          open={open}
          onOpenChange={setOpen}
          side="bottom"
          size="content"
          aria-label="Model and thinking"
        >
          <SheetTitleBar
            title="Model & thinking"
            closeLabel="Close model sheet"
            onClose={() => setOpen(false)}
          />
          <div className="px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{panel}</div>
        </Sheet>
      </>
    );
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger variant="ghost" size="xs" shape="pill" {...trigger}>
        {triggerContent}
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        data-ui="composer-model-panel"
        className="w-72 popover-max-w-sm p-2.5"
      >
        {panel}
      </PopoverContent>
    </Popover>
  );
}

/** Model, thinking level, and approval mode as tabs of one fixed-height panel. */
function SettingsTabs({
  model,
  thinking,
  approval,
  footer,
}: {
  readonly model: ReactNode;
  /** `null` when the model offers no thinking levels. */
  readonly thinking: ReactNode;
  readonly approval: ReactNode;
  readonly footer: ReactNode;
}) {
  // One height for every tab, so the tab strip does not jump when switching.
  const panel = 'flex h-60 flex-col overflow-y-auto overscroll-contain';
  return (
    <div className="space-y-2">
      <Tabs defaultValue="model" className="gap-2">
        <TabsList aria-label="Model settings" size="sm" className="w-full">
          <TabsTrigger value="model" className="flex-1">
            Model
          </TabsTrigger>
          {thinking === null ? null : (
            <TabsTrigger value="thinking" className="flex-1">
              Thinking
            </TabsTrigger>
          )}
          <TabsTrigger value="approval" className="flex-1">
            Approval
          </TabsTrigger>
        </TabsList>
        <TabsContent value="model" className={panel}>
          {model}
        </TabsContent>
        {thinking === null ? null : (
          <TabsContent value="thinking" className={panel}>
            {thinking}
          </TabsContent>
        )}
        <TabsContent value="approval" className={panel}>
          <div data-ui="composer-model-mode">{approval}</div>
        </TabsContent>
      </Tabs>
      {footer}
    </div>
  );
}

/** The context reading, labelled because the meter alone reads as a bare percentage. */
function ContextRow({ meter, always }: { readonly meter: ReactNode; readonly always: boolean }) {
  return (
    <div
      data-ui="composer-model-context"
      className={cn(
        'items-center justify-between gap-2 border-t border-border-subtle px-2.5',
        // The sheet keeps the row and says when there is nothing to read yet.
        always ? 'flex min-h-12' : 'hidden pt-2.5 has-[[data-context-meter]]:flex',
      )}
    >
      <span className={always ? 'text-ui-md text-foreground' : 'text-ui-xs font-medium text-foreground'}>
        Context used
      </span>
      <span className="peer flex items-center empty:hidden">{meter}</span>
      <span className="hidden text-ui-md text-muted-foreground peer-empty:inline">No reading yet</span>
    </div>
  );
}
