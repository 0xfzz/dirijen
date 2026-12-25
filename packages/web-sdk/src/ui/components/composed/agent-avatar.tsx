import { useId } from 'react';
import { getDefaultClientRuntime } from '../../../client/plugins/legacy-runtime.ts';
import {
  AGENT_AVATAR_DURATION_MIN_MS,
  AGENT_AVATAR_DURATION_SPREAD_MS,
} from '../../../client/runtime/client-config.ts';
import { cn } from '../../lib/utils.ts';

/**
 * Supported body silhouette identifiers for `<AgentAvatar />`.
 */
export type AgentBodyId =
  | 'blob'
  | 'squircle'
  | 'gumdrop'
  | 'bean'
  | 'pebble'
  | 'cloud'
  | 'clover'
  | 'droplet'
  | 'hexagon'
  | 'starpuff';

/**
 * Supported eye expression identifiers for `<AgentAvatar />`.
 */
export type AgentEyeId = 'oval' | 'dot' | 'tall' | 'sleepy' | 'happy' | 'wink' | 'brows' | 'sparkle';

/**
 * Supported curated 2-color palette identifiers for `<AgentAvatar />`.
 */
export type AgentPaletteId =
  | 'lavender'
  | 'mint'
  | 'coral'
  | 'sky'
  | 'butter'
  | 'peach'
  | 'rose'
  | 'sage'
  | 'cobalt'
  | 'amber';

/**
 * Expressive eye overrides for lifecycle states. `default` uses the resolved
 * eye personality spec; the rest draw state-specific eyes with the same 2 colors.
 */
export type AgentAvatarExpression = 'default' | 'closed' | 'wide' | 'happy' | 'droopy' | 'dizzy';

export interface AgentAvatarLook {
  readonly x: number;
  readonly y: number;
}

/**
 * Animation mode for `<AgentAvatar />`.
 * - `bounce`: playful squash-and-stretch jump cycle with periodic blink
 * - `idle`: calm breathing bob + periodic blink (squashes on hover)
 * - `none`: static render
 */
export type AgentAvatarAnimation = 'bounce' | 'idle' | 'none';

export interface AgentBodySpec {
  readonly id: AgentBodyId | (string & {});
  readonly label: string;
  /** SVG path in a 24x24 viewBox, centered near (12, 13) with headroom for bounce. */
  readonly path: string;
  /** Vertical offset applied to the eyes so they sit naturally inside the silhouette. */
  readonly eyeOffsetY: number;
}

export interface AgentEyeSpec {
  readonly id: AgentEyeId | (string & {});
  readonly label: string;
  /** Left & right eye SVG elements rendered in a 24x24 viewBox using only the two mascot colors. */
  readonly render: (eyeColor: string, bodyColor: string) => React.ReactNode;
}

export interface AgentPaletteSpec {
  readonly id: AgentPaletteId | (string & {});
  readonly label: string;
  readonly bodyColor: string;
  readonly eyeColor: string;
}

export interface AgentAvatarCustomization {
  readonly body?: AgentBodyId | (string & {}) | undefined;
  readonly eye?: AgentEyeId | (string & {}) | undefined;
  readonly palette?: AgentPaletteId | (string & {}) | undefined;
  readonly bodyColor?: string | undefined;
  readonly eyeColor?: string | undefined;
}

export interface ResolvedAgentAvatar {
  readonly body: AgentBodySpec;
  readonly eye: AgentEyeSpec;
  readonly palette: AgentPaletteSpec;
  readonly bodyColor: string;
  readonly eyeColor: string;
}

