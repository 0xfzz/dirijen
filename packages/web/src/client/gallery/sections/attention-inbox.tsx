import type { InboxRow } from '../../attention/inbox/inbox-rows.ts';
import { AttentionInboxView } from '../../attention/inbox/inbox-view.tsx';
import type { NotificationStatus } from '../../attention/inbox/use-attention-notifications.ts';
import { GallerySection } from '../gallery-primitives.tsx';
import { noAnswer, requestOf } from '../gallery-workspace-shared.tsx';

const NOW = 1_700_000_000_000;

const ROWS: readonly InboxRow[] = [
  {
    ask: { ...requestOf('permission'), createdAt: NOW - 3_600_000 },
    agent: 'reviewer',
    origin: 'Run of Release checklist',
  },
  { ask: { ...requestOf('question'), createdAt: NOW - 240_000 }, agent: 'Fix the login form', origin: 'web' },
  { ask: { ...requestOf('plan'), createdAt: NOW }, agent: 'Untitled conversation', origin: undefined },
];

const STATES: readonly {
  readonly caption: string;
  readonly rows: readonly InboxRow[];
  readonly notifications: NotificationStatus;
}[] = [
  { caption: 'Three waiting asks · notifications off', rows: ROWS, notifications: 'off' },
  { caption: 'Empty inbox · notifications on', rows: [], notifications: 'on' },
  { caption: 'Empty inbox · notifications blocked by the browser', rows: [], notifications: 'blocked' },
  { caption: 'Empty inbox · notifications unsupported', rows: [], notifications: 'unsupported' },
];

export function AttentionInboxGallerySection() {
  return (
    <GallerySection
      id="composed-attention-inbox"
      title="Needs you inbox"
      description="Every waiting agent, longest first, with the notification opt-in in each state."
    >
      <div className="grid gap-3 lg:grid-cols-2">
        {STATES.map((state) => (
          <div key={`${state.notifications}:${state.rows.length}`} className="space-y-1.5">
            <p className="type-caption text-muted-foreground">{state.caption}</p>
            <div className="rounded-lg border border-border bg-sidebar text-sidebar-foreground">
              <AttentionInboxView
                rows={state.rows}
                now={NOW}
                onOpen={noAnswer}
                onJumpNext={noAnswer}
                notifications={state.notifications}
                onToggleNotifications={noAnswer}
              />
            </div>
          </div>
        ))}
      </div>
    </GallerySection>
  );
}
