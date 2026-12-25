export interface AquariumPalette {
  readonly waterTop: string;
  readonly waterDeep: string;
  readonly surfaceLine: string;
  readonly sunbeam: string;
  readonly sand: string;
  readonly pebble: string;
  readonly pellet: string;
  readonly bubble: string;
  readonly eye: string;
  readonly eyePupil: string;
  readonly fishColors: readonly string[];
  readonly crabColors: readonly string[];
  readonly jellyColors: readonly string[];
  readonly seahorseColors: readonly string[];
  readonly plantColors: readonly string[];
  readonly coralColors: readonly string[];
}

export function pickColor(colors: readonly string[], index: number, fallback: string): string {
  return colors[index] ?? colors[0] ?? fallback;
}
