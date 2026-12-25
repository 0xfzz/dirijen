import { Input, Kbd, Label, Select, SelectItem, Textarea } from '@dirijen/web-sdk/ui';
import { useState } from 'react';
import { GallerySection } from './shared.tsx';

export function FormInputsSection() {
  const [selectVal, setSelectVal] = useState('alpha-model-1');
  return (
    <GallerySection
      id="form-inputs"
      title="Input, Textarea, Select & Label"
      description="input.tsx (default, bare, xs/sm/default sizes), textarea.tsx (default, mono, bare), select.tsx, and label.tsx."
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="gallery-input-default">Default Input</Label>
          <Input id="gallery-input-default" placeholder="Type text…" defaultValue="Refactor UI primitives" />
          <Label htmlFor="gallery-input-invalid">Invalid Input</Label>
          <Input id="gallery-input-invalid" aria-invalid="true" defaultValue="invalid value" />
          <div className="rounded-lg border border-border px-3">
            <Input variant="bare" aria-label="Bare input" placeholder="Borderless bare variant…" />
          </div>
          <Input size="sm" aria-label="Small input" placeholder="size=sm" />
          <Input size="xs" aria-label="Extra small input" placeholder="size=xs" />
          <Input disabled aria-label="Disabled input" value="Disabled input" readOnly />
          <div className="flex items-center gap-1.5 pt-1 text-ui-xs text-muted-foreground">
            <span>Kbd:</span>
            <Kbd>⌘K</Kbd>
            <Kbd size="md">⌘ ⇧ P</Kbd>
          </div>
        </div>

        <div className="space-y-2">
          <Label htmlFor="gallery-select">Custom Dropdown Select</Label>
          <Select id="gallery-select" value={selectVal} onValueChange={setSelectVal}>
            <SelectItem value="alpha-model-1">Alpha Model 1</SelectItem>
            <SelectItem value="beta-model-1">Beta Model 1</SelectItem>
            <SelectItem value="zeta-model-1">Zeta 2.5 Pro</SelectItem>
          </Select>
          <Label htmlFor="gallery-textarea">Textarea (default &amp; mono &amp; bare)</Label>
          <Textarea id="gallery-textarea" rows={2} placeholder="Multi-line prompt or answer…" />
          <Textarea variant="mono" rows={2} aria-label="Mono textarea" defaultValue='[{"allow": "Read"}]' />
          <div className="rounded-lg border border-border px-3 py-2">
            <Textarea
              variant="bare"
              rows={1}
              aria-label="Bare textarea"
              placeholder="Bare composer textarea…"
            />
          </div>
        </div>
      </div>
    </GallerySection>
  );
}
