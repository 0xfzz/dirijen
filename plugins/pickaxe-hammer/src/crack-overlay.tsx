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

export function CrackOverlay({
  stage,
  strikeId,
  mending,
}: {
  readonly stage: number;
  readonly strikeId: number;
  readonly mending: boolean;
}) {
  if (stage <= 0) return null;

  const webOpacity = mending ? 0 : Math.min(0.95, 0.28 + stage * 0.08);
  const branches = CRACK_BRANCHES.filter((branch) => stage >= branch.minStage);

  return (
    <div
      data-slot="crack-overlay"
      data-crack-stage={stage}
      className={`pointer-events-none absolute inset-0 overflow-hidden transition-all duration-500 ease-out ${
        mending ? 'scale-[1.01] opacity-0' : 'opacity-100'
      }`}
    >
      <div
        key={strikeId > 0 ? `jolt-${strikeId}` : 'idle'}
        className={strikeId > 0 && !mending ? 'pickaxe-shake-active absolute inset-0' : 'absolute inset-0'}
      >
        <svg
          data-slot="custom-graphic"
          viewBox="0 0 1000 700"
          preserveAspectRatio="none"
          className="h-full w-full transition-opacity duration-300"
          style={{ opacity: webOpacity }}
        >
          <title>Screen fracture cracks</title>
          {/* Thin light highlight offset so cracks read cleanly on both dark & light themes */}
          <g transform="translate(1.5, 1.5)">
            {branches.map((branch) => (
              <path
                key={`edge-${branch.d}`}
                d={branch.d}
                strokeWidth={Math.max(1.1, branch.width * 0.6)}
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
                strokeWidth={branch.width}
                className="pickaxe-crack-core"
              />
            ))}
          </g>
        </svg>
      </div>
    </div>
  );
}
