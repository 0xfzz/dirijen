/**
 * Interactive gallery showcase for live transcript animations: user message
 * glide, active thinking shimmer + 3-line preview auto-fold, present-tense
 * running tool calls, streaming Markdown paragraph fade-ins, and busy shimmer.
 */

import type { Block, Message } from '@dirijen/web-sdk';
import { Badge, Button, Separator } from '@dirijen/web-sdk/ui';
import { ArrowCounterClockwise, Play, Plus } from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { TranscriptBusyIndicator } from '../../thread/transcript/view-parts.tsx';
import { MessageRow } from '../../thread/transcript-message-row.tsx';
import { Markdown } from '../../transcript/markdown.tsx';
import { ThinkingBlockView } from '../../transcript/thinking-block.tsx';
import { ToolCallBlockView } from '../../transcript/tool-call-block.tsx';
import { GallerySection } from '../gallery-primitives.tsx';

const THINKING_TEXT = [
  'Inspecting motion tokens in globals.css and plugin-tokens.css.',
  'Confirming LiveAppear activates cleanly on false -> true transitions.',
  'Checking reduced-motion and data-animations="off" gating parity.',
  'Preparing concise summary of changes and test coverage.',
].join('\n');

const STREAM_PARAGRAPHS = [
  'Updated the transcript entrance curve to a smooth 280ms deceleration glide with an 8px lift so live arrivals feel calm and visible.',
  'Active thinking now displays a breathing sparkle, a soft text shimmer, and a 3-line bottom-faded preview that folds away when the model moves on.',
  '```ts\nconst easeDecel = "cubic-bezier(0.16, 1, 0.3, 1)";\n```',
  'Running tool calls use present-tense shimmering labels and settle into past tense with a quiet opacity cross-fade.',
] as const;

const STAGE_LABELS = [
  'Ready',
  '1 · User prompt glides in',
  '2 · Active thinking preview',
  '3 · Thinking folds, tools run',
  '4 · First paragraph fades in',
  '5 · Code fence fades in',
  '6 · Turn settled',
] as const;

const STAGE_DELAY_MS = [350, 900, 2200, 2200, 1400, 1400] as const;

function sampleUserMessage(replay: number): Message {
  return {
    id: `gallery-motion-user-${replay}`,
    sessionId: 'gallery-motion',
    seq: 1,
    at: Date.now(),
    role: 'user',
    blocks: [{ type: 'text', text: 'Make the transcript animations feel smooth and alive.' }],
  } as Message;
}

function sampleAssistantMessage(replay: number, stage: number): Message {
  const running = stage === 3;
  const blocks: Block[] = [{ type: 'thinking', text: THINKING_TEXT }];
  if (stage >= 3) {
    blocks.push(
      {
        type: 'tool_call',
        id: `gallery-motion-shell-${replay}`,
        name: 'Bash',
        status: running ? 'in_progress' : 'ok',
        title: 'bun test',
        input: { command: 'bun test' },
        output: running ? 'Running motion tests…\n' : '14 pass, 0 fail\n',
        activity: {
          operation: 'shell',
          subject: { type: 'command', command: 'bun test' },
        },
      } as Block,
      {
        type: 'tool_call',
        id: `gallery-motion-edit-${replay}`,
        name: 'Edit',
        status: running ? 'in_progress' : 'ok',
        activity: {
          operation: 'edit',
          changes: [
            {
              path: 'packages/web-sdk/src/ui/components/ui/motion.tsx',
              change: 'edit',
              unified: '@@ -1 +1 @@\n-translateY(2px)\n+translate3d(0, 8px, 0)',
              addedLines: 1,
              removedLines: 1,
            },
          ],
        },
      } as Block,
    );
  }
  if (stage >= 4) {
    const count = stage === 4 ? 1 : stage === 5 ? 3 : STREAM_PARAGRAPHS.length;
    blocks.push({ type: 'text', text: STREAM_PARAGRAPHS.slice(0, count).join('\n\n') });
  }
  return {
    id: `gallery-motion-assistant-${replay}`,
    sessionId: 'gallery-motion',
    seq: 2,
    at: Date.now(),
    role: 'assistant',
    blocks,
  } as Message;
}

