import { ChoiceChipGroup } from '@dirijen/web-sdk/ui';
import { VIEWPORT_PRESETS } from './shared.ts';

export interface BrowserViewportBarProps {
  readonly running: boolean;
  readonly viewportPreset: string;
  readonly currentViewport: { readonly width: number; readonly height: number };
  readonly onApplyPreset: (presetId: string) => void;
}

/** Page-only viewport chips; `custom` is shown as a read-only chip for sizes set outside the presets. */
export function BrowserViewportBar({
  running,
  viewportPreset,
  currentViewport,
  onApplyPreset,
}: BrowserViewportBarProps) {
  const items = [
    ...VIEWPORT_PRESETS.map((preset) => ({ id: preset.id, label: preset.label })),
    ...(viewportPreset === 'custom'
      ? [{ id: 'custom', label: `Custom · ${currentViewport.width} × ${currentViewport.height}` }]
      : []),
  ];

  return (
    <div
      data-slot="browser-viewport-bar"
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border-subtle bg-surface-subtle px-4 py-1.5"
    >
      <span className="type-caption font-semibold text-muted-foreground">Viewport</span>
      <ChoiceChipGroup
        aria-label="Viewport size"
        items={items}
        selectedId={viewportPreset}
        disabled={!running}
        density="default"
        tone="outline"
        className="w-auto justify-end"
        onSelect={(presetId) => {
          if (presetId !== 'custom') onApplyPreset(presetId);
        }}
      />
    </div>
  );
}
