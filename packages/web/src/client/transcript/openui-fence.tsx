/**
 * Built-in transcript surface for ```` ```openui ```` / ```` ```openui-lang ````
 * fenced blocks. The result sits in the reply like any other content, with no
 * frame or toolbar; the source appears only when it cannot be drawn.
 *
 * The `@openuidev/react-lang` adapter is loaded strictly via `React.lazy()` so
 * sessions with OpenUI turned off never download the engine chunk.
 */

import {
  Alert,
  AlertDescription,
  defineSurface,
  LoadingState,
  PluginErrorBoundary,
} from '@dirijen/web-sdk/ui';
import { lazy, type MouseEvent, type ReactNode, Suspense, useCallback, useState } from 'react';
import type { OpenUiActionPayload } from '@/lib/engines/openui.tsx';
import { isSafeOpenUiUrl } from '@/lib/engines/openui-actions.ts';
import { requestComposerPrefill } from '@/lib/openui-config.ts';

const LazyOpenUiRenderer = lazy(() =>
  import('@/lib/engines/openui.tsx').then((mod) => ({ default: mod.OpenUiRendererView })),
);

export interface OpenUiFenceProps {
  readonly language: string;
  readonly code: string;
  readonly isStreaming?: boolean | undefined;
  readonly sessionId?: string | undefined;
  readonly fallback: ReactNode;
  readonly onAction?: ((action: OpenUiActionPayload) => void) | undefined;
}

/** Links an agent wrote open in a new tab, and only web URLs: never navigate the app away. */
function guardLinks(event: MouseEvent<HTMLElement>): void {
  const link = (event.target as Partial<Element>).closest?.('a[href]');
  if (link === null || link === undefined) return;
  event.preventDefault();
  const url = link.getAttribute('href') ?? '';
  if (isSafeOpenUiUrl(url)) window.open(url, '_blank', 'noopener,noreferrer');
}

export const OpenUiFence = defineSurface('transcript.openuiBlock', OpenUiFenceView);

function OpenUiFenceView({
  language,
  code,
  isStreaming = false,
  sessionId,
  fallback,
  onAction,
}: OpenUiFenceProps) {
  const [errors, setErrors] = useState<readonly string[]>([]);

  const handleAction = useCallback(
    (action: OpenUiActionPayload) => {
      if (onAction !== undefined) {
        onAction(action);
        return;
      }
      requestComposerPrefill(sessionId, action.prompt);
    },
    [onAction, sessionId],
  );

  const handleError = useCallback((nextErrors: readonly string[]) => {
    setErrors(nextErrors);
  }, []);

  const hasErrors = errors.length > 0;
  const firstError = errors[0];
  // Partial text is expected to be invalid, so the source only replaces the block once it is final.
  const showFallback = hasErrors && !isStreaming;

  return (
    <div
      data-slot="openui-fence"
      data-openui-lang={language}
      className="my-2 flex min-w-0 flex-col gap-3"
      onClickCapture={guardLinks}
    >
      {hasErrors ? (
        <Alert variant="destructive">
          <AlertDescription className="type-caption">
            Could not render OpenUI block{firstError ? ` (${firstError})` : ''}.
          </AlertDescription>
        </Alert>
      ) : null}
      {showFallback ? fallback : null}
      {/* The renderer stays mounted while hidden: only it can report that an earlier error is gone. */}
      <div className={showFallback ? 'hidden' : 'contents'}>
        <PluginErrorBoundary
          pluginId="builtin:openui"
          resetKey={`${language}:${code.length}:${isStreaming ? 'live' : 'done'}`}
          fallback={
            <div className="flex flex-col gap-2">
              <Alert variant="destructive">
                <AlertDescription className="type-caption">
                  Could not render OpenUI block. Showing raw source instead.
                </AlertDescription>
              </Alert>
              {fallback}
            </div>
          }
        >
          <Suspense fallback={<LoadingState label="Loading visualization…" />}>
            <LazyOpenUiRenderer
              code={code}
              isStreaming={isStreaming}
              onAction={handleAction}
              onError={handleError}
            />
          </Suspense>
        </PluginErrorBoundary>
      </div>
    </div>
  );
}
