import type { ComponentProps, ReactNode } from 'react';
import { Button } from './ui/button.tsx';
import { Kbd } from './ui/kbd.tsx';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip.tsx';

export interface IconButtonProps
  extends Omit<ComponentProps<typeof Button>, 'aria-label' | 'aria-labelledby' | 'size' | 'children'> {
  /** Accessible name, also shown in the hover tooltip. */
  label: string;
  /** Optional keyboard shortcut hint rendered inside the tooltip. */
  shortcut?: string | undefined;
  /** Reason shown when soft-disabled (`aria-disabled`) so the tooltip remains reachable. */
  disabledReason?: string | undefined;
  size?: 'icon' | 'icon-md' | 'icon-sm' | 'icon-xs' | undefined;
  children: ReactNode;
}

/**
 * Icon-only button paired with a tooltip and an accessible label.
 *
 * Keeps every icon button consistent in size, touch target, and hover hint.
 */
export function IconButton({
  label,
  shortcut,
  disabledReason,
  variant = 'ghost',
  size = 'icon',
  type = 'button',
  disabled,
  children,
  onClick,
  ...props
}: IconButtonProps) {
  const softDisabled = disabledReason !== undefined;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type={type}
          variant={variant}
          size={size}
          data-slot="icon-button"
          aria-label={label}
          aria-disabled={softDisabled ? true : undefined}
          disabled={softDisabled ? undefined : disabled}
          onClick={
            softDisabled
              ? (event) => {
                  event.preventDefault();
                }
              : onClick
          }
          {...props}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent className="flex items-center gap-1.5">
        <span>{disabledReason ?? label}</span>
        {shortcut !== undefined && !softDisabled ? <Kbd>{shortcut}</Kbd> : null}
      </TooltipContent>
    </Tooltip>
  );
}
