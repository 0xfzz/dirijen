import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@dirijen/web-sdk/ui';
import { CaretDown, CaretRight } from '@phosphor-icons/react';
import { cva } from 'class-variance-authority';
import type { ReactNode } from 'react';

/** Chat details sections are flat: a hairline above each, no card around them. */
export const CHAT_DETAILS_SECTION =
  'border-t border-border-subtle py-3 first:border-t-0 first:pt-3 last:pb-3';

export type InspectorDisclosureTone = 'heading' | 'attention' | 'muted';

interface InspectorDisclosureProps {
  /** Header text; a figure after a middle dot reads as part of the same title. */
  readonly title: string;
  /** `heading` is a section title, `attention` flags work the user must do, `muted` is the quiet options row. */
  readonly tone?: InspectorDisclosureTone | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly dataUi?: string | undefined;
  readonly children: ReactNode;
}

const disclosureTitleVariants = cva(
  'flex min-h-6 w-full items-center gap-1.5 rounded-md text-left text-ui-xs focus-visible:ring-3 focus-visible:ring-ring/40 focus-visible:outline-none touch-or-compact:min-h-11',
  {
    variants: {
      tone: {
        heading: 'font-semibold text-foreground',
        attention: 'font-semibold text-warning',
        muted: 'font-medium text-muted-foreground hover:text-foreground',
      },
    },
    defaultVariants: { tone: 'heading' },
  },
);

/**
 * One collapsible Chat details section: a chevron header over its body. The
 * caret sits right after the title, as in the design, so the header reads as
 * a label rather than a row to scan.
 */
export function InspectorDisclosure({
  title,
  tone = 'heading',
  defaultOpen = true,
  dataUi,
  children,
}: InspectorDisclosureProps) {
  const muted = tone === 'muted';
  return (
    <Collapsible
      defaultOpen={defaultOpen}
      className="group/disclosure"
      data-slot="inspector-disclosure"
      data-ui={dataUi}
    >
      <CollapsibleTrigger className={disclosureTitleVariants({ tone })}>
        <span className="min-w-0 truncate">{title}</span>
        {muted ? (
          <CaretRight
            size={12}
            className="shrink-0 transition-transform group-data-[state=open]/disclosure:rotate-90"
            aria-hidden="true"
          />
        ) : (
          <CaretDown
            size={12}
            className="shrink-0 text-muted-foreground transition-transform group-data-[state=closed]/disclosure:-rotate-90"
            aria-hidden="true"
          />
        )}
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-3 pt-2.5">{children}</CollapsibleContent>
    </Collapsible>
  );
}
