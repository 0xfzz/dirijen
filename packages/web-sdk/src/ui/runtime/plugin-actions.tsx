import { Fragment, type ReactNode, useMemo, useSyncExternalStore } from 'react';
import type { HostStoreSnapshot } from '../../client/plugins/host-store.ts';
import { useHostStore, useScope } from '../../client/plugins/react-context.ts';
import { useClientRuntime } from '../../client/plugins/runtime-react.ts';
import { mergeScopes, type ScopeSnapshot } from '../../client/plugins/scope-tree.ts';
import { Button } from '../components/ui/button.tsx';
import { DropdownMenuItem, DropdownMenuSeparator } from '../components/ui/dropdown-menu.tsx';
import { PluginErrorBoundary } from './plugin-error-boundary.tsx';

function renderActionIcon(
  icon: ReactNode | ((size?: number) => ReactNode) | undefined,
  size: number,
): ReactNode {
  if (icon === undefined) return null;
  return typeof icon === 'function' ? icon(size) : icon;
}

function resolveArgs(raw: unknown, scope: ScopeSnapshot, state: HostStoreSnapshot): unknown {
  return typeof raw === 'function'
    ? (raw as (s: ScopeSnapshot, st: HostStoreSnapshot) => unknown)(scope, state)
    : raw;
}

function isActionDisabled(
  disabled: ((scope: ScopeSnapshot, state: HostStoreSnapshot) => boolean) | undefined,
  scope: ScopeSnapshot,
  state: HostStoreSnapshot,
): boolean {
  if (disabled === undefined) return false;
  try {
    return disabled(scope, state);
  } catch {
    return true;
  }
}

/**
 * Shared scope resolution, extension subscription, host-store subscription, and
 * `when` filtering for `ActionMenuItems` and `ActionBar`.
 */
export function useActionItems(location: string, scope?: ScopeSnapshot | undefined) {
  const runtime = useClientRuntime();
  const actionPoint = runtime.extensions.points.action;
  const ambientScope = useScope();
  const resolvedScope = useMemo(
    () => (scope !== undefined ? mergeScopes(ambientScope, scope) : ambientScope),
    [ambientScope, scope],
  );
  const version = useSyncExternalStore(
    actionPoint.subscribe,
    actionPoint.getSnapshot,
    actionPoint.getSnapshot,
  );
  const state = useHostStore();

  const items = useMemo(() => {
    void version;
    return runtime.actions.list(location, resolvedScope, state);
  }, [location, resolvedScope, runtime, state, version]);

  return { runtime, resolvedScope, state, items };
}

/**
 * Render plugin/host `ActionContribution`s for `location` inside any Radix
 * `<DropdownMenuContent>`. Groups automatically separate with dividers.
 */
export function ActionMenuItems({
  location,
  scope: explicitScope,
  leadingSeparator = true,
  fallbackIcon = null,
}: {
  readonly location: string;
  readonly scope?: ScopeSnapshot | undefined;
  readonly leadingSeparator?: boolean;
  /** Reserves the leading icon slot and labels icon-less contributed actions. */
  readonly fallbackIcon?: ReactNode | undefined;
}) {
  const { runtime, resolvedScope, state, items } = useActionItems(location, explicitScope);

  if (items.length === 0) return null;

  let prevGroup: string | undefined;

  return (
    <>
      {leadingSeparator ? <DropdownMenuSeparator /> : null}
      {items.map((entry, idx) => {
        const spec = entry.spec;
        const command = runtime.commands.get(spec.commandId);
        const label = spec.label ?? command?.title ?? spec.commandId;
        const icon = renderActionIcon(spec.icon ?? command?.icon, 15);
        const disabled = isActionDisabled(spec.disabled, resolvedScope, state);
        const showGroupDivider = idx > 0 && spec.group !== undefined && spec.group !== prevGroup;
        prevGroup = spec.group;
        return (
          <Fragment key={entry.id}>
            {showGroupDivider ? <DropdownMenuSeparator /> : null}
            <PluginErrorBoundary pluginId={entry.pluginId} resetKey={`${entry.pluginId}:${entry.id}`}>
              <DropdownMenuItem
                disabled={disabled}
                {...(spec.destructive ? { variant: 'destructive' as const } : {})}
                onSelect={() => {
                  const args = resolveArgs(spec.args, resolvedScope, runtime.hostStore.getState());
                  void runtime.commands.execute(spec.commandId, args, resolvedScope);
                }}
              >
                <span
                  className="flex size-4 shrink-0 items-center justify-center text-muted-foreground"
                  aria-hidden="true"
                >
                  {icon ?? fallbackIcon}
                </span>
                <span className="min-w-0 flex-1 truncate type-control">{label}</span>
                {spec.shortcutHint ? (
                  <span className="text-muted-foreground type-kbd">{spec.shortcutHint}</span>
                ) : null}
              </DropdownMenuItem>
            </PluginErrorBoundary>
          </Fragment>
        );
      })}
    </>
  );
}

/**
 * Render plugin/host `ActionContribution`s for `location` as inline toolbar or
 * row-hover `<Button>` actions.
 */
export function ActionBar({
  location,
  scope: explicitScope,
  size = 'xs',
  variant = 'ghost',
  className,
}: {
  readonly location: string;
  readonly scope?: ScopeSnapshot | undefined;
  readonly size?: 'xs' | 'sm' | 'icon-sm';
  readonly variant?: 'ghost' | 'outline' | 'secondary';
  readonly className?: string;
}) {
  const { runtime, resolvedScope, state, items } = useActionItems(location, explicitScope);

  if (items.length === 0) return null;

  return (
    <div data-action-bar={location} className={className ?? 'flex flex-wrap items-center gap-1'}>
      {items.map((entry) => {
        const spec = entry.spec;
        const command = runtime.commands.get(spec.commandId);
        const label = spec.label ?? command?.title ?? spec.commandId;
        const icon = renderActionIcon(spec.icon ?? command?.icon, 14);
        const disabled = isActionDisabled(spec.disabled, resolvedScope, state);
        return (
          <PluginErrorBoundary
            key={entry.id}
            pluginId={entry.pluginId}
            resetKey={`${entry.pluginId}:${entry.id}`}
          >
            <Button
              type="button"
              size={size}
              variant={spec.destructive ? 'destructive' : variant}
              disabled={disabled}
              aria-label={label}
              title={label}
              onClick={() => {
                const args = resolveArgs(spec.args, resolvedScope, runtime.hostStore.getState());
                void runtime.commands.execute(spec.commandId, args, resolvedScope);
              }}
              className="gap-1.5"
            >
              {icon}
              {size !== 'icon-sm' ? <span>{label}</span> : null}
            </Button>
          </PluginErrorBoundary>
        );
      })}
    </div>
  );
}
