import { cn } from '@dirijen/web-sdk/ui/utils';

interface CrackBranch {
  readonly minStage: number;
  readonly width: number;
  readonly d: string;
}

/**
 * Radial jagged fissures grouped by stage 1..9 so early hits crack the center
 * and late hits web across nearly the entire pane without ever shattering.
 */
const CRACK_BRANCHES: readonly CrackBranch[] = [
  // Stage 1-2: initial impact fractures around center (500, 336)
  { minStage: 1, width: 3.4, d: 'M500 336 L472 312 L456 320 L432 292' },
  { minStage: 1, width: 3.2, d: 'M500 336 L526 356 L516 376 L544 402' },
  { minStage: 1, width: 3.0, d: 'M500 336 L528 308 L552 316 L576 286' },
  { minStage: 2, width: 3.0, d: 'M500 336 L474 364 L448 358 L422 388' },
  { minStage: 2, width: 2.2, d: 'M472 312 L482 280 L468 258' },

  // Stage 3-4: spreading mid-screen branches
  { minStage: 3, width: 2.8, d: 'M432 292 L386 254 L362 266 L318 220' },
  { minStage: 3, width: 2.8, d: 'M544 402 L588 442 L614 432 L658 476' },
  { minStage: 3, width: 2.4, d: 'M576 286 L628 248 L644 260 L694 214' },
  { minStage: 4, width: 2.6, d: 'M422 388 L372 426 L354 414 L302 464' },
  { minStage: 4, width: 2.0, d: 'M500 336 L496 270 L512 242 L494 198' },
  { minStage: 4, width: 2.0, d: 'M500 336 L508 404 L492 436 L514 486' },

  // Stage 5-6: deep cracks approaching pane corners + spiderweb cross-links
  { minStage: 5, width: 2.4, d: 'M318 220 L256 178 L234 190 L164 134 L112 104' },
  { minStage: 5, width: 2.4, d: 'M694 214 L758 172 L784 186 L856 128 L918 96' },
  { minStage: 5, width: 2.2, d: 'M386 254 L434 224 L482 280 L542 252 L598 272' },
  { minStage: 6, width: 2.4, d: 'M658 476 L724 522 L750 510 L822 568 L896 608' },
  { minStage: 6, width: 2.4, d: 'M302 464 L236 512 L212 498 L142 562 L78 604' },
  { minStage: 6, width: 1.9, d: 'M404 406 L468 442 L532 426 L590 452' },

  // Stage 7-8: heavy perimeter splintering & tension webs
  { minStage: 7, width: 2.2, d: 'M494 198 L478 134 L504 92 L488 28' },
  { minStage: 7, width: 2.2, d: 'M514 486 L530 552 L506 604 L524 672' },
  { minStage: 7, width: 2.0, d: 'M362 266 L296 310 L214 302 L128 338 L42 324' },
  { minStage: 8, width: 2.0, d: 'M644 260 L718 308 L802 296 L886 340 L968 326' },
  { minStage: 8, width: 1.8, d: 'M256 178 L218 242 L262 292 L228 364 L268 424' },
  { minStage: 8, width: 1.8, d: 'M758 172 L794 238 L746 296 L788 370 L742 436' },

  // Stage 9: maximum edge fractures (stays just short of breaking apart)
  { minStage: 9, width: 2.1, d: 'M164 134 L132 72 L96 22' },
  { minStage: 9, width: 2.1, d: 'M856 128 L892 68 L938 18' },
  { minStage: 9, width: 2.1, d: 'M822 568 L874 624 L944 676' },
  { minStage: 9, width: 2.1, d: 'M142 562 L92 622 L28 674' },
  { minStage: 9, width: 1.7, d: 'M348 164 L418 142 L478 134 L558 148 L644 166' },
  { minStage: 9, width: 1.7, d: 'M338 548 L426 570 L530 552 L614 574 L696 544' },
];

