/** How an agent is drawn everywhere: its harness tool icon, or a plain person before one is assigned. */
import { UserCircle } from '@phosphor-icons/react';
import { HarnessGlyph } from '../lib/harness-meta.tsx';

export function AgentIcon({
  adapterId,
  size = 16,
}: {
  readonly adapterId?: string | null | undefined;
  readonly size?: number | undefined;
}) {
  if (adapterId === null || adapterId === undefined) {
    return <UserCircle size={size} aria-hidden="true" className="shrink-0 text-muted-foreground" />;
  }
  return <HarnessGlyph adapterId={adapterId} size={size} className="shrink-0" />;
}