export const AGENT_BODY_SPECS: readonly AgentBodySpec[] = [
  {
    id: 'blob',
    label: 'Round Blob',
    path: 'M 12 3.2 C 17.6 3.2 21.2 7.2 21.2 12.6 C 21.2 18 17.6 22 12 22 C 6.4 22 2.8 18 2.8 12.6 C 2.8 7.2 6.4 3.2 12 3.2 Z',
    eyeOffsetY: 0,
  },
  {
    id: 'squircle',
    label: 'Cushion Square',
    path: 'M 12 3.5 C 18.2 3.5 20.8 6 20.8 12.6 C 20.8 19.2 18.2 21.7 12 21.7 C 5.8 21.7 3.2 19.2 3.2 12.6 C 3.2 6 5.8 3.5 12 3.5 Z',
    eyeOffsetY: 0,
  },
  {
    id: 'gumdrop',
    label: 'Gumdrop',
    path: 'M 12 3.3 C 17.4 3.3 20.8 7.8 21 14.3 C 21.1 19.8 17.8 21.8 12 21.8 C 6.2 21.8 2.9 19.8 3 14.3 C 3.2 7.8 6.6 3.3 12 3.3 Z',
    eyeOffsetY: 0.5,
  },
  {
    id: 'bean',
    label: 'Bean',
    path: 'M 12 2.8 C 16.8 2.8 20 6.6 20 12.6 C 20 18.6 16.8 22.2 12 22.2 C 7.2 22.2 4 18.6 4 12.6 C 4 6.6 7.2 2.8 12 2.8 Z',
    eyeOffsetY: -0.2,
  },
  {
    id: 'pebble',
    label: 'Pebble',
    path: 'M 11.3 3.4 C 17.2 3.1 21.4 7 21 13.1 C 20.5 18.9 17 21.9 11.8 21.8 C 6 21.7 2.8 17.8 3.1 12.2 C 3.5 6.4 6.4 3.6 11.3 3.4 Z',
    eyeOffsetY: 0.2,
  },
  {
    id: 'cloud',
    label: 'Cloud',
    path: 'M 12 3.3 C 15.1 3.3 17.5 5 18.6 7.2 C 20.5 8.3 21.4 10.4 21.1 12.9 C 21.4 15.6 20.1 18.4 17.6 19.9 C 16 21.4 14.1 22 12 22 C 9.9 22 8 21.4 6.4 19.9 C 3.9 18.4 2.6 15.6 2.9 12.9 C 2.6 10.4 3.5 8.3 5.4 7.2 C 6.5 5 8.9 3.3 12 3.3 Z',
    eyeOffsetY: 0.3,
  },
  {
    id: 'clover',
    label: 'Clover',
    path: 'M 12 4 C 14.6 4 16.2 6 15.9 8.4 C 18.2 7.8 20.1 9.4 20.1 12 C 20.1 14.6 18.2 16.2 15.9 15.6 C 16.3 18 14.6 20 12 20 C 9.4 20 7.7 18 8.1 15.6 C 5.8 16.2 3.9 14.6 3.9 12 C 3.9 9.4 5.8 7.8 8.1 8.4 C 7.8 6 9.4 4 12 4 Z',
    eyeOffsetY: 0.6,
  },
  {
    id: 'droplet',
    label: 'Droplet',
    path: 'M 12 2.4 C 15.4 6.2 19.8 10.4 19.6 15 C 19.4 19.1 16.2 22 12 22 C 7.8 22 4.6 19.1 4.4 15 C 4.2 10.4 8.6 6.2 12 2.4 Z',
    eyeOffsetY: 0.8,
  },
  {
    id: 'hexagon',
    label: 'Hexagon',
    path: 'M 12 2.7 L 20.1 7.4 L 20.1 16.8 L 12 21.5 L 3.9 16.8 L 3.9 7.4 Z',
    eyeOffsetY: 0.2,
  },
  {
    id: 'starpuff',
    label: 'Star-Puff',
    path: 'M 12 1.9 C 13.1 1.9 13.7 4.5 14.4 6.1 C 15.1 7.6 16 8.4 17.7 8.3 C 19.3 8.2 21.4 8.9 21.4 10.2 C 21.4 11.5 19.3 12.2 17.7 12.4 C 16 12.6 15.1 13.4 14.4 14.9 C 13.7 16.5 13.1 19.3 12 19.3 C 10.9 19.3 10.3 16.5 9.6 14.9 C 8.9 13.4 8 12.6 6.3 12.4 C 4.7 12.2 2.6 11.5 2.6 10.2 C 2.6 8.9 4.7 8.2 6.3 8.3 C 8 8.4 8.9 7.6 9.6 6.1 C 10.3 4.5 10.9 1.9 12 1.9 Z',
    eyeOffsetY: 0.3,
  },
];

