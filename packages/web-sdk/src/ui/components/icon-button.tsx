import type { ComponentProps, ReactNode } from 'react';
import { Button } from './ui/button.tsx';
import { Tooltip, TooltipContent, TooltipTrigger } from './ui/tooltip.tsx';

export interface IconButtonProps
  extends Omit<ComponentProps<typeof Button>, 'aria-label' | 'size' | 'children'> {
  /** Accessible name, also shown in the hover tooltip. */
  label: string;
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
  variant = 'ghost',
  size = 'icon',
  type = 'button',
  children,
  ...props
}: IconButtonProps) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button type={type} variant={variant} size={size} aria-label={label} {...props}>
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
