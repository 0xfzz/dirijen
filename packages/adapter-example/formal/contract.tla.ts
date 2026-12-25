/**
 * DIRECT — exercises `packages/adapter-example/src/index.ts`
 * (`createExampleAdapter`) and its `src/descriptor.ts` identity/capability
 * constants.
 *
 * State: `optionsCase` selects the default or custom adapter settings.
 * Bounds: 2 option presets.
 * No constraints or symmetry reductions.
 * Exclusions: async generator event stream (`run()`), probe I/O, host registration.
 */
import { createExampleAdapter } from '../src/index.ts';

type Case = 'default' | 'custom';

let optionsCase: Case = 'default';

export const chooseOptions = (next: Case) => {
  optionsCase = next;
};

const adapter = () =>
  optionsCase === 'default'
    ? createExampleAdapter()
    : createExampleAdapter({ binary: 'custom-agent', argv: ['--flag'] });

export const exampleAdapterShape = () => {
  const value = adapter();
  return (
    value.id === 'example' &&
    value.name.length > 0 &&
    value.tier === 'T2' &&
    value.capabilities.streaming === true &&
    value.capabilities.resume === true &&
    typeof value.run === 'function'
  );
};
