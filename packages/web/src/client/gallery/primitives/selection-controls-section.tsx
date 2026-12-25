import { Checkbox, Label, RadioGroup, RadioGroupItem, Switch } from '@dirijen/web-sdk/ui';
import { useState } from 'react';
import { GallerySection } from './shared.tsx';

export function SelectionControlsSection() {
  const [checkedA, setCheckedA] = useState(true);
  const [checkedB, setCheckedB] = useState(false);
  const [radioValue, setRadioValue] = useState('ask');
  const [radioOrient, setRadioOrient] = useState('auto');
  const [switchOn, setSwitchOn] = useState(true);
  return (
    <GallerySection
      id="selection-controls"
      title="Checkbox, RadioGroup & Switch"
      description="checkbox.tsx, radio-group.tsx (vertical & horizontal), and switch.tsx with coarse 44px hit areas."
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="space-y-2">
          <div className="text-ui-xs font-medium text-muted-foreground">Checkbox</div>
          <Label className="flex items-center gap-2 font-normal">
            <Checkbox checked={checkedA} onCheckedChange={setCheckedA} aria-label="Checked option" />
            <span>Confirm rollback</span>
          </Label>
          <Label className="flex items-center gap-2 font-normal">
            <Checkbox checked={checkedB} onCheckedChange={setCheckedB} aria-label="Unchecked option" />
            <span>Remember choice</span>
          </Label>
          <Label className="flex items-center gap-2 font-normal opacity-60">
            <Checkbox checked={true} disabled onCheckedChange={() => {}} aria-label="Disabled checkbox" />
            <span>Disabled</span>
          </Label>
        </div>

        <div className="space-y-2">
          <div className="text-ui-xs font-medium text-muted-foreground">
            RadioGroup (vertical &amp; horizontal)
          </div>
          <RadioGroup value={radioValue} onValueChange={setRadioValue}>
            <Label className="flex items-center gap-2 font-normal">
              <RadioGroupItem value="ask" aria-label="Ask each time" />
              <span>Ask each time</span>
            </Label>
            <Label className="flex items-center gap-2 font-normal">
              <RadioGroupItem value="allow" aria-label="Allow session" />
              <span>Allow session</span>
            </Label>
          </RadioGroup>
          <RadioGroup orientation="horizontal" value={radioOrient} onValueChange={setRadioOrient}>
            <Label className="flex items-center gap-1.5 font-normal">
              <RadioGroupItem value="auto" aria-label="Auto" />
              <span>Auto</span>
            </Label>
            <Label className="flex items-center gap-1.5 font-normal">
              <RadioGroupItem value="manual" aria-label="Manual" />
              <span>Manual</span>
            </Label>
          </RadioGroup>
        </div>

        <div className="space-y-2">
          <div className="text-ui-xs font-medium text-muted-foreground">Switch</div>
          <div className="flex items-center gap-2.5">
            <Switch checked={switchOn} onCheckedChange={setSwitchOn} aria-label="Toggle auto-follow" />
            <span className="text-ui-sm">{switchOn ? 'Enabled' : 'Disabled'}</span>
          </div>
          <div className="flex items-center gap-2.5 opacity-60">
            <Switch checked={false} disabled onCheckedChange={() => {}} aria-label="Locked switch" />
            <span className="text-ui-sm">Locked off</span>
          </div>
        </div>
      </div>
    </GallerySection>
  );
}
