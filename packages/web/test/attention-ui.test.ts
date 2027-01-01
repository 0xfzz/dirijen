/**
 * Native attention-card contracts (attention-cards redesign):
 * - every kind has its own glyph/label; a known kind is never a warning
 * - affirmative actions are primary; a safe `Deny` is never the red hazard
 * - no duplicated detail/persistence prose; expiry swaps to the expired card
 * - settled receipts resolve human labels; the happy path stays quiet
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { AttentionRequest } from '@dirijen/web-sdk';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describeAcceptance } from '../src/client/attention/acceptance.ts';
import { AuthCard } from '../src/client/attention/auth-card.tsx';
import { gatesFor } from '../src/client/attention/capabilities.ts';
import { ATTENTION_KIND_SPEC, attentionKindSpec, kindLabel } from '../src/client/attention/card-shell.tsx';
import { BuiltInAttentionView } from '../src/client/attention/dispatcher.tsx';
import { outcomeSummary } from '../src/client/attention/encoding.ts';
import { FeedbackBanner } from '../src/client/attention/feedback-banner.tsx';
import { FormCard, initialRawJson } from '../src/client/attention/form-card.tsx';
import { GenericCard } from '../src/client/attention/generic-card.tsx';
import { LimitCard } from '../src/client/attention/limit-card.tsx';
import { PermissionCard } from '../src/client/attention/permission-card.tsx';
import { PlanCard, parsePlanSteps } from '../src/client/attention/plan-card.tsx';
import { QuestionCard } from '../src/client/attention/question-card.tsx';
import { TrustCard } from '../src/client/attention/trust-card.tsx';
import { validateSchemaValue } from '../src/client/lib/form-validation.ts';
import { AttentionInline } from '../src/client/thread/attention-inline.tsx';
import { segmentBlocks, summarizeActivityGroup } from '../src/client/thread/transcript-segments.ts';

const h = createElement;
const noop = (): void => {};

function readSource(relPath: string): string {
  return readFileSync(new URL(`../src/client/${relPath}`, import.meta.url), 'utf8');
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

const gates = gatesFor(undefined);

function request(overrides: Partial<AttentionRequest>): AttentionRequest {
  return {
    id: 'att_test',
    sessionId: 'ses_test',
    generation: 1,
    kind: 'permission',
    title: 'Do the thing?',
    canDefer: false,
    createdAt: 1_700_000_000_000,
    ...overrides,
  };
}

test('kind registry gives every kind its own glyph and label, with a safe unknown fallback', () => {
  const icons = Object.values(ATTENTION_KIND_SPEC).map((spec) => spec.icon);
  assert.equal(new Set(icons).size, icons.length, 'kind icons must be distinct');
  assert.equal(kindLabel('auth'), 'Sign-in');
  assert.equal(kindLabel('permission'), 'Permission');
  assert.equal(attentionKindSpec('checkpoint').label, 'checkpoint');
  assert.ok(!icons.includes(attentionKindSpec('checkpoint').icon), 'unknown kinds get their own glyph');

  const shell = readSource('attention/card-shell.tsx');
  assert.ok(!shell.includes('WarningCircle'), 'no blanket warning glyph remains');
  assert.ok(!/accentClass: 'text-(warning|info)'/.test(shell), 'kind glyphs stay on the neutral ladder');
  assert.ok(shell.includes("dangerousPermission ? 'text-destructive' : 'text-muted-foreground'"));
  assert.ok(shell.includes('weight="duotone"'), 'kind glyphs render duotone (attention cards only)');
  assert.ok(shell.includes('overflow-hidden rounded-ui-xl border bg-card'));
  assert.ok(!shell.includes('shadow-elev-1'), 'inline attention cards do not float');
  assert.ok(
    shell.includes("'destructive-subtle'"),
    'a danger state is tagged in destructive ink, the card border stays neutral',
  );
  assert.ok(shell.includes('data-attention-id={request.id}'));
  assert.ok(!shell.includes('Resumes in place'), 'repetitive lifecycle boilerplate is retired');
});

test('permission card: a dangerous Deny is the safe path, not a red destructive CTA', () => {
  const req = request({
    title: 'Run the test suite?',
    meta: { command: 'bun run test', tool: 'bash' },
    options: [
      { id: 'allow_once', label: 'Allow once', kind: 'allow_once' },
      { id: 'allow_session', label: 'Allow for this session', kind: 'allow_session' },
      { id: 'deny', label: 'Deny', kind: 'reject_once', severity: 'dangerous' },
    ],
  });
  const html = renderToStaticMarkup(h(PermissionCard, { request: req, gates, answer: noop, busy: false }));
  assert.ok(html.includes('Allow once'));
  assert.ok(html.includes('Deny'));
  assert.ok(html.includes('bun run test'), 'command preview renders');
  assert.ok(!html.includes('border-destructive-border'), 'card must not go danger-toned for a safe Deny');
  assert.ok(!html.includes('bg-button-destructive'), 'Deny must never render solid destructive');
  assert.ok(!html.includes('Decline'), 'no duplicate synonym reject button beside Deny');
  assert.ok(!html.includes('text-warning'), 'the kind glyph does not wear a warning colour');
  assert.ok(html.includes('opacity="0.2"'), 'the kind glyph actually renders its duotone fill');

  const dangerHtml = renderToStaticMarkup(
    h(PermissionCard, {
      request: request({
        title: 'Delete the volume?',
        options: [{ id: 'wipe', label: 'Wipe it', kind: 'allow_once', severity: 'dangerous' }],
      }),
      gates,
      answer: noop,
      busy: false,
    }),
  );
  assert.ok(dangerHtml.includes('Dangerous'), 'a dangerous affirmative is tagged as dangerous');
  assert.ok(dangerHtml.includes('text-destructive'), 'the danger tag and glyph carry the destructive ink');
  const titleClass = /<h3[^>]*class="([^"]*)"/.exec(dangerHtml)?.[1] ?? '';
  assert.ok(!titleClass.includes('text-destructive'), 'the title stays foreground; only state colour shouts');
});

test('permission card keeps Decline only when no reject_once exists', () => {
  const html = renderToStaticMarkup(
    h(PermissionCard, {
      request: request({
        options: [
          { id: 'allow_once', label: 'Allow once', kind: 'allow_once' },
          { id: 'never', label: 'Reject always', kind: 'reject_always' },
        ],
      }),
      gates,
      answer: noop,
      busy: false,
    }),
  );
  assert.ok(html.includes('Decline'));
});

test('plan, limit and generic cards each carry a primary CTA; generic suppresses its fallback when options exist', () => {
  const planHtml = renderToStaticMarkup(
    h(PlanCard, {
      request: request({
        kind: 'plan',
        title: 'Apply plan',
        detail: '1. Extract the shell\n2. Rewire the cards\n- Verify the gallery',
      }),
      gates,
      answer: noop,
      busy: false,
    }),
  );
  assert.ok(planHtml.includes('Approve plan'));
  assert.ok(planHtml.includes('bg-button-primary'), 'Approve plan is the default-variant primary');
  assert.ok(planHtml.includes('Extract the shell'));
  assert.ok(planHtml.includes('Verify the gallery'));
  assert.equal(countOccurrences(planHtml, 'Extract the shell'), 1, 'steps render once, not detail + steps');

  const limitHtml = renderToStaticMarkup(
    h(LimitCard, {
      request: request({ kind: 'limit', title: 'Rate limit reached' }),
      gates,
      answer: noop,
      busy: false,
    }),
  );
  assert.ok(limitHtml.includes('Continue anyway'));
  assert.ok(limitHtml.includes('bg-button-primary'));

  const genericWithOptions = renderToStaticMarkup(
    h(GenericCard, {
      request: request({
        kind: 'checkpoint' as AttentionRequest['kind'],
        title: 'Save checkpoint?',
        options: [{ id: 'go', label: 'Proceed', kind: 'allow_once' }],
      }),
      gates,
      answer: noop,
      busy: false,
    }),
  );
  assert.ok(genericWithOptions.includes('checkpoint'));
  assert.ok(genericWithOptions.includes('Proceed'));
  assert.ok(!genericWithOptions.includes('>Approve<'), 'no second primary beside the offered options');

  const genericBare = renderToStaticMarkup(
    h(GenericCard, {
      request: request({ kind: 'checkpoint' as AttentionRequest['kind'], title: 'Save checkpoint?' }),
      gates,
      answer: noop,
      busy: false,
    }),
  );
  assert.ok(genericBare.includes('Approve'));
  assert.ok(genericBare.includes('bg-button-primary'));
});

test('auth card leads with the provider host and a real button, never the brand token', () => {
  const html = renderToStaticMarkup(
    h(AuthCard, {
      request: request({
        kind: 'auth',
        title: 'Sign in to continue',
        url: 'https://example.com/sign-in?next=/dash',
      }),
      gates,
      answer: noop,
      busy: false,
    }),
  );
  assert.ok(html.includes('example.com'));
  assert.ok(html.includes('Open sign-in'));
  assert.ok(html.includes('signed in'));
  assert.ok(html.includes('bg-button-primary'), "I've signed in is primary");
  assert.ok(!html.includes('text-brand'), 'brand token is reserved for active-pane focus');
  assert.ok(!html.includes('text-info'), 'header glyphs stay on the neutral ladder');
  assert.ok(html.includes('opacity="0.2"'), 'header glyphs render duotone');
  assert.ok(html.includes('rel="noopener noreferrer nofollow"'));
});

test('question card keeps step numbers without headers and a 44px mobile submit', () => {
  const html = renderToStaticMarkup(
    h(QuestionCard, {
      request: request({
        kind: 'question',
        title: 'Choose',
        questions: [
          { id: 'q1', prompt: 'First?', options: [{ id: 'a', label: 'Alpha' }] },
          { id: 'q2', prompt: 'Second?', options: [{ id: 'b', label: 'Beta' }] },
        ],
      }),
      gates,
      answer: noop,
      busy: false,
    }),
  );
  assert.ok(html.includes('1.'), 'first step number shows without a header');
  assert.ok(html.includes('2.'), 'second step number shows without a header');
  assert.ok(html.includes('Send answer'));
  assert.ok(html.includes('touch-or-compact:h-11'), 'submit meets the mobile touch target');
  assert.ok(html.includes('items-center'), 'a detail-less choice row centres its control on the text line');
  assert.ok(!html.includes('mt-0.5'), 'no margin half-shifts the control inside its fixed-size wrapper');

  const multiHtml = renderToStaticMarkup(
    h(QuestionCard, {
      request: request({
        kind: 'question',
        title: 'Pick',
        questions: [{ id: 'q1', prompt: 'Which?', multi: true, options: [{ id: 'a', label: 'Alpha' }] }],
      }),
      gates,
      answer: noop,
      busy: false,
    }),
  );
  assert.ok(multiHtml.includes('items-center'), 'checkbox rows centre the same way radios do');
  assert.ok(!multiHtml.includes('mt-0.5'));

  const detailHtml = renderToStaticMarkup(
    h(QuestionCard, {
      request: request({
        kind: 'question',
        title: 'Pick',
        questions: [
          { id: 'q1', prompt: 'Which?', options: [{ id: 'a', label: 'Alpha', detail: 'The detailed one.' }] },
        ],
      }),
      gates,
      answer: noop,
      busy: false,
    }),
  );
  assert.ok(detailHtml.includes('items-start'), 'a two-line choice row top-aligns to the first line');

  const source = readSource('attention/question-card.tsx');
  assert.ok(!source.includes('border-transparent bg-accent'), 'selected choices keep a crisp border');
  assert.ok(
    source.includes("selected ? 'bg-accent/65' : 'hover:bg-muted/40'"),
    'selected choices use a crisp selection fill',
  );
  assert.ok(source.includes('requestSubmit'), 'free-text answers submit with ctrl/meta+Enter');
});

test('trust card prints the persistence sentence exactly once and shows the path as a chip', () => {
  const html = renderToStaticMarkup(
    h(TrustCard, {
      request: request({
        kind: 'trust',
        title: 'Trust this folder?',
        detail: '/workspace/example',
        options: [
          { id: 'once', label: 'Trust once', kind: 'allow_once' },
          { id: 'always', label: 'Trust this project', kind: 'allow_always' },
        ],
      }),
      gates,
      answer: noop,
      busy: false,
    }),
  );
  assert.ok(html.includes('/workspace/example'));
  assert.ok(!html.includes('text-warning'), 'the folder glyph does not wear a warning colour');
  assert.ok(html.includes('opacity="0.2"'), 'the folder glyph renders duotone');
  assert.equal(countOccurrences(html, 'cannot save an'), 1);
  assert.equal(
    countOccurrences(html, '/workspace/example'),
    1,
    'path renders once (chip), not chip + paragraph',
  );
});

test('form card: required booleans accept false and the raw JSON fallback exposes its schema', () => {
  assert.equal(
    validateSchemaValue({ kind: 'boolean', required: true, requireTrueBoolean: false }, false),
    null,
    'a required boolean field submits cleanly when false',
  );
  const descriptorSource = readSource('display/form-field-descriptors.ts');
  assert.ok(descriptorSource.includes('requireTrueBoolean: false'));
  const source = readSource('attention/form-card.tsx');
  assert.ok(source.includes('View expected schema'));
  assert.ok(source.includes('placeholder="Select an option…"'));
  assert.ok(!source.includes('(choose…)'));
  assert.ok(source.includes('<Switch'));

  assert.equal(initialRawJson({ unsupported: true }), '{\n  \n}');
  assert.equal(initialRawJson({ default: { a: 1 } }), '{\n  "a": 1\n}');

  const html = renderToStaticMarkup(
    h(FormCard, {
      request: request({
        kind: 'form',
        title: 'Raw JSON fallback',
        detail: 'Unrecognised schema shape still offers a JSON field.',
        schema: { unsupported: true },
      }),
      gates,
      answer: noop,
      busy: false,
    }),
  );
  assert.ok(html.includes('View expected schema'), 'the expected schema is no longer hidden');
  assert.ok(source.includes('schemaTextOf(request.schema)'), 'schema body renders inside the disclosure');
  assert.ok(html.includes('Format'), 'one-click JSON formatting is offered');
  assert.ok(html.includes('Submit form'));
});

test('structured form card renders boolean Switch rows and one unified footer', () => {
  const html = renderToStaticMarkup(
    h(FormCard, {
      request: request({
        kind: 'form',
        title: 'Configure export',
        schema: {
          type: 'object',
          properties: {
            format: { type: 'string', enum: ['json', 'markdown'], title: 'Format' },
            includeDiffs: { type: 'boolean', title: 'Include diffs' },
          },
          required: ['format', 'includeDiffs'],
        },
      }),
      gates,
      answer: noop,
      busy: false,
    }),
  );
  assert.ok(html.includes('Include diffs'));
  assert.ok(html.includes('role="switch"'), 'boolean fields use a Switch, not a bare Checkbox');
  assert.ok(html.includes('Submit form'));
  assert.ok(html.includes('touch-or-compact:h-11'));

  const multiHtml = renderToStaticMarkup(
    h(FormCard, {
      request: request({
        kind: 'form',
        title: 'Choose formats',
        schema: {
          type: 'object',
          properties: {
            formats: { type: 'array', title: 'Formats', items: { type: 'string', enum: ['json', 'yaml'] } },
          },
        },
      }),
      gates,
      answer: noop,
      busy: false,
    }),
  );
  assert.ok(multiHtml.includes('items-center'), 'multi-enum checkbox rows centre their control');
  assert.ok(!multiHtml.includes('mt-0.5'), 'no margin half-shifts the checkbox inside its wrapper');
});

test('expired and unsupported cards never duplicate the detail paragraph', () => {
  const expiredHtml = renderToStaticMarkup(
    h(BuiltInAttentionView, {
      request: request({
        kind: 'permission',
        title: 'Run it?',
        detail: 'Unique expired detail.',
        expiresAt: Date.now() - 1_000,
      }),
      capabilities: undefined,
      answer: noop,
      busy: false,
    }),
  );
  assert.ok(expiredHtml.includes('expired'));
  assert.equal(countOccurrences(expiredHtml, 'Unique expired detail.'), 1);

  const unsupportedHtml = renderToStaticMarkup(
    h(BuiltInAttentionView, {
      request: request({ kind: 'permission', title: 'Run it?', detail: 'Unique unsupported detail.' }),
      capabilities: {
        structured: true,
        kinds: ['question'],
        outcomes: ['selected', 'answers', 'submitted', 'approved', 'rejected', 'cancelled', 'deferred'],
        persistence: 'none',
        policyBinding: false,
        policyIntercept: false,
      },
      answer: noop,
      busy: false,
    }),
  );
  assert.ok(unsupportedHtml.includes('does not emit'));
  assert.equal(countOccurrences(unsupportedHtml, 'Unique unsupported detail.'), 1);
});

test('feedback banner: accepted is a quiet status line, refusals stay loud alerts with paired borders', () => {
  const accepted = renderToStaticMarkup(h(FeedbackBanner, { feedback: describeAcceptance('accepted') }));
  assert.ok(accepted.includes('role="status"'));
  assert.ok(accepted.includes('border-positive-border'));
  assert.ok(!accepted.includes('role="alert"'));

  const refused = renderToStaticMarkup(
    h(FeedbackBanner, { feedback: describeAcceptance('stale_generation') }),
  );
  assert.ok(refused.includes('role="alert"'));
  assert.ok(refused.includes('border-warning-border'));
  assert.ok(refused.includes('Out of date'));
});

test('outcome summaries and settled receipts resolve human labels instead of raw ids', () => {
  assert.equal(
    outcomeSummary(
      { type: 'selected', optionId: 'allow_once' },
      {
        options: [{ id: 'allow_once', label: 'Allow once', kind: 'allow_once' }],
      },
    ),
    'Allow once',
  );
  assert.equal(outcomeSummary({ type: 'selected', optionId: 'allow_once' }), 'allow_once');
  assert.equal(
    outcomeSummary(
      { type: 'answers', values: { preset: 'comfortable' } },
      {
        questions: [
          {
            id: 'preset',
            prompt: 'Which preset?',
            options: [
              { id: 'compact', label: 'Compact' },
              { id: 'comfortable', label: 'Comfortable' },
            ],
          },
        ],
      },
    ),
    'Comfortable',
  );
  assert.equal(outcomeSummary({ type: 'approved' }), 'Approved');
  assert.equal(outcomeSummary({ type: 'timed_out' }), 'Timed out (denied)');

  const html = renderToStaticMarkup(
    h(AttentionInline, {
      block: {
        type: 'attention',
        requestId: 'att_test',
        kind: 'permission',
        title: 'Run the test suite?',
        at: 1_700_000_000_000,
        options: [{ id: 'allow_once', label: 'Allow once', kind: 'allow_once' }],
        outcome: { type: 'selected', optionId: 'allow_once' },
      },
    }),
  );
  assert.ok(html.includes('data-settled="true"'));
  assert.ok(html.includes('Allow once'));
  assert.ok(!html.includes('allow_once'), 'the raw snake_case id never reaches the transcript');
});

test('plan step parsing only treats genuinely list-like details as steps', () => {
  assert.deepEqual(parsePlanSteps('1. One\n2) Two'), ['One', 'Two']);
  assert.deepEqual(parsePlanSteps('- Alpha\n* Beta'), ['Alpha', 'Beta']);
  assert.equal(parsePlanSteps('Just one sentence.'), null);
  assert.equal(parsePlanSteps('Prose line one.\nProse line two.'), null);
});

test('inspector waiting rows use kind labels and jump to the live card', () => {
  const source = readSource('panels/overview-panel.tsx');
  const focusSource = readSource('panels/attention-focus.ts');
  assert.ok(source.includes('border-warning-border'));
  assert.ok(source.includes('kindLabel(request.kind)'));
  assert.ok(source.includes('focusAttention(request.id)'));
  assert.ok(focusSource.includes('data-attention-id='));
  assert.ok(focusSource.includes('scrollIntoView'));
  assert.ok(!source.includes('>{request.kind}<'));
});

test('gallery generic card previews an unknown kind and both feedback states', () => {
  const sections = readSource('gallery/sections/attention.tsx');
  assert.ok(sections.includes("'checkpoint' as AttentionRequest['kind']"));
  assert.ok(sections.includes("request.id === 'att_gallery_generic'"));
  assert.ok(!sections.includes("<GenericCard request={requestOf('permission')}"));
  assert.ok(sections.includes("describeAcceptance('accepted')"));
  assert.ok(sections.includes("describeAcceptance('stale_generation')"));
});

test('segmentBlocks keeps settled attention receipts and unsettled requests as standalone rows', () => {
  const settled = (id: string) => ({
    type: 'attention' as const,
    requestId: id,
    kind: 'permission' as const,
    title: `Run ${id}`,
    at: 1_700_000_000_000,
    options: [{ id: 'allow_once', label: 'Allow', kind: 'allow_once' as const }],
    outcome: { type: 'selected' as const, optionId: 'allow_once' },
  });
  const live = {
    type: 'attention' as const,
    requestId: 'att_live',
    kind: 'permission' as const,
    title: 'Run live command',
    at: 1_700_000_000_000,
  };

  // Settled receipts render as their own transcript rows, outside any activity group.
  const segments = segmentBlocks([settled('1'), settled('2'), settled('3'), live]);
  assert.equal(segments.length, 4);
  assert.ok(segments.every((segment) => segment.kind === 'single'));
  const last = segments[3];
  assert.equal(last?.kind, 'single');
  if (last?.kind === 'single') {
    assert.equal(last.block.type, 'attention');
    if (last.block.type === 'attention') {
      assert.equal(last.block.requestId, 'att_live');
    }
  }
});

test('summarizeActivityGroup includes tool kind breakdown and natural thought/approval counts', () => {
  const summary = summarizeActivityGroup([
    { type: 'tool_call', id: 't1', name: 'read_file', status: 'ok' },
    { type: 'tool_call', id: 't2', name: 'read', status: 'ok' },
    { type: 'tool_call', id: 't3', name: 'edit_file', status: 'ok' },
    { type: 'tool_call', id: 't4', name: 'bash', status: 'ok' },
    { type: 'thinking', text: 'first' },
    { type: 'thinking', text: 'second' },
    {
      type: 'attention',
      requestId: 'att_1',
      kind: 'permission',
      title: 'Run bash',
      at: 1_700_000_000_000,
      outcome: { type: 'approved' },
    },
  ]);

  assert.equal(summary.label, 'Worked through 4 tools (2 read, 1 edit, 1 shell), 2 thoughts, 1 approval');
  assert.equal(summary.toolCount, 4);
  assert.equal(summary.thinkingCount, 2);
  assert.equal(summary.approvalCount, 1);
});

test('segmentBlocks drops token telemetry but keeps the calls it separated apart', () => {
  const call = (id: string) => ({ type: 'tool_call', id, name: 'execute', status: 'ok' }) as const;
  const usage = { type: 'usage', inputTokens: 1 } as const;
  assert.deepEqual(
    segmentBlocks([call('a'), usage, call('b'), usage]).map((segment) => segment.kind),
    ['single', 'single'],
  );
});
