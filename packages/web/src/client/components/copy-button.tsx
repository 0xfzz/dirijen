import { Check, Copy } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { useToast } from '@/components/toast-provider.tsx';
import { Button } from '@/components/ui/button.tsx';
import { cn } from '@/lib/utils.ts';
import { copyToClipboard } from '../lib/format.ts';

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
  iconSize = 11,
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
      timerRef.current = setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      disabled={disabled}
      aria-label={label}
      title={label}
      onClick={handleCopy}
      className={cn(
        'h-6 min-h-0 gap-1 px-1.5 py-0.5 font-sans text-ui-2xs font-normal text-muted-foreground hover:text-foreground',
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
  );
}
