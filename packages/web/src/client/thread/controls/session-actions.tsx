import { Archive, Broom, GitBranch, PencilSimple, Tray } from '@phosphor-icons/react';
import { useState } from 'react';
import { Button } from '@/components/ui/button.tsx';
import { useAction } from './action.ts';
import { availability, firstReason, idleAvailability } from './capability.ts';
import type { ControlProps } from './control-props.ts';
import { GatedButton } from './control-section.tsx';
import { NoteLine, RefusalNotice } from './refusal.tsx';
import { RenameDialog } from './rename-dialog.tsx';

/**
 * The conversation-level actions: rename, fork, compact, archive.
 *
 * Every one a harness can refuse is a `GatedButton`: when the adapter does not
 * declare the capability the button stays on screen, disabled, with the reason
 * spelled out. Archive is not capability-gated at all — it is our own
 * bookkeeping — so it is never disabled.
 */
export function SessionActions({ client, session, adapter }: ControlProps) {
  const idle = idleAvailability(session.state);
  const action = useAction();
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameNote, setRenameNote] = useState<string | null>(null);

  const forkGate = availability(adapter, 'fork');
  // A fork branches a conversation that EXISTS: core refuses a session with no
  // native id and says exactly that. Saying it before the click is the same fact
  // earlier, taken from `session.nativeId`, not guessed.
  const forkReason =
    forkGate.reason ??
    (session.nativeId === null
      ? 'This session has no native id yet. Run one turn first — a fork branches a conversation that exists.'
      : null);

  const compactReason = firstReason(availability(adapter, 'compact'), idle);

  const fork = (): void => {
    action.run(async () => {
      const created = await client.fork(session.id, {});
      return `Forked into ${created.id} — it appears in the conversation list as its own session.`;
    });
  };

  const compact = (): void => {
    action.run(async () => {
      await client.compact(session.id);
      return 'Compaction requested — its progress arrives as compaction events.';
    });
  };

  const archived = session.archived === true;
  const archive = (): void => {
    action.run(async () => {
      await client.archive(session.id, { archived: !archived });
      return archived
        ? 'Restored — it is back in the live list.'
        : 'Archived — it is hidden from the live list, and its history is kept.';
    });
  };

  return (
    <div className="space-y-2">
      <span className="text-ui-sm font-medium text-foreground">Conversation</span>

      <div className="text-ui-2xs text-muted-foreground">
        Title: <span className="text-foreground">{session.title ?? 'untitled'}</span>
        {session.titleSource === undefined ? null : ` · chosen by ${session.titleSource}`}
      </div>

      <div className="flex flex-wrap items-start gap-2">
        <Button type="button" variant="outline" size="sm" onClick={() => setRenameOpen(true)}>
          <PencilSimple size={14} aria-hidden="true" />
          Rename…
        </Button>

        <GatedButton type="button" variant="outline" size="sm" reason={forkReason} onClick={fork}>
          <GitBranch size={14} aria-hidden="true" />
          Fork
        </GatedButton>

        <GatedButton type="button" variant="outline" size="sm" reason={compactReason} onClick={compact}>
          <Broom size={14} aria-hidden="true" />
          Compact
        </GatedButton>

        <Button type="button" variant="outline" size="sm" onClick={archive}>
          {archived ? <Tray size={14} aria-hidden="true" /> : <Archive size={14} aria-hidden="true" />}
          {archived ? 'Restore' : 'Archive'}
        </Button>
      </div>

      {session.forkFrom === null ? null : (
        <p className="text-ui-2xs text-muted-foreground">
          Branched from <span className="font-mono">{session.forkFrom}</span> — this session takes that
          lineage over once its first turn runs.
        </p>
      )}

      <RefusalNotice refusal={action.refusal} />
      <NoteLine note={action.note} />
      <NoteLine note={renameNote} />

      <RenameDialog
        client={client}
        session={session}
        open={renameOpen}
        onOpenChange={setRenameOpen}
        onRenamed={(title) => setRenameNote(`Renamed to “${title}”.`)}
      />
    </div>
  );
}
