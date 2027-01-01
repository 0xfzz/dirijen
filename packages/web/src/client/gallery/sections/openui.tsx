/**
 * Gallery showcase for OpenUI transcript states: charts, tables, forms,
 * streaming, and parse-error fallback.
 */

import { CopyButton } from '@dirijen/web-sdk/ui';
import { OpenUiFence } from '../../transcript/openui-fence.tsx';
import { GallerySection } from '../gallery-primitives.tsx';

const MONTHS = '["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]';

const SAMPLES = [
  {
    label: 'Line chart',
    code: [
      'root = Stack([title, chart])',
      'title = CardHeader("Index close", "Monthly, Jan to Dec")',
      'chart = LineChart(months, [Series("Close", closes)])',
      `months = ${MONTHS}`,
      'closes = [8329, 8235, 7048, 6956, 6127, 5643, 6236, 6525, 6071, 5057, 5394, 5151]',
    ].join('\n'),
  },
  {
    label: 'Bar and pie charts',
    code: [
      'root = Stack([bars, pie])',
      'bars = BarChart(["api", "web", "cli"], [Series("Last week", [42, 31, 12]), Series("This week", [37, 44, 18])])',
      'pie = PieChart(["Fixed", "Open", "Won\'t fix"], [31, 9, 4], "donut")',
    ].join('\n'),
  },
  {
    label: 'Table, steps and follow-ups',
    code: [
      'root = Stack([table, steps, next])',
      'table = Table([Col("Check", ["lint", "types", "tests"]), Col("Failures", [1, 0, 3], "number")])',
      'steps = Steps([StepsItem("Fix lint", "One unused import."), StepsItem("Rerun tests", "Three are failing.")])',
      'next = FollowUpBlock([FollowUpItem("Fix the failing lint check")])',
    ].join('\n'),
  },
  {
    label: 'Form',
    code: [
      'root = Stack([form])',
      'form = Form("release", buttons, [name, channel, notify])',
      'buttons = Buttons([Button("Draft the release", null, "primary")])',
      'name = FormControl("Version", Input("version", "1.4.0"))',
      'channel = FormControl("Channel", Select("channel", [SelectItem("stable", "Stable"), SelectItem("beta", "Beta")]))',
      'notify = FormControl("Notify", CheckBoxGroup("notify", [CheckBoxItem("Team", "Post in the channel", "team")]))',
    ].join('\n'),
  },
] as const;

const INVALID_OPENUI = 'root = Stack([UnknownWidget("boom")])';

function SampleCodeFallback({ code }: { readonly code: string }) {
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-code">
      <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/40 px-3 py-1.5">
        <span className="type-identifier text-muted-foreground">openui</span>
        <CopyButton text={code} label="Copy code" />
      </div>
      <pre className="overflow-x-auto p-3 type-code-prose text-foreground">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function OpenUiSection() {
  return (
    <GallerySection
      id="workspace-openui"
      title="OpenUI visualizations"
      description="Charts, tables, forms, streaming, and parse-error fallback for ```openui fenced blocks."
    >
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {[
          ...SAMPLES,
          { label: 'Streaming', code: SAMPLES[2].code, streaming: true },
          { label: 'Parse-error fallback', code: INVALID_OPENUI },
        ].map((sample) => (
          <div key={sample.label} className="flex min-w-0 flex-col gap-1.5">
            <div className="type-caption text-muted-foreground">{sample.label}</div>
            <OpenUiFence
              language="openui"
              code={sample.code}
              isStreaming={'streaming' in sample}
              fallback={<SampleCodeFallback code={sample.code} />}
            />
          </div>
        ))}
      </div>
    </GallerySection>
  );
}
