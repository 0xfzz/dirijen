/**
 * Configuration fields for composer delegation mention chips.
 *
 * Editing only updates the reference's `agentOptions`; execution happens via
 * the `<dirijen_coordination_mentions>` template block and the `dirijen-agent` skill.
 */

import type {
  AgentAttachOptions,
  AgentSpawnOptions,
  AgentTargetOptions,
  PromptReference,
} from '@dirijen/web-sdk';
import {
  Badge,
  Button,
  Checkbox,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  Input,
  Label,
  SegmentedControl,
} from '@dirijen/web-sdk/ui';
import { CaretDown, CaretRight, UserSwitch } from '@phosphor-icons/react';
import { useState } from 'react';
import { HarnessGlyph } from '../lib/harness-meta.tsx';
import { ConnectedAgentAvatar } from './connected-agent-avatar.tsx';

function cleanOptions<T extends AgentTargetOptions>(options: T): T | undefined {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(options)) {
    if (value === undefined) continue;
    if (typeof value === 'string' && value.trim() === '') continue;
    out[key] = typeof value === 'string' ? value.trim() : value;
  }
  return Object.keys(out).length === 0 ? undefined : (out as T);
}

export function TargetConfigFields({
  reference,
  onChange,
  onRemove,
}: {
  readonly reference: PromptReference;
  readonly onChange: (next: PromptReference) => void;
  readonly onRemove?: (() => void) | undefined;
}) {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  if (reference.kind !== 'agent-session' && reference.kind !== 'agent-profile') return null;
  const isSpawn = reference.kind === 'agent-profile';
  const options = (reference.agentOptions ?? {}) as AgentSpawnOptions & AgentAttachOptions;

  const patchOptions = (patch: Partial<Record<keyof AgentSpawnOptions, unknown>>): void => {
    const next = { ...options, ...patch } as AgentSpawnOptions & AgentAttachOptions;
    for (const key of Object.keys(next) as Array<keyof typeof next>) {
      if (next[key] === undefined) delete next[key];
    }
    const cleaned = cleanOptions(next);
    onChange({
      ...reference,
      ...(cleaned !== undefined
        ? { agentOptions: cleaned as AgentTargetOptions }
        : { agentOptions: undefined }),
    });
  };

  const nameValue = options.name ?? reference.name;
  const roleValue = options.role ?? (isSpawn ? reference.name : 'peer');
  const autoSettle = options.autoSettle ?? 'on_turn_end';
  const workspaceMode = isSpawn ? (options.workspaceMode ?? 'shared') : 'shared';
  const frontierSelected = isSpawn && reference.costTier === 'frontier';
  const frontierAuthorized = options.maxCostTier === 'frontier';

  return (
    <div className="@container space-y-3" data-ui="coordination-target-config">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {isSpawn ? (
              <Badge variant="secondary" size="sm" className="gap-1">
                <ConnectedAgentAvatar
                  id={reference.profileId ?? reference.name}
                  size={24}
                  animation="bounce"
                />
                <span>Spawn</span>
              </Badge>
            ) : (
              <Badge variant="secondary" size="sm" className="gap-1">
                <UserSwitch size={11} aria-hidden="true" />
                <span>Attach</span>
              </Badge>
            )}
            {reference.adapterId !== undefined ? (
              <HarnessGlyph adapterId={reference.adapterId} size={13} />
            ) : null}
            <span className="truncate font-mono text-ui-xs text-muted-foreground" title={reference.detail}>
              {reference.adapterId !== undefined
                ? `${reference.adapterId}:${reference.model ?? 'fixed'}`
                : reference.sessionId}
            </span>
            {reference.costTier === 'frontier' ? (
              <Badge variant="outline" size="sm">
                frontier
              </Badge>
            ) : null}
          </div>
          <div className="text-ui-xs text-muted-foreground">{reference.detail}</div>
        </div>
        {onRemove !== undefined ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={onRemove}
            className="h-7 shrink-0 px-2 text-ui-xs text-destructive hover:bg-destructive-soft hover:text-destructive"
          >
            Remove
          </Button>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-2 @[280px]:grid-cols-2">
        <div className="space-y-1">
          <Label htmlFor={`target-role-${reference.id}`} className="text-ui-xs text-muted-foreground">
            Role
          </Label>
          <Input
            id={`target-role-${reference.id}`}
            value={roleValue}
            onChange={(event) => patchOptions({ role: event.target.value })}
            className="h-8 text-ui-xs"
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`target-name-${reference.id}`} className="text-ui-xs text-muted-foreground">
            Name
          </Label>
          <Input
            id={`target-name-${reference.id}`}
            value={nameValue}
            onChange={(event) => patchOptions({ name: event.target.value })}
            className="h-8 text-ui-xs"
          />
        </div>
      </div>

      <div className="space-y-1">
        <span className="block text-ui-xs font-medium text-muted-foreground">Auto-settle</span>
        <SegmentedControl
          aria-label="Auto-settle"
          value={autoSettle}
          onValueChange={(value) => patchOptions({ autoSettle: value })}
          options={[
            { value: 'on_turn_end', label: 'When turn ends' },
            { value: 'explicit_only', label: 'Only when reported' },
          ]}
        />
      </div>

      {isSpawn ? (
        <>
          <div className="space-y-1">
            <span className="block text-ui-xs font-medium text-muted-foreground">Workspace</span>
            <SegmentedControl
              aria-label="Workspace mode"
              value={workspaceMode}
              onValueChange={(value) =>
                patchOptions(
                  value === 'isolated'
                    ? { workspaceMode: 'isolated' }
                    : value === 'readonly'
                      ? { workspaceMode: 'readonly' }
                      : {
                          workspaceMode: 'shared',
                          includeDirty: undefined,
                          baseRef: undefined,
                          fromParticipantId: undefined,
                        },
                )
              }
              options={[
                { value: 'shared', label: 'Shared' },
                { value: 'isolated', label: 'Isolated' },
                { value: 'readonly', label: 'Read-only' },
              ]}
            />
          </div>

          {frontierSelected ? (
            <div className="flex items-start gap-2 rounded-lg border border-warning-border bg-warning-soft p-2.5">
              <Checkbox
                id={`target-frontier-${reference.id}`}
                checked={frontierAuthorized}
                onCheckedChange={(checked) => patchOptions({ maxCostTier: checked ? 'frontier' : undefined })}
              />
              <Label
                htmlFor={`target-frontier-${reference.id}`}
                className="text-ui-xs font-normal leading-snug text-foreground"
              >
                Allow frontier cost tier for this spawn. This profile uses frontier reasoning.
              </Label>
            </div>
          ) : null}

          <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
            <CollapsibleTrigger variant="subtle" className="inline-flex items-center gap-1 text-ui-xs">
              {advancedOpen ? (
                <CaretDown size={11} aria-hidden="true" />
              ) : (
                <CaretRight size={11} aria-hidden="true" />
              )}
              <span>Advanced options</span>
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-2 space-y-2">
              <div className="grid grid-cols-1 gap-2 @[280px]:grid-cols-2">
                <div className="space-y-1">
                  <Label
                    htmlFor={`target-effort-${reference.id}`}
                    className="text-ui-xs text-muted-foreground"
                  >
                    Effort
                  </Label>
                  <Input
                    id={`target-effort-${reference.id}`}
                    value={options.effort ?? ''}
                    placeholder="Harness default"
                    onChange={(event) => patchOptions({ effort: event.target.value })}
                    className="h-8 text-ui-xs"
                  />
                </div>
                <div className="space-y-1">
                  <Label
                    htmlFor={`target-permission-${reference.id}`}
                    className="text-ui-xs text-muted-foreground"
                  >
                    Approval mode
                  </Label>
                  <Input
                    id={`target-permission-${reference.id}`}
                    value={options.permissionMode ?? ''}
                    placeholder="Harness default"
                    onChange={(event) => patchOptions({ permissionMode: event.target.value })}
                    className="h-8 text-ui-xs"
                  />
                </div>
              </div>
              {workspaceMode === 'isolated' || workspaceMode === 'readonly' ? (
                <div className="space-y-2">
                  {workspaceMode === 'isolated' ? (
                    <div className="flex items-center gap-2">
                      <Checkbox
                        id={`target-dirty-${reference.id}`}
                        checked={options.includeDirty === true}
                        onCheckedChange={(checked) =>
                          patchOptions({ includeDirty: checked ? true : undefined })
                        }
                      />
                      <Label htmlFor={`target-dirty-${reference.id}`} className="text-ui-xs font-normal">
                        Include uncommitted parent changes
                      </Label>
                    </div>
                  ) : null}
                  <div className="grid grid-cols-1 gap-2 @[280px]:grid-cols-2">
                    <div className="space-y-1">
                      <Label
                        htmlFor={`target-stack-participant-${reference.id}`}
                        className="text-ui-xs text-muted-foreground"
                      >
                        Stack on participant
                      </Label>
                      <Input
                        id={`target-stack-participant-${reference.id}`}
                        value={options.fromParticipantId ?? ''}
                        placeholder="Optional agent id"
                        onChange={(event) => patchOptions({ fromParticipantId: event.target.value })}
                        className="h-8 text-ui-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label
                        htmlFor={`target-base-ref-${reference.id}`}
                        className="text-ui-xs text-muted-foreground"
                      >
                        Base ref
                      </Label>
                      <Input
                        id={`target-base-ref-${reference.id}`}
                        value={options.baseRef ?? ''}
                        placeholder="HEAD / branch / sha"
                        onChange={(event) => patchOptions({ baseRef: event.target.value })}
                        className="h-8 text-ui-xs"
                      />
                    </div>
                  </div>
                </div>
              ) : null}
              <div className="space-y-1">
                <Label
                  htmlFor={`target-depends-on-${reference.id}`}
                  className="text-ui-xs text-muted-foreground"
                >
                  Depends on (comma-separated agent ids)
                </Label>
                <Input
                  id={`target-depends-on-${reference.id}`}
                  value={(options.dependsOn ?? []).join(', ')}
                  placeholder="Optional upstream agent ids"
                  onChange={(event) => {
                    const parsed = event.target.value
                      .split(',')
                      .map((part) => part.trim())
                      .filter((part, index, arr) => part !== '' && arr.indexOf(part) === index);
                    patchOptions({ dependsOn: parsed.length > 0 ? parsed : undefined });
                  }}
                  className="h-8 text-ui-xs"
                />
              </div>
            </CollapsibleContent>
          </Collapsible>
        </>
      ) : null}

      <p className="border-t border-border/50 pt-2 text-ui-2xs text-muted-foreground">
        Mention options compile into the coordination mention block on send; your coordinator runs the dirijen
        agent CLI.
      </p>
    </div>
  );
}
