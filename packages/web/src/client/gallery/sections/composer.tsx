import type { Message } from '@dirijen/web-sdk';
import { Badge, Button } from '@dirijen/web-sdk/ui';
import { useState } from 'react';
import { AutocompletePopover } from '../../composer/autocomplete-popover.tsx';
import { createSlashCommandProvider } from '../../composer/completion-providers.tsx';
import { Composer } from '../../composer/composer.tsx';
import { ComposerReferencesBar } from '../../composer/composer-toolbar.tsx';
import { PastPromptsDialog } from '../../composer/past-prompts-popover.tsx';
import { ContextMeter } from '../../thread/controls/context-meter.tsx';
import { EffortPill } from '../../thread/new-session/effort-pill.tsx';
import {
  GALLERY_ADAPTER_INFO,
  GALLERY_MESSAGES,
  GALLERY_SESSION,
  GALLERY_SESSION_ID,
} from '../gallery-fixtures.ts';
import { GallerySection } from '../gallery-primitives.tsx';
import { client, GalleryViewportFrame, noAnswer, REFERENCES } from '../gallery-workspace-shared.tsx';

const OLD_MODEL_USAGE_MESSAGE: Message = {
  id: 'gallery-old-model-usage',
  sessionId: GALLERY_SESSION_ID,
  seq: 1,
  at: 1,
  role: 'assistant',
  model: 'old-200k-model',
  blocks: [{ type: 'usage', contextTokens: 44_000, contextWindow: 200_000 }],
};

const STREAMING_MESSAGE: Message = {
  id: 'gallery-streaming',
  sessionId: GALLERY_SESSION_ID,
  seq: 2,
  at: 2,
  role: 'assistant',
  model: 'new-1m-model',
  blocks: [{ type: 'text', text: 'Streaming the next reply…' }],
};

export function ComposerSection() {
  const [busy, setBusy] = useState(false);
  const [pastPromptsOpen, setPastPromptsOpen] = useState(false);
  const [effortOpen, setEffortOpen] = useState(false);
  const [freeEffortOpen, setFreeEffortOpen] = useState(false);
  const [effort, setEffort] = useState('high');
  const [freeEffort, setFreeEffort] = useState('');
  const slashProvider = createSlashCommandProvider(GALLERY_SESSION.commands ?? []);

  return (
    <GallerySection
      id="workspace-composer"
      title="Composer & Context Meter"
      description="The production unified composer: references, slash/autocomplete, model/mode chips, context meter, and Send / Queue / Steer / Stop."
    >
      <GalleryViewportFrame>
        <div className="space-y-3">
          <Button type="button" variant="outline" size="sm" onClick={() => setBusy((value) => !value)}>
            {busy ? 'Switch to idle composer' : 'Switch to busy composer'}
          </Button>
          <Composer
            client={client}
            messages={GALLERY_MESSAGES}
            session={GALLERY_SESSION}
            sessionId={GALLERY_SESSION_ID}
            busy={busy}
            adapter={GALLERY_ADAPTER_INFO}
            topTray={<Badge variant="info-subtle">Quick prompt: /review</Badge>}
          />
          <ComposerReferencesBar references={REFERENCES} onRemove={noAnswer} />
          <div className="flex flex-wrap items-center gap-3">
            <ContextMeter
              messages={GALLERY_MESSAGES}
              busy={false}
              usage={{ contextTokens: 2_200, contextWindow: 10_000 }}
            />
            <ContextMeter
              messages={GALLERY_MESSAGES}
              busy={false}
              usage={{ contextTokens: 8_400, contextWindow: 10_000 }}
            />
            <ContextMeter
              messages={GALLERY_MESSAGES}
              busy={false}
              usage={{ contextTokens: 9_700, contextWindow: 10_000 }}
              hasIssue
            />
            <ContextMeter
              messages={GALLERY_MESSAGES}
              busy={false}
              usage={{ contextTokens: 44_000, contextWindow: 200_000 }}
            />
            <ContextMeter
              messages={GALLERY_MESSAGES}
              busy={false}
              usage={{ contextTokens: 44_978, contextWindow: 1_000_000 }}
            />
            <ContextMeter
              messages={[OLD_MODEL_USAGE_MESSAGE]}
              busy={false}
              activeModel="new-1m-model"
              usage={{ contextTokens: 45_000 }}
              windowInvalidated
            />
            <ContextMeter
              messages={[STREAMING_MESSAGE]}
              busy
              activeModel="new-1m-model"
              usage={{ contextWindow: 1_000_000 }}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 @container/thread">
            <EffortPill
              idPrefix="gallery-effort-pill"
              open={effortOpen}
              onOpenChange={setEffortOpen}
              effort={effort}
              freeEffort={freeEffort}
              levels={GALLERY_ADAPTER_INFO.effort.levels}
              supportsEffort
              onEffortChange={setEffort}
              onFreeEffortChange={setFreeEffort}
            />
            <EffortPill
              idPrefix="gallery-effort-free"
              open={freeEffortOpen}
              onOpenChange={setFreeEffortOpen}
              effort=""
              freeEffort={freeEffort}
              levels={[]}
              supportsEffort
              onEffortChange={setEffort}
              onFreeEffortChange={setFreeEffort}
            />
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" variant="ghost" size="sm" onClick={() => setPastPromptsOpen(true)}>
              Past prompts
            </Button>
          </div>
          <AutocompletePopover
            provider={slashProvider}
            items={GALLERY_SESSION.commands ?? []}
            activeIndex={0}
            loading={false}
            onHoverIndex={noAnswer}
            onSelect={noAnswer}
          />
          <PastPromptsDialog
            open={pastPromptsOpen}
            onOpenChange={setPastPromptsOpen}
            client={client}
            session={GALLERY_SESSION}
            onSelectPrompt={noAnswer}
          />
        </div>
      </GalleryViewportFrame>
    </GallerySection>
  );
}
