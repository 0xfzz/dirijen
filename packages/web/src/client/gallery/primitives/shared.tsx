import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  EmptyState,
  type SchemaSettingEntry,
} from '@dirijen/web-sdk/ui';
import type { ReactNode } from 'react';

/** A small schema fixture so the shared settings form has something real to render. */
export const GALLERY_SCHEMA_FORM_ENTRIES: SchemaSettingEntry[] = [
  ['binary', { type: 'string', title: 'Executable path', description: 'When the harness is not on PATH.' }],
  ['extraArgs', { type: 'array', items: { type: 'string' }, title: 'Additional arguments' }],
  ['timeoutMs', { type: 'integer', title: 'Turn timeout (ms)', default: 60000 }],
  ['stream', { type: 'boolean', title: 'Stream partial output', default: true }],
  ['mode', { type: 'string', title: 'Default mode', enum: ['ask', 'auto', 'plan'] }],
];

export function GallerySection({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <Card id={id} data-gallery-section={id}>
      <CardHeader className="border-b border-border pb-3">
        <h2 className="type-page-title text-card-foreground">{title}</h2>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 pt-4">{children}</CardContent>
    </Card>
  );
}

export function GalleryEmptyState({
  query,
  onClear,
  hint = 'Nothing in this gallery tab matches this filter.',
}: {
  readonly query: string;
  readonly onClear?: (() => void) | undefined;
  readonly hint?: string | undefined;
}) {
  return (
    <EmptyState
      variant="list"
      title={`No matches for "${query}"`}
      hint={hint}
      action={
        onClear === undefined ? undefined : (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={onClear}
            className="min-h-8 px-2 text-muted-foreground touch-or-compact:min-h-10"
          >
            Clear search
          </Button>
        )
      }
    />
  );
}
