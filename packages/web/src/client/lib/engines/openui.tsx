/**
 * Lazy-loaded OpenUI engine adapter.
 *
 * Only `lib/engines/openui*` imports the `@openuidev` packages. UI components
 * load this module with `import('@/lib/engines/openui.tsx')`, so sessions with
 * OpenUI disabled pay no bundle cost and the library stays replaceable.
 */

import { Alert, AlertDescription } from '@dirijen/web-sdk/ui';
import { createParser, type OpenUIError, type ParseResult, Renderer } from '@openuidev/react-lang';
import { type ReactNode, useCallback, useEffect, useRef } from 'react';
import { OPENUI_MAX_SOURCE_CHARS, type OpenUiEvent, openUiIntent } from './openui-actions.ts';
import { dirijenOpenUiLibrary } from './openui-library.ts';
import { OpenUiTheme } from './openui-theme.tsx';

export { isOpenUiFenceLanguage, OPENUI_FENCE_LANGUAGES } from '../openui-language.ts';
export { isSafeOpenUiUrl, OPENUI_MAX_SOURCE_CHARS } from './openui-actions.ts';
export { OPENUI_COMPONENT_NAMES } from './openui-library.ts';

export interface OpenUiActionPayload {
  readonly label: string;
  readonly prompt: string;
}

/** Parse an OpenUI Lang snippet without mounting React (used by unit/property tests). */
export function parseOpenUiProgram(source: string): ParseResult | null {
  if (source.length > OPENUI_MAX_SOURCE_CHARS) {
    return null;
  }
  return createParser(dirijenOpenUiLibrary.toJSONSchema()).parse(source);
}

function summarizeErrors(errors: readonly OpenUIError[]): string[] {
  return (
    errors
      .filter((error) => error.severity !== 'warning')
      // The parser appends the whole catalogue to an unknown name; that is noise to a reader.
      .map((error) => error.message.replace(/ Available components:[\s\S]*$/, '').trim())
      .filter((message) => message !== '')
  );
}

/** React surface component wrapping `@openuidev/react-lang`'s `<Renderer />`. */
export function OpenUiRendererView({
  code,
  isStreaming = false,
  onAction,
  onError,
}: {
  readonly code: string;
  readonly isStreaming?: boolean | undefined;
  readonly onAction?: ((action: OpenUiActionPayload) => void) | undefined;
  readonly onError?: ((errors: readonly string[]) => void) | undefined;
}): ReactNode {
  // `null` until the first report, so a remounted renderer still clears a stale error with `[]`.
  const lastErrorsRef = useRef<string | null>(null);

  useEffect(() => {
    if (code.length > OPENUI_MAX_SOURCE_CHARS) {
      onError?.([`OpenUI block exceeds ${OPENUI_MAX_SOURCE_CHARS} characters.`]);
    }
  }, [code, onError]);

  const handleErrors = useCallback(
    (errors: OpenUIError[]) => {
      const messages = summarizeErrors(errors);
      const signature = messages.join('\n');
      if (signature !== lastErrorsRef.current) {
        lastErrorsRef.current = signature;
        onError?.(messages);
      }
    },
    [onError],
  );

  const handleAction = useCallback(
    (event: OpenUiEvent) => {
      const intent = openUiIntent(event);
      if (intent?.kind === 'open') window.open(intent.url, '_blank', 'noopener,noreferrer');
      else if (intent?.kind === 'draft') onAction?.({ label: intent.label, prompt: intent.prompt });
    },
    [onAction],
  );

  if (code.length > OPENUI_MAX_SOURCE_CHARS) {
    return (
      <Alert variant="destructive">
        <AlertDescription>
          OpenUI block is too large to render (limit: {OPENUI_MAX_SOURCE_CHARS.toLocaleString()} characters).
        </AlertDescription>
      </Alert>
    );
  }

  return (
    <OpenUiTheme>
      <Renderer
        response={code}
        library={dirijenOpenUiLibrary}
        isStreaming={isStreaming}
        onError={handleErrors}
        onAction={handleAction}
      />
    </OpenUiTheme>
  );
}
