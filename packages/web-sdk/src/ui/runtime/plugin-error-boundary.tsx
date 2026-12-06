import { WarningCircle } from '@phosphor-icons/react';
import { Component, type ReactNode } from 'react';
import { Button } from '../components/ui/button.tsx';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../components/ui/card.tsx';
import { cn } from '../lib/utils.ts';

type DisablePluginHandler = (pluginId: string) => Promise<void> | void;
type PluginUiErrorHandler = (event: { readonly pluginId?: string; readonly error: Error }) => void;

let globalDisableHandler: DisablePluginHandler | null = null;
let globalErrorHandler: PluginUiErrorHandler | null = null;

export function setPluginUiHandlers(handlers: {
  readonly onDisablePlugin?: DisablePluginHandler | null;
  readonly onPluginError?: PluginUiErrorHandler | null;
}): void {
  if (handlers.onDisablePlugin !== undefined) {
    globalDisableHandler = handlers.onDisablePlugin;
  }
  if (handlers.onPluginError !== undefined) {
    globalErrorHandler = handlers.onPluginError;
  }
}

/**
 * Route a plugin failure raised outside a render boundary (e.g. a throwing
 * `when` predicate) to the host's error handler, so isolation is observable.
 */
export function reportPluginUiError(event: { readonly pluginId?: string; readonly error: Error }): void {
  globalErrorHandler?.(event);
}

export interface PluginRecoveryCardProps {
  readonly pluginId?: string | undefined;
  readonly errorMessage?: string | undefined;
  readonly onDisablePlugin?: DisablePluginHandler | undefined;
  readonly className?: string | undefined;
}

export function PluginRecoveryCard({
  pluginId,
  errorMessage,
  onDisablePlugin,
  className,
}: PluginRecoveryCardProps) {
  const disableHandler = onDisablePlugin ?? globalDisableHandler;
  return (
    <Card className={cn('border-warning/30 bg-status-warning-soft', className)} data-display-recovery="true">
      <CardHeader className="flex-row items-center justify-between gap-2 space-y-0 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <WarningCircle size={14} weight="fill" className="shrink-0 text-warning" aria-hidden="true" />
          <CardTitle className="truncate text-ui-sm">
            {pluginId !== undefined
              ? `Plugin "${pluginId}" failed to render`
              : "This plugin's display failed to render"}
          </CardTitle>
        </div>
        {pluginId !== undefined && disableHandler !== null ? (
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => {
              void disableHandler(pluginId);
            }}
          >
            Disable plugin
          </Button>
        ) : null}
      </CardHeader>
      <CardContent className="pt-0 pb-3">
        <CardDescription>{errorMessage ?? 'The surrounding view is unaffected.'}</CardDescription>
      </CardContent>
    </Card>
  );
}

export interface PluginErrorBoundaryProps {
  readonly children?: ReactNode | undefined;
  readonly fallback?: ReactNode;
  readonly pluginId?: string | undefined;
  readonly resetKey?: string | number | undefined;
  readonly onError?: ((error: Error) => void) | undefined;
  readonly onDisablePlugin?: DisablePluginHandler | undefined;
}

interface PluginErrorBoundaryState {
  readonly failed: boolean;
  readonly errorMessage?: string | undefined;
  readonly prevResetKey?: string | number | undefined;
}

export class PluginErrorBoundary extends Component<PluginErrorBoundaryProps, PluginErrorBoundaryState> {
  constructor(props: PluginErrorBoundaryProps) {
    super(props);
    this.state = { failed: false, prevResetKey: props.resetKey };
  }

  static getDerivedStateFromProps(
    props: PluginErrorBoundaryProps,
    state: PluginErrorBoundaryState,
  ): Partial<PluginErrorBoundaryState> | null {
    if (props.resetKey !== state.prevResetKey) {
      return { failed: false, errorMessage: undefined, prevResetKey: props.resetKey };
    }
    return null;
  }

  static getDerivedStateFromError(error: unknown): Partial<PluginErrorBoundaryState> {
    return {
      failed: true,
      errorMessage: error instanceof Error ? error.message : String(error),
    };
  }

  override componentDidCatch(error: Error): void {
    this.props.onError?.(error);
    globalErrorHandler?.({
      ...(this.props.pluginId !== undefined ? { pluginId: this.props.pluginId } : {}),
      error,
    });
  }

  override render() {
    if (this.state.failed) {
      return (
        this.props.fallback ?? (
          <PluginRecoveryCard
            pluginId={this.props.pluginId}
            errorMessage={this.state.errorMessage}
            onDisablePlugin={this.props.onDisablePlugin}
          />
        )
      );
    }
    return this.props.children;
  }
}