export const AGENT_EYE_SPECS: readonly AgentEyeSpec[] = [
  {
    id: 'oval',
    label: 'Classic Ovals',
    render: (eyeColor) => (
      <>
        <ellipse cx="8.9" cy="10.8" rx="2.35" ry="1.45" fill={eyeColor} />
        <ellipse cx="15.1" cy="10.8" rx="2.35" ry="1.45" fill={eyeColor} />
      </>
    ),
  },
  {
    id: 'dot',
    label: 'Cozy Dots',
    render: (eyeColor) => (
      <>
        <circle cx="9.0" cy="10.8" r="1.75" fill={eyeColor} />
        <circle cx="15.0" cy="10.8" r="1.75" fill={eyeColor} />
      </>
    ),
  },
  {
    id: 'tall',
    label: 'Tall Cute Pills',
    render: (eyeColor) => (
      <>
        <rect x="8.1" y="9.4" width="2.2" height="3.6" rx="1.1" fill={eyeColor} />
        <rect x="13.7" y="9.4" width="2.2" height="3.6" rx="1.1" fill={eyeColor} />
      </>
    ),
  },
  {
    id: 'sleepy',
    label: 'Sleepy Lines',
    render: (eyeColor) => (
      <>
        <rect x="7.3" y="10.4" width="3.8" height="1.7" rx="0.85" fill={eyeColor} />
        <rect x="12.9" y="10.4" width="3.8" height="1.7" rx="0.85" fill={eyeColor} />
      </>
    ),
  },
  {
    id: 'happy',
    label: 'Happy Arcs',
    render: (eyeColor) => (
      <>
        <path
          d="M 7.5 11.7 C 8.2 10 10.3 10 11 11.7"
          fill="none"
          stroke={eyeColor}
          strokeWidth="1.7"
          strokeLinecap="round"
        />
        <path
          d="M 13 11.7 C 13.7 10 15.8 10 16.5 11.7"
          fill="none"
          stroke={eyeColor}
          strokeWidth="1.7"
          strokeLinecap="round"
        />
      </>
    ),
  },
  {
    id: 'wink',
    label: 'Wink',
    render: (eyeColor) => (
      <>
        <ellipse cx="9.2" cy="11.2" rx="1.9" ry="1.4" fill={eyeColor} />
        <rect x="13.1" y="10.6" width="3.5" height="1.4" rx="0.7" fill={eyeColor} />
      </>
    ),
  },
  {
    id: 'brows',
    label: 'Expressive Brows',
    render: (eyeColor) => (
      <>
        <path
          d="M 6.9 9.8 C 7.8 9.1 9.4 9.1 10.4 9.8"
          fill="none"
          stroke={eyeColor}
          strokeWidth="1.1"
          strokeLinecap="round"
        />
        <path
          d="M 13.6 9.8 C 14.6 9.1 16.2 9.1 17.1 9.8"
          fill="none"
          stroke={eyeColor}
          strokeWidth="1.1"
          strokeLinecap="round"
        />
        <ellipse cx="8.9" cy="11.9" rx="1.7" ry="1.35" fill={eyeColor} />
        <ellipse cx="15.1" cy="11.9" rx="1.7" ry="1.35" fill={eyeColor} />
      </>
    ),
  },
  {
    id: 'sparkle',
    label: 'Sparkle Eyes',
    render: (eyeColor, bodyColor) => (
      <>
        <circle cx="9.0" cy="10.8" r="1.9" fill={eyeColor} />
        <circle cx="15.0" cy="10.8" r="1.9" fill={eyeColor} />
        <circle cx="8.4" cy="10.1" r="0.62" fill={bodyColor} />
        <circle cx="14.4" cy="10.1" r="0.62" fill={bodyColor} />
      </>
    ),
  },
];

/**
 * Curated art-palette exception: agent mascot colors are illustrated 2-color
 * identities (not UI surface/status semantic tokens), so they intentionally
 * live as a fixed palette instead of CSS variables; plugin avatar packs can
 * extend them through the `coordination.avatarPack` extension point.
 */
const DEFAULT_AGENT_PALETTE: AgentPaletteSpec = {
  id: 'lavender',
  label: 'Lavender',
  bodyColor: '#D9D7F8',
  eyeColor: '#2B276B',
};

