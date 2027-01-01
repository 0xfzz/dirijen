/**
 * Full-page and overlay surfaces. Anything that takes focus when it mounts sits
 * behind a button, so opening this tab never moves the page.
 */
import { Button } from '@dirijen/web-sdk/ui';
import { MagnifyingGlass } from '@phosphor-icons/react';
import { useState } from 'react';
import { LoginScreen } from '../../auth/login-screen.tsx';
import { CommandPalette } from '../../command-palette/command-palette.tsx';
import { MobileListingState } from '../../files/mobile-file-rows.tsx';
import { CsvPreview } from '../../files/previewers/csv-preview.tsx';
import { MarkdownPreview } from '../../files/previewers/markdown-preview.tsx';
import { UnsupportedPreview } from '../../files/previewers/unsupported-preview.tsx';
import { PluginInstallDialog } from '../../plugins/plugin-install-card.tsx';
import { GallerySection } from '../gallery-primitives.tsx';
import { client, noAnswer } from '../gallery-workspace-shared.tsx';

const PALETTE_ITEMS = [
  { id: 'gallery.new', label: 'New chat', category: 'Chat', onSelect: noAnswer },
  {
    id: 'gallery.search',
    label: 'Search chats',
    category: 'Navigation',
    icon: <MagnifyingGlass size={15} aria-hidden="true" />,
    onSelect: noAnswer,
  },
];

const LISTING_KINDS = ['loading', 'error', 'empty-root', 'empty-folder'] as const;

export function PagesSection() {
  const [overlay, setOverlay] = useState<'login' | 'palette' | 'install' | null>(null);
  const [installPath, setInstallPath] = useState('');
  const close = (): void => setOverlay(null);

  return (
    <GallerySection
      id="workspace-pages"
      title="Pages, overlays and file previewers"
      description="Sign-in, command palette, plugin install, phone listing states and the built-in previewers."
    >
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" responsiveTouch onClick={() => setOverlay('login')}>
          Show sign-in screen
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          responsiveTouch
          onClick={() => setOverlay('palette')}
        >
          Open command palette
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          responsiveTouch
          onClick={() => setOverlay('install')}
        >
          Install a plugin…
        </Button>
      </div>
      {overlay === 'login' ? (
        <div className="h-120 overflow-auto rounded-xl border border-border">
          <LoginScreen authApi={client} onAuthenticated={close} />
        </div>
      ) : null}
      <CommandPalette open={overlay === 'palette'} onOpenChange={close} items={PALETTE_ITEMS} />
      <PluginInstallDialog
        open={overlay === 'install'}
        onOpenChange={close}
        installPath={installPath}
        installError={null}
        overwriteInstall={false}
        preview={null}
        installing={false}
        onInstallPathChange={setInstallPath}
        onInstallBlur={noAnswer}
        onOverwriteChange={noAnswer}
        onRunInstall={async () => noAnswer()}
        onClose={close}
      />

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {LISTING_KINDS.map((kind) => (
          <div key={kind} className="rounded-xl border border-border bg-card p-3">
            <MobileListingState kind={kind} onRetry={noAnswer} onShowHidden={noAnswer} hiddenShown={false} />
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <div className="flex h-80 min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card">
          <MarkdownPreview
            text={'# Release notes\n\nSynthetic preview with `inline code`.'}
            filename="notes.md"
            mentionLabel="notes.md"
          />
        </div>
        <div className="flex h-80 min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card">
          <CsvPreview
            text={'name,state\nbuild,passed\ndocs,queued'}
            filename="jobs.csv"
            mentionLabel="jobs.csv"
          />
        </div>
        <div className="flex h-80 min-w-0 flex-col overflow-hidden rounded-xl border border-border bg-card">
          <UnsupportedPreview
            file={{ path: 'dist/app.bin', name: 'app.bin', fileKind: 'binary', size: 48_000 }}
            downloadUrl="/gallery/app.bin"
            mentionLabel="app.bin"
          />
        </div>
      </div>
    </GallerySection>
  );
}
