/**
 * DIRECT — exercises the pure participant-service helpers in
 * `packages/coordination/src/participant/shared.ts` (`sanitizeSlug`,
 * `buildDispatchEnvelope`).
 *
 * State: `slugProbe` selects one raw name; `envelopeProbe` selects one
 * participant shape.
 * Actions: `chooseSlug`, `chooseEnvelope`.
 * Bounds: 8 slug probes; 3 participant shapes with fixed ids/briefs.
 * Properties: slug sanitization lowercases, maps disallowed runs to `-`,
 * collapses repeated dots, trims boundary dashes/dots, and falls back to
 * `agent` when empty; the dispatch
 * envelope carries role+optional name, id/root, profile/model/cost/worktree
 * metadata only when present, the child cost-tier ceiling, MCP-first tool guidance,
 * a compact CLI fallback line, and the full brief on its own section.
 * Exclusions: actual session dispatch/queueing, brief text from callers,
 * Unicode normalization beyond `[a-z0-9._-]`.
 * @covers packages/coordination/src/participant/shared.ts
 */
import { buildDispatchEnvelope, sanitizeSlug } from '../src/participant/shared.ts';
import type { Participant } from '../src/types.ts';

type SlugProbe =
  | 'trim_case'
  | 'allowed_chars'
  | 'dashes'
  | 'empty'
  | 'spaces_only'
  | 'unicode'
  | 'already_slug'
  | 'dot_leading';

type EnvelopeProbe = 'full' | 'fixed_no_model' | 'model_without_adapter';

let slugProbe: SlugProbe = 'trim_case';
let envelopeProbe: EnvelopeProbe = 'full';

export const chooseSlug = (next: SlugProbe) => {
  slugProbe = next;
};

export const chooseEnvelope = (next: EnvelopeProbe) => {
  envelopeProbe = next;
};

const slugInput = (probe: SlugProbe): string => {
  if (probe === 'trim_case') return '  Agent One  ';
  if (probe === 'allowed_chars') return 'A.b_c-d';
  if (probe === 'dashes') return '---';
  if (probe === 'empty') return '';
  if (probe === 'spaces_only') return '   ';
  if (probe === 'unicode') return 'Ümaid';
  if (probe === 'already_slug') return 'worker-2';
  return '.leading';
};

const slugOracle = (raw: string): string => {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[-.]+|[-.]+$/g, '');
  return cleaned === '' ? 'agent' : cleaned;
};

const baseParticipant = (): Participant => ({
  id: 'p1' as Participant['id'],
  address: 'agent:p1' as Participant['address'],
  rootId: 'r1' as Participant['rootId'],
  parentId: 'r1' as Participant['rootId'],
  depth: 1,
  role: 'worker',
  sessionId: 's1',
  adapterId: 'a1',
  model: 'm1',
  cwd: '/work',
  state: 'running',
  turnCount: 1,
  createdAt: 1,
  updatedAt: 1,
});

const participantFor = (): Participant => {
  const base = baseParticipant();
  if (envelopeProbe === 'full') {
    return {
      ...base,
      name: 'worker',
      profileId: 'profile-1',
      costTier: 'standard',
      workspace: {
        id: 'w1' as NonNullable<Participant['workspace']>['id'],
        participantId: base.id,
        rootCwd: '/work',
        worktreePath: '/work/.wt/p1',
        branch: 'dirijen/p1',
        baseCommit: 'abc',
        createdAt: 1,
        integratedAt: null,
      },
    };
  }
  if (envelopeProbe === 'fixed_no_model') {
    return { ...base, adapterId: null, model: null };
  }
  return { ...base, name: 'named', adapterId: null, model: 'm2' };
};

export const slugSanitizationMatchesOracle = () =>
  sanitizeSlug(slugInput(slugProbe)) === slugOracle(slugInput(slugProbe));

export const slugFallbackIsAlwaysNonEmpty = () => sanitizeSlug(slugInput(slugProbe)).length > 0;

export const envelopeCarriesIdentityAndBrief = () => {
  const p = participantFor();
  const brief = 'Do the task.\nLine two.';
  const text = buildDispatchEnvelope(p, brief, 'standard');
  const lines = text.split('\n');
  if (lines.length < 7) return false;
  if (!text.includes('MCP tools: `agent_progress')) return false;
  if (!text.includes('agent_report')) return false;
  if (!text.includes('CLI fallback')) return false;
  if (!text.includes('id=p1 root=r1')) return false;
  if (!text.includes('Budget ceiling for child spawns (if allowed): maxCostTier=standard.')) return false;
  if (!text.endsWith('## Assigned Brief\nDo the task.\nLine two.')) return false;
  if (envelopeProbe === 'full') {
    return (
      text.includes('role="worker (worker)"') &&
      text.includes(' profile=profile-1') &&
      text.includes(' model=a1:m1') &&
      text.includes(' cost=standard') &&
      text.includes(' worktree=/work/.wt/p1')
    );
  }
  if (envelopeProbe === 'fixed_no_model') {
    return (
      !text.includes('role="worker (worker)"') &&
      text.includes('role="worker"') &&
      !text.includes(' profile=') &&
      text.includes(' model=fixed') &&
      !text.includes(' cost=') &&
      !text.includes(' worktree=')
    );
  }
  return (
    text.includes('role="worker (named)"') &&
    !text.includes(' profile=') &&
    text.includes(' model=adapter:m2') &&
    !text.includes(' cost=') &&
    !text.includes(' worktree=')
  );
};