export const AGENT_PALETTE_SPECS: readonly AgentPaletteSpec[] = [
  DEFAULT_AGENT_PALETTE,
  { id: 'mint', label: 'Mint', bodyColor: '#BDEBD7', eyeColor: '#13473D' },
  { id: 'coral', label: 'Coral', bodyColor: '#F9C5B6', eyeColor: '#5B2216' },
  { id: 'sky', label: 'Sky', bodyColor: '#BDE2FB', eyeColor: '#153A5E' },
  { id: 'butter', label: 'Butter', bodyColor: '#F7E394', eyeColor: '#4A3A0E' },
  { id: 'peach', label: 'Peach', bodyColor: '#FAD2A5', eyeColor: '#592C11' },
  { id: 'rose', label: 'Rose', bodyColor: '#F5C4D9', eyeColor: '#5A1B38' },
  { id: 'sage', label: 'Sage', bodyColor: '#C8DFC2', eyeColor: '#213E21' },
  { id: 'cobalt', label: 'Cobalt', bodyColor: '#A6C2FF', eyeColor: '#152552' },
  { id: 'amber', label: 'Amber', bodyColor: '#F6CA7B', eyeColor: '#4B2B0A' },
];

interface RegisteredAvatarPackShape {
  readonly bodies?: readonly AgentBodySpec[] | undefined;
  readonly eyes?: readonly AgentEyeSpec[] | undefined;
  readonly palettes?: readonly AgentPaletteSpec[] | undefined;
}

function mergeAvatarSpecs<T extends { readonly id: string }>(
  builtins: readonly T[],
  contributed: readonly (readonly T[] | undefined)[],
): { readonly list: readonly T[]; readonly byId: ReadonlyMap<string, T> } {
  const byId = new Map<string, T>();
  for (const item of builtins) {
    byId.set(item.id, item);
  }
  for (const items of contributed) {
    if (!items) continue;
    for (const item of items) {
      byId.set(item.id, item);
    }
  }
  return { list: [...byId.values()], byId };
}

/** Return built-in plus plugin-contributed `coordination.avatarPack` specs. */
export function listAgentAvatarSpecs(): {
  readonly bodies: readonly AgentBodySpec[];
  readonly eyes: readonly AgentEyeSpec[];
  readonly palettes: readonly AgentPaletteSpec[];
} {
  const point = getDefaultClientRuntime().extensions.points.avatarPack;
  const packs = point.resolved().map((entry) => entry.spec as RegisteredAvatarPackShape);
  if (packs.length === 0) {
    return {
      bodies: AGENT_BODY_SPECS,
      eyes: AGENT_EYE_SPECS,
      palettes: AGENT_PALETTE_SPECS,
    };
  }
  return {
    bodies: mergeAvatarSpecs(
      AGENT_BODY_SPECS,
      packs.map((p) => p.bodies),
    ).list,
    eyes: mergeAvatarSpecs(
      AGENT_EYE_SPECS,
      packs.map((p) => p.eyes),
    ).list,
    palettes: mergeAvatarSpecs(
      AGENT_PALETTE_SPECS,
      packs.map((p) => p.palettes),
    ).list,
  };
}

/**
 * Deterministic 32-bit FNV-1a hash so the same agent id always yields
 * the same body, eye, and 2-color palette.
 */
