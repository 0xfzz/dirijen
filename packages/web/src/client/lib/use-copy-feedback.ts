/**
 * Shared copy-to-clipboard feedback state for buttons/menus that briefly show
 * a "Copied" acknowledgement after a successful clipboard write.
 */

import { COPY_FEEDBACK_MS } from '@dirijen/web-sdk/client';
import { copyToClipboard } from '@dirijen/web-sdk/ui/format';
import { useCallback, useEffect, useRef, useState } from 'react';

export { COPY_FEEDBACK_MS };

export interface CopyFeedback {
  readonly copied: boolean;
  /** Copy text and flash `copied`; `onCopied` runs only after a successful write. */
  readonly copy: (text: string, onCopied?: () => void) => void;
}

export function useCopyFeedback(timeoutMs = COPY_FEEDBACK_MS): CopyFeedback {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = null;
    },
    [],
  );

  const copy = useCallback(
    (text: string, onCopied?: () => void): void => {
      void copyToClipboard(text).then((ok) => {
        if (!ok) return;
        setCopied(true);
        onCopied?.();
        if (timerRef.current !== null) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => {
          timerRef.current = null;
          setCopied(false);
        }, timeoutMs);
      });
    },
    [timeoutMs],
  );

  return { copied, copy };
}
