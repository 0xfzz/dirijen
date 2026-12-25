import {
  AnimatedCollapsibleContent,
  Badge,
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
  LiveAppear,
  ScrollArea,
  ScrollBar,
  Separator,
  Skeleton,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@dirijen/web-sdk/ui';
import { CaretRight } from '@phosphor-icons/react';
import { useState } from 'react';
import { GallerySection } from './shared.tsx';

export function DisclosureLayoutSection() {
  const [tabVal, setTabVal] = useState('first');
  return (
    <GallerySection
      id="disclosure-layout"
      title="Tabs, Collapsible, Separator, ScrollArea & Skeleton"
      description="tabs.tsx, collapsible.tsx (default & subtle), separator.tsx (horizontal & vertical), scroll-area.tsx, and skeleton.tsx."
    >
      <div className="flex flex-wrap items-center gap-3">
        <TabsList variant="solid" aria-label="Solid tabs preview">
          <TabsTrigger value="solid-a">Solid</TabsTrigger>
          <TabsTrigger value="solid-b" count={2}>
            Count
          </TabsTrigger>
        </TabsList>
        <TabsList variant="plain" size="sm" aria-label="Plain tabs preview">
          <TabsTrigger value="plain-a">Plain</TabsTrigger>
          <TabsTrigger value="plain-b" count={4}>
            Badge
          </TabsTrigger>
        </TabsList>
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
            <LiveAppear live appearKey="gallery-live-appear">
              <div className="text-ui-xs text-muted-foreground">
                Live arrivals fade in once; history and virtual remounts stay static.
              </div>
            </LiveAppear>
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
        </TabsContent>
      </Tabs>
    </GallerySection>
  );
}
