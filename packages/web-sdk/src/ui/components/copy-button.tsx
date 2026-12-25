import { Check, Copy } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { COPY_FEEDBACK_MS } from '../../client/runtime/client-config.ts';
import { copyToClipboard } from '../lib/format.ts';
import { cn } from '../lib/utils.ts';
import { useToast } from './composed/toast-provider.tsx';
import { Button } from './ui/button.tsx';

export interface CopyButtonProps {
  /** Text copied to the system clipboard on click. */
  text: string;
  /** Accessible button label and tooltip fallback. */
  label?: string | undefined;
  /** Idle label displayed beside the copy icon. */
  idleText?: string | undefined;
  /** Confirmation label displayed briefly after a copy succeeds. */
  copiedText?: string | undefined;
  /** Optional transient toast message after copying. */
  toastMessage?: string | undefined;
  iconSize?: number | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
}

/**
 * Reusable clipboard copy button built on the shadcn `Button` primitive.
 *
 * Centralizes transient "Copied" state and optional toast confirmation across
 * transcripts, code blocks, inspectors, commands, and logs.
 */
export function CopyButton({
  text,
  label = 'Copy',
  idleText = 'Copy',
  copiedText = 'Copied',
  toastMessage,
  iconSize = 12,
  disabled = false,
  className,
}: CopyButtonProps) {
  const toast = useToast();
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  const handleCopy = (): void => {
    void copyToClipboard(text).then((ok) => {
      if (!ok) {
        toast.push('Clipboard unavailable — select text to copy.', 'warning');
        return;
      }
      setCopied(true);
      if (toastMessage !== undefined) toast.push(toastMessage, 'info');
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => setCopied(false), COPY_FEEDBACK_MS);
    });
  };

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="xs"
        disabled={disabled}
        aria-label={copied ? `${label} (${copiedText})` : label}
        title={label}
        onClick={handleCopy}
        className={cn(
          'h-7 min-h-0 gap-1 px-2 py-0.5 text-muted-foreground hover:text-foreground',
          'type-control-compact',
          className,
        )}
      >
        {copied ? (
          <>
            <Check size={iconSize} className="text-positive" aria-hidden="true" />
            <span>{copiedText}</span>
          </>
        ) : (
          <>
            <Copy size={iconSize} aria-hidden="true" />
            <span>{idleText}</span>
          </>
        )}
      </Button>
      {toastMessage === undefined ? (
        <span role="status" aria-live="polite" className="sr-only">
          {copied ? copiedText : ''}
        </span>
      ) : null}
    </>
  );
}