function LiveVsSettledGrid() {
  const [paraCount, setParaCount] = useState(2);
  const [streamRun, setStreamRun] = useState(0);

  return (
    <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
      <div className="space-y-3 rounded-xl border border-border bg-surface-subtle p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="type-label text-foreground">Active / streaming state</span>
          <Badge variant="info-subtle" size="sm">
            Live
          </Badge>
        </div>
        <ThinkingBlockView
          block={{ type: 'thinking', text: THINKING_TEXT }}
          sessionId="gallery-motion-live"
          live={false}
          activeStreaming
        />
        <ToolCallBlockView
          block={
            {
              type: 'tool_call',
              id: 'gallery-motion-static-running',
              name: 'Bash',
              status: 'in_progress',
              title: 'bun run verify',
              input: { command: 'bun run verify' },
              output: 'Checking motion tokens…\n',
              activity: {
                operation: 'shell',
                subject: { type: 'command', command: 'bun run verify' },
              },
            } as Block & { type: 'tool_call' }
          }
          live={false}
        />
        <TranscriptBusyIndicator />
      </div>

      <div className="space-y-3 rounded-xl border border-border bg-surface-subtle p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="type-label text-foreground">Settled / history state</span>
          <Badge variant="outline" size="sm">
            Static
          </Badge>
        </div>
        <ThinkingBlockView
          block={{ type: 'thinking', text: THINKING_TEXT }}
          sessionId="gallery-motion-settled"
          live={false}
          activeStreaming={false}
        />
        <ToolCallBlockView
          block={
            {
              type: 'tool_call',
              id: 'gallery-motion-static-settled',
              name: 'Bash',
              status: 'ok',
              title: 'bun run verify',
              input: { command: 'bun run verify' },
              output: 'All checks passed.\n',
              activity: {
                operation: 'shell',
                subject: { type: 'command', command: 'bun run verify' },
              },
            } as Block & { type: 'tool_call' }
          }
          live={false}
        />
        <div className="type-caption text-muted-foreground">
          Completed history renders with zero shimmer, breathe, or replay.
        </div>
      </div>

      <div className="space-y-2.5 rounded-xl border border-border bg-surface-subtle p-3 lg:col-span-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="type-label text-foreground">Streaming Markdown block fade-in</span>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={paraCount >= STREAM_PARAGRAPHS.length}
              onClick={() => setParaCount((count) => Math.min(STREAM_PARAGRAPHS.length, count + 1))}
            >
              <Plus size={12} aria-hidden="true" />
              <span>Append block</span>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="secondary"
              onClick={() => {
                setStreamRun((run) => run + 1);
                setParaCount(1);
              }}
            >
              <ArrowCounterClockwise size={12} aria-hidden="true" />
              <span>Reset</span>
            </Button>
          </div>
        </div>
        <Markdown
          text={STREAM_PARAGRAPHS.slice(0, paraCount).join('\n\n')}
          live
          appearKeyPrefix={`gallery-md-${streamRun}`}
        />
      </div>
    </div>
  );
}

export function TranscriptMotionSection() {
  const [replay, setReplay] = useState(0);
  const [stage, setStage] = useState(2);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!playing) return;
    if (stage >= 6) {
      setPlaying(false);
      return;
    }
    const delay = STAGE_DELAY_MS[stage] ?? 1200;
    const timer = window.setTimeout(() => {
      setStage((prev) => prev + 1);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [playing, stage]);

  const startPlayback = () => {
    setReplay((run) => run + 1);
    setStage(0);
    setPlaying(true);
  };

  const resetPlayback = () => {
    setPlaying(false);
    setReplay((run) => run + 1);
    setStage(6);
  };

  const userMsg = sampleUserMessage(replay);
  const assistantMsg = sampleAssistantMessage(replay, stage);
  const busy = stage >= 2 && stage <= 5;

  return (
    <GallerySection
      id="workspace-transcript-motion"
      title="Transcript motion & streaming"
      description="Live turn playback (user glide, breathing thinking preview that auto-folds, shimmering tool labels, streaming Markdown fade-ins) alongside active vs settled states. Honors Settings → Animations and OS reduced-motion."
    >
      <div className="space-y-4">
        <div className="overflow-hidden rounded-xl border border-border bg-background">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface-subtle px-3 py-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="type-label text-foreground">Interactive turn playback</span>
              <Badge variant={playing ? 'info-subtle' : 'outline'} size="sm">
                {STAGE_LABELS[stage] ?? 'Ready'}
              </Badge>
            </div>
            <div className="flex items-center gap-1.5">
              <Button type="button" size="xs" variant="default" onClick={startPlayback}>
                <Play size={12} aria-hidden="true" />
                <span>{playing ? 'Restart' : 'Play turn'}</span>
              </Button>
              <Button type="button" size="xs" variant="outline" onClick={resetPlayback}>
                <ArrowCounterClockwise size={12} aria-hidden="true" />
                <span>Show settled</span>
              </Button>
            </div>
          </div>

          <div className="min-h-48 space-y-5 p-4">
            {stage === 0 ? (
              <div className="type-body-secondary text-muted-foreground">Starting turn…</div>
            ) : null}
            {stage >= 1 ? (
              <MessageRow
                key={`u-${replay}`}
                message={userMsg}
                live={playing || replay > 0}
                streaming={false}
                autoOpenFailed={false}
              />
            ) : null}
            {stage >= 2 ? (
              <MessageRow
                key={`a-${replay}`}
                message={assistantMsg}
                live={playing || stage < 6}
                streaming={stage === 2 || stage === 4 || stage === 5}
                autoOpenFailed={false}
              />
            ) : null}
            {busy ? <TranscriptBusyIndicator key={`busy-${replay}`} /> : null}
          </div>
        </div>

        <Separator />
        <LiveVsSettledGrid />
      </div>
    </GallerySection>
  );
}
