import { Badge, Button } from '@dirijen/web-sdk/ui';
import { useState } from 'react';
import { AutocompletePopover } from '../../composer/autocomplete-popover.tsx';
import { createSlashCommandProvider } from '../../composer/completion-providers.tsx';
import { Composer } from '../../composer/composer.tsx';
import { ComposerReferencesBar } from '../../composer/composer-toolbar.tsx';
import { PastPromptsDialog } from '../../composer/past-prompts-popover.tsx';
import { ContextMeter } from '../../thread/controls/context-meter.tsx';
import {
  GALLERY_ADAPTER_INFO,
  GALLERY_MESSAGES,
  GALLERY_SESSION,
  GALLERY_SESSION_ID,
} from '../gallery-fixtures.ts';
import { GallerySection } from '../gallery-primitives.tsx';
import { client, GalleryViewportFrame, noAnswer, REFERENCES } from '../gallery-workspace-shared.tsx';

export function ComposerSection() {
  const [busy, setBusy] = useState(false);
  const [pastPromptsOpen, setPastPromptsOpen] = useState(false);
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
