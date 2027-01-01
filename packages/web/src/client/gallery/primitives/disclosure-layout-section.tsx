import {
  AnimatedCollapsibleContent,
  Badge,
  Button,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  LiveAppear,
  LoadingState,
  PanelHeaderBar,
  ScrollArea,
  ScrollBar,
  Separator,
  Skeleton,
  Spinner,
  StatusGlyph,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@dirijen/web-sdk/ui';
import { CaretRight, Sparkle, TerminalWindow } from '@phosphor-icons/react';
import { useState } from 'react';
import { GallerySection } from './shared.tsx';

export function DisclosureLayoutSection() {
  const [tabVal, setTabVal] = useState('first');
  const [motionReplay, setMotionReplay] = useState(0);
  const [motionActive, setMotionActive] = useState(true);
  return (
    <GallerySection
      id="disclosure-layout"
      title="Tabs, Collapsible, Separator, ScrollArea & loading states"
      description="tabs.tsx, collapsible.tsx (default & subtle), separator.tsx (horizontal & vertical), scroll-area.tsx, skeleton.tsx, spinner.tsx, loading-state.tsx, and panel-header-bar.tsx."
    >
      <div className="flex flex-wrap items-start gap-3">
        <Tabs defaultValue="solid-a">
          <TabsList variant="solid" aria-label="Solid tabs preview">
            <TabsTrigger value="solid-a">Solid</TabsTrigger>
            <TabsTrigger value="solid-b" count={2}>
              Count
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <Tabs defaultValue="plain-a">
          <TabsList variant="plain" size="sm" aria-label="Plain tabs preview">
            <TabsTrigger value="plain-a">Plain</TabsTrigger>
            <TabsTrigger value="plain-b" count={4}>
              Badge
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="w-40 rounded-lg bg-sidebar p-1">
          <Tabs defaultValue="rail-a">
            <TabsList variant="rail" aria-label="Rail tabs preview" className="max-h-28">
              <TabsTrigger value="rail-a">Inbox</TabsTrigger>
              <TabsTrigger value="rail-b" count={3}>
                Threads
              </TabsTrigger>
              <TabsTrigger value="rail-c">Plugins</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>
      </div>
      <Tabs value={tabVal} onValueChange={setTabVal}>
        <TabsList variant="line">
          <TabsTrigger value="first">Overview</TabsTrigger>
          <TabsTrigger value="second">ScrollArea</TabsTrigger>
          <TabsTrigger value="third">Skeletons</TabsTrigger>
        </TabsList>
        <TabsContent value="first" className="rounded-lg border border-border p-3 text-ui-sm">
          <div className="space-y-2">
            <Collapsible defaultOpen>
              <CollapsibleTrigger className="group/c flex items-center gap-1.5 text-ui-sm font-medium">
                <CaretRight
                  size={12}
                  className="transition-transform group-data-[state=open]/c:rotate-90"
                  aria-hidden="true"
                />
                <span>Default Collapsible</span>
              </CollapsibleTrigger>
              <CollapsibleContent className="pt-1.5 pl-4 text-ui-xs text-muted-foreground">
                Accessible disclosure replacing raw details/summary elements.
              </CollapsibleContent>
            </Collapsible>
            <Separator />
            <Collapsible>
              <CollapsibleTrigger variant="subtle" className="inline-flex items-center gap-1">
                <CaretRight size={11} aria-hidden="true" />
                <span>Subtle variant trigger</span>
              </CollapsibleTrigger>
              <CollapsibleContent className="text-ui-xs text-muted-foreground">
                Secondary disclosure payload body.
              </CollapsibleContent>
            </Collapsible>
            <Collapsible>
              <CollapsibleTrigger className="group/c flex items-center gap-1.5 text-ui-sm font-medium">
                <CaretRight
                  size={12}
                  className="transition-transform group-data-[state=open]/c:rotate-90"
                  aria-hidden="true"
                />
                <span>Animated disclosure</span>
              </CollapsibleTrigger>
              <AnimatedCollapsibleContent>
                <div className="pt-1.5 pl-4 text-ui-xs text-muted-foreground">
                  Token-timed open/close without animating initial-open mounts.
                </div>
              </AnimatedCollapsibleContent>
            </Collapsible>
            <Collapsible>
              <CollapsibleTrigger variant="row">
                <CaretRight size={12} aria-hidden="true" />
                <span>Row variant trigger</span>
              </CollapsibleTrigger>
              <CollapsibleContent className="pt-1.5 pl-6 text-ui-xs text-muted-foreground">
                Full-width disclosure row for list-like headers.
              </CollapsibleContent>
            </Collapsible>
            <div className="space-y-2 text-ui-xs text-muted-foreground">
              <p>Separator tones: default, subtle, sidebar</p>
              <Separator />
              <Separator tone="subtle" />
              <Separator tone="sidebar" />
            </div>
            <LiveAppear live appearKey="gallery-live-appear">
              <div className="type-caption text-muted-foreground">
                Live arrivals fade in once; history and virtual remounts stay static.
              </div>
            </LiveAppear>
            <Separator />
            <div data-slot="gallery-transcript-motion" className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="type-label text-foreground">Transcript motion preview</span>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => setMotionActive((prev) => !prev)}
                  >
                    {motionActive ? 'Settle' : 'Activate'}
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="secondary"
                    onClick={() => {
                      setMotionActive(true);
                      setMotionReplay((n) => n + 1);
                    }}
                  >
                    Replay
                  </Button>
                </div>
              </div>
              <LiveAppear
                key={`motion-demo-${motionReplay}`}
                live
                appearKey={`gallery-motion-thinking-${motionReplay}`}
              >
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 type-body-secondary text-muted-foreground">
                    <Sparkle
                      size={13}
                      className={motionActive ? 'ui-thinking-breathe text-foreground' : 'opacity-75'}
                      aria-hidden="true"
                    />
                    <span className={motionActive ? 'ui-text-shimmer' : 'ui-status-swap'}>
                      {motionActive ? 'Thinking…' : 'Thought'}
                    </span>
                  </div>
                  {motionActive ? (
                    <div className="ml-2 border-l border-border pl-3">
                      <p className="type-body-secondary line-clamp-3 text-muted-foreground ui-thinking-preview-mask">
                        Checking motion timing tokens and verifying smooth fade-in arrival for tool cards and
                        streaming paragraphs across light and dark themes.
                      </p>
                    </div>
                  ) : null}
                  <div className="flex items-center gap-2 rounded-xl border border-border-subtle bg-card px-3 py-2">
                    <StatusGlyph tone={motionActive ? 'info' : 'success'} pulse={motionActive} />
                    <TerminalWindow size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span
                      className={
                        motionActive ? 'type-caption ui-text-shimmer' : 'type-caption text-foreground'
                      }
                    >
                      {motionActive ? 'Running command' : 'Ran command'}
                    </span>
                    <span className="truncate type-code text-muted-foreground">bun test</span>
                  </div>
                  <LiveAppear live variant="stream" appearKey={`gallery-motion-stream-${motionReplay}`}>
                    <p className="type-body text-foreground">
                      Streaming prose blocks fade softly upward as each new paragraph arrives.
                    </p>
                  </LiveAppear>
                </div>
              </LiveAppear>
            </div>
          </div>
        </TabsContent>
        <TabsContent value="second">
          <ScrollArea className="h-28 rounded-lg border border-border p-3">
            <div className="w-115 space-y-1 text-ui-xs text-muted-foreground">
              {['#1', '#2', '#3', '#4', '#5', '#6', '#7', '#8'].map((rowLabel) => (
                <div key={rowLabel} className="flex items-center gap-2">
                  <Badge variant="outline" size="sm">
                    {rowLabel}
                  </Badge>
                  <span>Styled horizontal and vertical ScrollArea viewport content.</span>
                </div>
              ))}
            </div>
            <ScrollBar orientation="horizontal" />
          </ScrollArea>
        </TabsContent>
        <TabsContent value="third">
          <div className="space-y-2 rounded-lg border border-border p-3">
            <div className="flex items-center gap-3">
              <Skeleton className="size-8 rounded-full" />
              <div className="flex-1 space-y-1.5">
                <Skeleton className="h-3.5 w-1/3" />
                <Skeleton className="h-3 w-2/3" />
              </div>
            </div>
            <div className="type-caption flex h-5 items-center gap-2 pt-1 text-muted-foreground">
              <span>Left item</span>
              <Separator orientation="vertical" />
              <span>Right item</span>
            </div>
          </div>
          <div className="mt-3 overflow-hidden rounded-lg border border-border">
            <PanelHeaderBar justify="between">
              <span className="type-caption text-muted-foreground">PanelHeaderBar</span>
              <Spinner size={14} tone="muted" label="Refreshing" />
            </PanelHeaderBar>
            <LoadingState label="Loading pane…" />
            <LoadingState label="Loading list…" size="list" />
          </div>
        </TabsContent>
      </Tabs>
    </GallerySection>
  );
}
