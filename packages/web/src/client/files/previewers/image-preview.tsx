import { ArrowsInSimple, ArrowsOutSimple, FileImage, SpinnerGap } from '@phosphor-icons/react';
import { useState } from 'react';
import { EmptyState } from '@/components/empty-state.tsx';
import { Button } from '@/components/ui/button.tsx';
import { cn } from '@/lib/utils.ts';

export function ImagePreview({ url, name }: { url: string; name: string }) {
  const [errored, setErrored] = useState(false);
  const [loading, setLoading] = useState(true);
  const [actualSize, setActualSize] = useState(false);

  if (errored) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <EmptyState
          size="compact"
          surface="card"
          icon={<FileImage size={20} aria-hidden="true" />}
          title="Image could not be displayed"
          hint="Use Download above to open the file directly."
        />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden bg-muted/20">
      <div className="flex shrink-0 items-center justify-end gap-1.5 border-b border-border/60 bg-muted/30 px-3 py-1">
        <Button
          type="button"
          variant={actualSize ? 'secondary' : 'ghost'}
          size="xs"
          onClick={() => setActualSize((prev) => !prev)}
          className="gap-1"
        >
          {actualSize ? (
            <ArrowsInSimple size={12} aria-hidden="true" />
          ) : (
            <ArrowsOutSimple size={12} aria-hidden="true" />
          )}
          <span>{actualSize ? 'Fit to view' : 'Actual size'}</span>
        </Button>
      </div>
      <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-auto p-4">
        {loading ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <SpinnerGap size={20} className="animate-spin text-muted-foreground" aria-hidden="true" />
          </div>
        ) : null}
        <img
          src={url}
          alt={name}
          onLoad={() => setLoading(false)}
          onError={() => {
            setLoading(false);
            setErrored(true);
          }}
          className={cn(
            'rounded-lg border border-border/70 bg-background shadow-card',
            loading ? 'invisible' : '',
            actualSize ? 'max-w-none' : 'max-h-full max-w-full object-contain',
          )}
        />
      </div>
    </div>
  );
}
