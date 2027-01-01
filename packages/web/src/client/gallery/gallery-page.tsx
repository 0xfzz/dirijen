import { APP_NAME } from '@dirijen/web-sdk';
import { Kbd, SearchInput, Tabs, TabsContent, TabsList, TabsTrigger } from '@dirijen/web-sdk/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { browserPageDom, type PageDomPort } from '../lib/page-dom.ts';
import { modKeyLabel } from '../lib/platform.ts';
import { StandalonePageTemplate } from '../templates/index.ts';
import { ThemeControl } from '../theme/theme-control.tsx';
import { createKeyboardPort, type KeyboardPort } from '../thread/keyboard-port.ts';
import { GALLERY_SECTIONS, type GallerySectionId } from './gallery-sections.tsx';

export {
  GALLERY_COMPONENT_FILES,
  GALLERY_PRIMITIVE_FILES,
  GALLERY_SECTIONS,
  GALLERY_WORKSPACE_SECTIONS,
} from './gallery-sections.tsx';

export function GalleryPage({
  onBack,
  keyboard,
  dom = browserPageDom,
}: {
  readonly onBack: () => void;
  readonly keyboard?: KeyboardPort | undefined;
  readonly dom?: PageDomPort | undefined;
}) {
  const [tab, setTab] = useState<GallerySectionId>('all');
  const [filter, setFilter] = useState('');
  // A ref, not `document.getElementById`: the gallery owns this input, so it should
  // never depend on a global lookup that silently returns null when it re-renders.
  const filterRef = useRef<HTMLInputElement | null>(null);
  // The catalogue is the scroll container, not the window, so reset that element.
  const scrollerRef = useRef<HTMLDivElement | null>(null);

  // Child effects run before this one, so a sample that scrolls itself into view on
  // mount (the inspector's tab strip) cannot leave the gallery opened mid-page.
  useEffect(() => {
    if (scrollerRef.current !== null) scrollerRef.current.scrollTop = 0;
  }, []);

  useEffect(() => {
    dom.setDocumentTitle(`UI Component Gallery · ${APP_NAME}`);
    return () => {
      dom.setDocumentTitle(APP_NAME);
    };
  }, [dom]);

  useEffect(() => {
    const keyboardPort = keyboard ?? createKeyboardPort();
    return keyboardPort.bindKeydown((event) => {
      const target = event.target as HTMLElement | null;
      const editable =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable === true;
      const modifier = event.metaKey || event.ctrlKey;

      const input = filterRef.current;
      if (modifier && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        input?.focus();
        input?.select();
        return;
      }
      if (event.key === '/' && !editable) {
        event.preventDefault();
        input?.focus();
        return;
      }
      if (event.key === 'Escape' && input !== null && dom.isActiveElement(input)) {
        event.preventDefault();
        if (filter !== '') setFilter('');
        else input.blur();
      }
    });
  }, [filter, keyboard, dom]);

  const matches = useMemo(() => {
    const query = filter.trim().toLowerCase();
    return (keywords: string) => query === '' || keywords.toLowerCase().includes(query);
  }, [filter]);

  const clearFilter = (): void => setFilter('');

  return (
    <StandalonePageTemplate
      slot="ui-gallery"
      title="UI Component Gallery"
      onBack={onBack}
      backLabel="Back to workspace"
      backShortLabel="Back"
      layout="workbench"
      maxWidth="5xl"
      mainId="gallery-main"
      skipLabel="Skip to gallery content"
      actions={
        <>
          <SearchInput
            id="gallery-filter"
            ref={filterRef}
            aria-label="Filter gallery"
            value={filter}
            onValueChange={setFilter}
            placeholder="Filter components…"
            clearLabel="Clear gallery filter"
            surface="control"
            size="sm"
            wrapperClassName="min-w-0 flex-1 compact:w-52 compact:flex-none"
            trailingHint={<Kbd className="touch-or-compact:hidden">{`${modKeyLabel()}K`}</Kbd>}
          />
          <ThemeControl labelClassName="type-control-compact" triggerClassName="h-11 min-w-11 px-2" />
        </>
      }
    >
      {/* The catalogue scrolls inside the page frame, not as one very tall document. */}
      <div ref={scrollerRef} className="min-h-0 flex-1 overflow-y-auto">
        <Tabs
          value={tab}
          onValueChange={(next) => setTab(next as GallerySectionId)}
          className="mx-auto w-full max-w-5xl px-3 py-4 sm:px-4 sm:py-6"
        >
          <TabsList className="w-full flex-nowrap justify-start overflow-x-auto scrollbar-none scroll-fade-r compact:w-auto">
            {GALLERY_SECTIONS.map((section) => (
              <TabsTrigger key={section.id} value={section.id}>
                {section.label}
              </TabsTrigger>
            ))}
          </TabsList>

          {GALLERY_SECTIONS.map((section) => (
            <TabsContent key={section.id} value={section.id} className={section.contentClassName}>
              {section.render({ matches, query: filter, onClearFilter: clearFilter })}
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </StandalonePageTemplate>
  );
}