export function hashAgentSeed(seed: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function mixSeed(seed: number, salt: number): number {
  let x = (seed ^ salt) >>> 0;
  x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
  x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
  return (x ^ (x >>> 16)) >>> 0;
}

function pickSpec<T>(list: readonly T[], index: number, fallback: T): T {
  return list[index % list.length] ?? fallback;
}

const FALLBACK_BODY: AgentBodySpec = {
  id: 'blob',
  label: 'Round',
  path: 'M 12 4.5 C 16.9 4.5 20.2 8.1 20.2 13 C 20.2 17.9 16.9 21.5 12 21.5 C 7.1 21.5 3.8 17.9 3.8 13 C 3.8 8.1 7.1 4.5 12 4.5 Z',
  eyeOffsetY: 0,
};

const FALLBACK_EYE: AgentEyeSpec = {
  id: 'oval',
  label: 'Oval',
  render: (eyeColor) => (
    <>
      <ellipse cx="9.2" cy="11.2" rx="2.1" ry="1.3" fill={eyeColor} />
      <ellipse cx="14.8" cy="11.2" rx="2.1" ry="1.3" fill={eyeColor} />
    </>
  ),
};

const FALLBACK_PALETTE: AgentPaletteSpec = DEFAULT_AGENT_PALETTE;

function renderAgentExpression(
  expression: AgentAvatarExpression,
  eyeColor: string,
  bodyColor: string,
): React.ReactNode {
  switch (expression) {
    case 'closed':
      return (
        <>
          <path
            d="M 7.4 11.4 C 8.3 12.3 9.9 12.3 10.8 11.4"
            fill="none"
            stroke={eyeColor}
            strokeWidth="1.7"
            strokeLinecap="round"
          />
          <path
            d="M 13.2 11.4 C 14.1 12.3 15.7 12.3 16.6 11.4"
            fill="none"
            stroke={eyeColor}
            strokeWidth="1.7"
            strokeLinecap="round"
          />
        </>
      );
    case 'happy':
      return (
        <>
          <path
            d="M 7.3 12 C 8.1 10.2 10.2 10.2 11.1 12"
            fill="none"
            stroke={eyeColor}
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <path
            d="M 12.9 12 C 13.8 10.2 15.9 10.2 16.7 12"
            fill="none"
            stroke={eyeColor}
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </>
      );
    case 'wide':
      return (
        <>
          <circle cx="8.9" cy="10.8" r="2.25" fill={eyeColor} />
          <circle cx="15.1" cy="10.8" r="2.25" fill={eyeColor} />
          <circle cx="8.3" cy="10.1" r="0.72" fill={bodyColor} />
          <circle cx="14.5" cy="10.1" r="0.72" fill={bodyColor} />
        </>
      );
    case 'droopy':
      return (
        <>
          <ellipse cx="8.9" cy="11.7" rx="1.9" ry="1.3" fill={eyeColor} />
          <ellipse cx="15.1" cy="11.2" rx="1.9" ry="1.3" fill={eyeColor} />
          <path
            d="M 6.9 9.5 L 10.3 10.3"
            fill="none"
            stroke={eyeColor}
            strokeWidth="1.05"
            strokeLinecap="round"
          />
          <path
            d="M 17.1 8.9 L 13.7 9.7"
            fill="none"
            stroke={eyeColor}
            strokeWidth="1.05"
            strokeLinecap="round"
          />
        </>
      );
    case 'dizzy':
      return (
        <>
          <path
            d="M 7.1 10.2 L 10.7 13.8 M 10.7 10.2 L 7.1 13.8"
            fill="none"
            stroke={eyeColor}
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <path
            d="M 13.3 10.2 L 16.9 13.8 M 16.9 10.2 L 13.3 13.8"
            fill="none"
            stroke={eyeColor}
            strokeWidth="1.6"
            strokeLinecap="round"
          />
        </>
      );
    case 'default':
      return null;
  }
}

function clampLook(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-1, Math.min(1, value));
}

/**
 * Resolve an agent's deterministic 2-color appearance from its `id`,
 * applying any user customizations on top.
 */
export function resolveAgentAvatar(
  id: string,
  customization?: AgentAvatarCustomization,
): ResolvedAgentAvatar {
  const normalized = id.trim() || 'agent';
  const baseHash = hashAgentSeed(normalized);
  const { bodies, eyes, palettes } = listAgentAvatarSpecs();

  const defaultBody = pickSpec(bodies, baseHash, FALLBACK_BODY);
  const defaultEye = pickSpec(eyes, mixSeed(baseHash, 0x9e3779b9), FALLBACK_EYE);
  const defaultPalette = pickSpec(palettes, mixSeed(baseHash, 0x7f4a7c15), FALLBACK_PALETTE);

  const body =
    (customization?.body !== undefined ? bodies.find((item) => item.id === customization.body) : undefined) ??
    defaultBody;
  const eye =
    (customization?.eye !== undefined ? eyes.find((item) => item.id === customization.eye) : undefined) ??
    defaultEye;
  const palette =
    (customization?.palette !== undefined
      ? palettes.find((item) => item.id === customization.palette)
      : undefined) ?? defaultPalette;

  return {
    body,
    eye,
    palette,
    bodyColor: customization?.bodyColor?.trim() || palette.bodyColor,
    eyeColor: customization?.eyeColor?.trim() || palette.eyeColor,
  };
}

