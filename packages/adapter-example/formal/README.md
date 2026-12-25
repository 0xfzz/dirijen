# adapter-example formal models

- `contract.tla.ts` (**DIRECT**) — exercises `src/index.ts` (`createExampleAdapter`) for default and custom launch options against `src/descriptor.ts` constants. State: `optionsCase` (2 presets). Property: adapter id/name/tier/capabilities/run shape match the contract. Exclusions: async generator event stream and probe I/O (covered by property tests); manifest/descriptor parity (`test/descriptor.test.ts`). Result: 2 distinct states, pass.
