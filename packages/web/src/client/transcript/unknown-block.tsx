import { Warning } from '@phosphor-icons/react';
import { Alert, AlertDescription } from '@/components/ui/alert.tsx';
import { stringifyUnknown } from './data.ts';

/**
 * An unknown block is **shown as data, never dropped** (PLAN §11, FR-6).
 *
 * `Block` is a closed union today, but the wire is untrusted and a newer server
 * may publish a variant this build has never heard of. Rendering it as labelled
 * JSON keeps the transcript faithful — the user sees that something arrived —
 * and keeps the thread from crashing. The JSON is a React text node.
 */
export function UnknownBlockView({ block }: { block: unknown }) {
  const record: Record<string, unknown> =
    typeof block === 'object' && block !== null ? (block as Record<string, unknown>) : {};
  const type = typeof record['type'] === 'string' ? record['type'] : 'unknown';
  return (
    <Alert data-block="unknown" data-block-type={type} variant="warning">
      <Warning size={16} aria-hidden="true" />
      <AlertDescription>
        <div className="text-ui-sm font-medium">Unrecognised block: {type}</div>
        <pre className="mt-2 max-h-64 overflow-auto rounded-md border border-border/60 bg-muted/40 p-2 font-mono text-ui-xs leading-relaxed whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
          {stringifyUnknown(block)}
        </pre>
      </AlertDescription>
    </Alert>
  );
}