export interface AgentAvatarProps {
  /** Deterministic seed (profile id, participant id, or agent name). */
  readonly id: string;
  /** Rendered width and height in pixels (defaults to 28). */
  readonly size?: number | undefined;
  /** Animation mode (`bounce` by default). */
  readonly animation?: AgentAvatarAnimation | undefined;
  /** Optional user customization overrides. */
  readonly customization?: AgentAvatarCustomization | undefined;
  /** Shorthand overrides when passing direct props. */
  readonly body?: AgentBodyId | (string & {}) | undefined;
  readonly eye?: AgentEyeId | (string & {}) | undefined;
  readonly palette?: AgentPaletteId | (string & {}) | undefined;
  readonly bodyColor?: string | undefined;
  readonly eyeColor?: string | undefined;
  /** Lifecycle eye expression override; `default` keeps the eye personality spec. */
  readonly expression?: AgentAvatarExpression | undefined;
  /** Normalized [-1, 1] eye direction for subtle cursor/handoff gaze. */
  readonly look?: AgentAvatarLook | undefined;
  /** Accessible label; when omitted, the avatar is `aria-hidden="true"`. */
  readonly label?: string | undefined;
  readonly className?: string | undefined;
}

/**
 * Primitive 2-color procedural agent mascot.
 *
 * Deterministically picks body silhouette, eye style, and a 2-color palette
 * from `id`, and animates with a playful squash-and-stretch bounce.
 */
export function AgentAvatar({
  id,
  size = 28,
  animation = 'bounce',
  customization,
  body,
  eye,
  palette,
  bodyColor,
  eyeColor,
  expression = 'default',
  look,
  label,
  className,
}: AgentAvatarProps) {
  const reactId = useId();
  const resolved = resolveAgentAvatar(id, {
    body: body ?? customization?.body,
    eye: eye ?? customization?.eye,
    palette: palette ?? customization?.palette,
    bodyColor: bodyColor ?? customization?.bodyColor,
    eyeColor: eyeColor ?? customization?.eyeColor,
  });

  const lookScale = expression === 'happy' || expression === 'wide' || expression === 'droopy' ? 0.7 : 1;
  const showLook = look !== undefined && expression !== 'closed' && expression !== 'dizzy';
  const lookX = showLook ? Math.round(clampLook(look.x) * 1.1 * lookScale * 100) / 100 : 0;
  const lookY = showLook ? Math.round(clampLook(look.y) * 0.55 * lookScale * 100) / 100 : 0;

  // Stagger both phase and cadence per rendered instance so avatars never bounce in lockstep.
  const instanceHash = hashAgentSeed(`${id}:${reactId}`);
  const durationMs = AGENT_AVATAR_DURATION_MIN_MS + (instanceHash % AGENT_AVATAR_DURATION_SPREAD_MS);
  const delayMs = -(instanceHash % durationMs);

  const computedLabel = label !== undefined && expression !== 'default' ? `${label} (${expression})` : label;

  return (
    <span
      data-slot="agent-avatar"
      data-ui="agent-avatar"
      data-agent-id={id}
      data-body={resolved.body.id}
      data-eye={resolved.eye.id}
      data-expression={expression}
      data-animation={animation}
      aria-hidden={computedLabel === undefined ? true : undefined}
      style={{
        width: size,
        height: size,
        ['--dirijen-agent-duration' as string]: `${durationMs}ms`,
        ['--dirijen-agent-delay' as string]: `${delayMs}ms`,
      }}
      className={cn(
        'dirijen-agent-avatar inline-flex shrink-0 items-center justify-center select-none',
        animation === 'bounce' && 'dirijen-agent-bounce',
        animation === 'idle' && 'dirijen-agent-idle',
        className,
      )}
    >
      <svg
        viewBox="0 0 24 24"
        width={size}
        height={size}
        overflow="visible"
        aria-hidden={computedLabel === undefined ? true : undefined}
        role={computedLabel !== undefined ? 'img' : undefined}
        aria-label={computedLabel}
        className="block size-full overflow-visible"
      >
        {computedLabel !== undefined ? <title>{computedLabel}</title> : null}
        <g className="dirijen-agent-body-group">
          <path d={resolved.body.path} fill={resolved.bodyColor} />
          <g transform={`translate(0 ${resolved.body.eyeOffsetY})`}>
            <g className="dirijen-agent-eyes-group">
              {expression !== 'default' ? (
                <g transform={`translate(${lookX} ${lookY})`}>
                  {renderAgentExpression(expression, resolved.eyeColor, resolved.bodyColor)}
                </g>
              ) : (
                <g transform={`translate(${lookX} ${lookY})`}>
                  {resolved.eye.render(resolved.eyeColor, resolved.bodyColor)}
                </g>
              )}
            </g>
          </g>
        </g>
      </svg>
    </span>
  );
}