/** Row-sized fissures: same 1..9 escalation, but legible in a ~44px sidebar row. */
const COMPACT_CRACK_BRANCHES: readonly CrackBranch[] = [
  { minStage: 1, width: 1.4, d: 'M120 22 L110 16 L98 18 L88 12' },
  { minStage: 1, width: 1.2, d: 'M120 22 L130 28 L142 25 L152 32' },
  { minStage: 2, width: 1.2, d: 'M120 22 L132 15 L146 17 L158 10' },
  { minStage: 2, width: 1.1, d: 'M120 22 L108 29 L94 27 L82 34' },
  { minStage: 3, width: 1.1, d: 'M88 12 L72 6 L62 9 L48 2' },
  { minStage: 3, width: 1.1, d: 'M152 32 L168 38 L180 35 L194 42' },
  { minStage: 4, width: 1, d: 'M120 22 L118 10 L124 6 L116 1' },
  { minStage: 4, width: 1, d: 'M120 22 L122 34 L116 39 L124 43' },
  { minStage: 5, width: 1, d: 'M48 2 L28 7 L18 3 L2 9' },
  { minStage: 5, width: 1, d: 'M194 42 L212 36 L224 40 L238 34' },
  { minStage: 6, width: 0.9, d: 'M72 6 L66 18 L52 22 L44 32' },
  { minStage: 6, width: 0.9, d: 'M168 38 L174 26 L188 22 L196 12' },
  { minStage: 7, width: 0.9, d: 'M110 16 L96 8 L84 10 L74 0' },
  { minStage: 7, width: 0.9, d: 'M130 28 L144 36 L156 34 L166 44' },
  { minStage: 8, width: 0.8, d: 'M18 3 L10 14 L18 24 L8 34 L16 43' },
  { minStage: 8, width: 0.8, d: 'M224 40 L232 29 L224 19 L234 9 L226 1' },
  { minStage: 9, width: 0.9, d: 'M28 7 L14 0 L2 5' },
  { minStage: 9, width: 0.9, d: 'M212 36 L228 43 L240 38' },
  { minStage: 9, width: 0.8, d: 'M52 22 L34 18 L20 24 L2 20' },
  { minStage: 9, width: 0.8, d: 'M188 22 L206 18 L220 24 L238 20' },
];

export function CrackOverlay({
  stage,
  strikeId,
  mending,
  compact = false,
}: {
  readonly stage: number;
  readonly strikeId: number;
  readonly mending: boolean;
  readonly compact?: boolean;
}) {
  if (stage <= 0) return null;

  const webOpacity = mending ? 0 : Math.min(0.95, 0.28 + stage * 0.08);
  const branches = (compact ? COMPACT_CRACK_BRANCHES : CRACK_BRANCHES).filter(
    (branch) => stage >= branch.minStage,
  );

  return (
    <div
      data-slot="crack-overlay"
      data-crack-stage={stage}
      data-compact={compact ? 'true' : undefined}
      className={cn(
        'pointer-events-none absolute inset-0 overflow-hidden transition-all duration-500 ease-out',
        mending ? 'scale-[1.01] opacity-0' : 'opacity-100',
      )}
    >
      <div
        key={strikeId > 0 ? `jolt-${strikeId}` : 'idle'}
        className={
          strikeId > 0 && !mending
            ? `${compact ? 'pickaxe-row-shake-active' : 'pickaxe-shake-active'} absolute inset-0`
            : 'absolute inset-0'
        }
      >
        <svg
          data-slot="custom-graphic"
          viewBox={compact ? '0 0 240 44' : '0 0 1000 700'}
          preserveAspectRatio="none"
          className="h-full w-full opacity-(--crack-opacity) transition-opacity duration-300"
          style={{ '--crack-opacity': String(webOpacity) } as React.CSSProperties}
        >
          <title>{compact ? 'Session row fracture cracks' : 'Screen fracture cracks'}</title>
          {/* Thin light highlight offset so cracks read cleanly on both dark & light themes */}
          <g transform={compact ? 'translate(0.4, 0.4)' : 'translate(1.5, 1.5)'}>
            {branches.map((branch) => (
              <path
                key={`edge-${branch.d}`}
                d={branch.d}
                strokeWidth={Math.max(compact ? 0.5 : 1.1, branch.width * 0.6)}
                className="pickaxe-crack-edge"
              />
            ))}
          </g>

          {/* Primary jagged crack lines */}
          <g>
            {branches.map((branch) => (
              <path
                key={`core-${branch.d}`}
                d={branch.d}
                strokeWidth={branch.width * (compact ? 0.75 : 1)}
                className="pickaxe-crack-core"
              />
            ))}
          </g>
        </svg>
      </div>
    </div>
  );
}
