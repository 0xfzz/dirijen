import { Badge, Card, CardContent } from '@dirijen/web-sdk/ui';
import { HarnessBadge, HarnessGlyph } from '../../lib/harness-meta.tsx';
import { GallerySection } from '../gallery-primitives.tsx';

export function HarnessMarksSection() {
  return (
    <GallerySection
      id="foundations-harness-marks"
      title="Harness Brand Marks"
      description="One registry of real brand SVGs and resolved labels, shared by session rows, inspector, model chips and this gallery."
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'agent'].map((id) => (
          <Card key={id} className="min-w-0 overflow-hidden">
            <CardContent className="flex min-w-0 flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <HarnessGlyph adapterId={id} size={22} />
                {[13, 16, 22].map((size) => (
                  <HarnessBadge
                    key={size}
                    adapterId={id}
                    size={size === 22 ? 'md' : 'sm'}
                    showId={size === 22}
                  />
                ))}
              </div>
              <Badge variant="outline" className="self-start sm:self-auto">
                {id}
              </Badge>
            </CardContent>
          </Card>
        ))}
      </div>
    </GallerySection>
  );
}
