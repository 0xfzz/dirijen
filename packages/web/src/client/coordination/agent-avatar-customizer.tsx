import {
  AgentAvatar,
  type AgentAvatarCustomization,
  Button,
  cn,
  Input,
  Label,
  listAgentAvatarSpecs,
  Popover,
  PopoverContent,
  PopoverTrigger,
  resolveAgentAvatar,
} from '@dirijen/web-sdk/ui';
import { ArrowCounterClockwise } from '@phosphor-icons/react';
import {
  resetAgentAvatarCustomization,
  setAgentAvatarCustomization,
  useAgentAvatarCustomization,
} from '../lib/agent-avatar-store.ts';

export interface AgentAvatarCustomizerProps {
  readonly id: string;
  /** Optional storage key override, used for role-level default targets. */
  readonly storageId?: string | undefined;
  readonly title?: string | undefined;
  readonly size?: number | undefined;
  readonly triggerClassName?: string | undefined;
}

/**
 * Interactive popover for customizing an agent's 2-color procedural avatar.
 *
 * Users can pick body shape, eye expression, and a 2-color pair (or custom
 * body + eye hex colors), or reset to the deterministic ID-randomized look.
 */
export function AgentAvatarCustomizer({
  id,
  storageId,
  title,
  size = 32,
  triggerClassName,
}: AgentAvatarCustomizerProps) {
  const saveId = storageId ?? id;
  const saved = useAgentAvatarCustomization(saveId);
  const resolved = resolveAgentAvatar(id, saved);
  const { bodies, eyes, palettes } = listAgentAvatarSpecs();

  const patch = (next: Partial<AgentAvatarCustomization>): void => {
    setAgentAvatarCustomization(saveId, {
      ...saved,
      ...next,
    });
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          data-ui="agent-avatar-customizer-trigger"
          title={`Customize ${title ?? id} avatar`}
          aria-label={`Customize ${title ?? id} avatar`}
          className={cn('h-auto w-auto rounded-lg bg-card/80 p-1', triggerClassName)}
        >
          <AgentAvatar id={id} size={size} animation="bounce" customization={saved} />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-3 p-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex size-14 shrink-0 items-center justify-center rounded-xl border border-border/70 bg-muted/35">
              <AgentAvatar id={id} size={44} animation="bounce" customization={saved} />
            </div>
            <div className="min-w-0">
              <div className="truncate text-ui-xs font-semibold text-foreground">{title ?? id}</div>
              <div className="text-ui-xs text-muted-foreground">
                2-color avatar · {resolved.body.label} / {resolved.eye.label}
              </div>
            </div>
          </div>
          {saved !== undefined ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => resetAgentAvatarCustomization(saveId)}
              title="Reset to ID-randomized default"
              className="shrink-0 touch-or-compact:min-h-11"
            >
              <ArrowCounterClockwise size={12} aria-hidden="true" />
              Reset
            </Button>
          ) : null}
        </div>

        <div className="space-y-1.5">
          <div className="text-ui-xs font-medium text-muted-foreground">Body</div>
          <div className="grid grid-cols-6 gap-1 touch-or-compact:grid-cols-3 touch-or-compact:gap-1.5">
            {bodies.map((spec) => {
              const selected = resolved.body.id === spec.id;
              return (
                <Button
                  key={spec.id}
                  type="button"
                  variant={selected ? 'secondary' : 'outline'}
                  size="xs"
                  title={spec.label}
                  aria-label={`Body: ${spec.label}`}
                  aria-pressed={selected}
                  onClick={() => patch({ body: spec.id })}
                  className={cn(
                    'h-8 px-0 touch-or-compact:h-11 coarse:before:hidden',
                    selected && 'border-primary bg-primary/10',
                  )}
                >
                  <AgentAvatar
                    id={id}
                    size={18}
                    animation="none"
                    body={spec.id}
                    eye={resolved.eye.id}
                    bodyColor={resolved.bodyColor}
                    eyeColor={resolved.eyeColor}
                  />
                </Button>
              );
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-ui-xs font-medium text-muted-foreground">Eyes</div>
          <div className="grid grid-cols-6 gap-1 touch-or-compact:grid-cols-3 touch-or-compact:gap-1.5">
            {eyes.map((spec) => {
              const selected = resolved.eye.id === spec.id;
              return (
                <Button
                  key={spec.id}
                  type="button"
                  variant={selected ? 'secondary' : 'outline'}
                  size="xs"
                  title={spec.label}
                  aria-label={`Eyes: ${spec.label}`}
                  aria-pressed={selected}
                  onClick={() => patch({ eye: spec.id })}
                  className={cn(
                    'h-8 px-0 touch-or-compact:h-11 coarse:before:hidden',
                    selected && 'border-primary bg-primary/10',
                  )}
                >
                  <AgentAvatar
                    id={id}
                    size={18}
                    animation="none"
                    body={resolved.body.id}
                    eye={spec.id}
                    bodyColor={resolved.bodyColor}
                    eyeColor={resolved.eyeColor}
                  />
                </Button>
              );
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-ui-xs font-medium text-muted-foreground">
            <span>2-Color Palette</span>
            <div className="flex items-center gap-1.5">
              <Label className="inline-flex cursor-pointer items-center gap-1 text-ui-xs">
                <span>Body</span>
                <Input
                  type="color"
                  aria-label="Body color"
                  value={resolved.bodyColor}
                  onChange={(e) => patch({ bodyColor: e.target.value })}
                  className="h-7 w-7 shrink-0 cursor-pointer rounded border border-border bg-transparent p-0.5 touch-or-compact:h-10 touch-or-compact:w-10 coarse:h-11 coarse:w-11"
                />
              </Label>
              <Label className="inline-flex cursor-pointer items-center gap-1 text-ui-xs">
                <span>Eye</span>
                <Input
                  type="color"
                  aria-label="Eye color"
                  value={resolved.eyeColor}
                  onChange={(e) => patch({ eyeColor: e.target.value })}
                  className="h-7 w-7 shrink-0 cursor-pointer rounded border border-border bg-transparent p-0.5 touch-or-compact:h-10 touch-or-compact:w-10 coarse:h-11 coarse:w-11"
                />
              </Label>
            </div>
          </div>
          <div className="grid grid-cols-5 gap-1.5 touch-or-compact:grid-cols-3 touch-or-compact:gap-2">
            {palettes.map((spec) => {
              const selected =
                resolved.bodyColor.toLowerCase() === spec.bodyColor.toLowerCase() &&
                resolved.eyeColor.toLowerCase() === spec.eyeColor.toLowerCase();
              return (
                <Button
                  key={spec.id}
                  type="button"
                  variant={selected ? 'secondary' : 'outline'}
                  size="xs"
                  title={spec.label}
                  aria-label={`Palette: ${spec.label}`}
                  aria-pressed={selected}
                  onClick={() =>
                    patch({
                      palette: spec.id,
                      bodyColor: undefined,
                      eyeColor: undefined,
                    })
                  }
                  className={cn(
                    'h-7 gap-1 px-1.5 touch-or-compact:min-h-11 coarse:before:hidden',
                    selected && 'border-primary bg-primary/10',
                  )}
                >
                  <span
                    className="size-3 rounded-full border border-black/10"
                    style={{ backgroundColor: spec.bodyColor }}
                  />
                  <span className="size-2.5 rounded-full" style={{ backgroundColor: spec.eyeColor }} />
                </Button>
              );
            })}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}
