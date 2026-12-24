/**
 * DIRECT — exercises the runtime prompt-block compatibility surface in
 * `packages/runtime/src/prompt-block.ts` and verifies it re-exports the shared
 * `@dirijen/protocol/prompt-block` implementation.
 *
 * State: selected check scenario (`render`, `parse`, `append_validation`,
 * `invalid_tag`) and result.
 * Bounds: 4 scenarios.
 * Properties: the runtime barrel exposes the same builders as protocol;
 * rendered blocks round-trip through parsing; malformed tags and cross-parent
 * appends are rejected.
 * Exclusions: prompt-block XML parsing internals outside the exercised cases
 * (protocol owns them), UI preview rendering.
 * @covers packages/runtime/src/prompt-block.ts
 */
import {
  parseDirijenPromptBlock,
  createDirijenBlockPrompt as protocolBlock,
  createDirijenCustomBlock as protocolCustom,
} from '@dirijen/protocol/prompt-block';
import {
  createDirijenBlockPrompt,
  createDirijenCustomBlock,
  parseDirijenPromptBlock as runtimeParse,
} from '../src/prompt-block.ts';

type Scenario = 'render' | 'parse' | 'append_validation' | 'invalid_tag';

let scenario: Scenario = 'render';
let promptBlockResult: 'idle' | 'ok' | 'fail' = 'idle';

export const choosePromptBlockScenario = (next: Scenario) => {
  scenario = next;
  promptBlockResult = 'idle';
};

export const runPromptBlockCheck = () => {
  let ok =
    createDirijenBlockPrompt === protocolBlock &&
    createDirijenCustomBlock === protocolCustom &&
    runtimeParse === parseDirijenPromptBlock;
  if (scenario === 'render') {
    const block = createDirijenBlockPrompt('demo', { attributes: { scope: 'cwd' } });
    const child = createDirijenCustomBlock(block, 'instruction', { body: 'hello' });
    block.append(child);
    const rendered = block.render();
    ok =
      ok &&
      rendered.includes('<dirijen_demo scope="cwd">') &&
      rendered.includes('<instruction>') &&
      rendered.includes('hello') &&
      rendered.includes('</instruction>');
  } else if (scenario === 'parse') {
    const block = createDirijenBlockPrompt('demo', { note: 'n' });
    createDirijenCustomBlock(block, 'instruction', { body: 'body' });
    const parsed = runtimeParse(block.render());
    ok = ok && parsed !== null && parsed.slug === 'demo' && parsed.children[0]?.tag === 'instruction';
  } else if (scenario === 'append_validation') {
    let refused = false;
    try {
      const left = createDirijenBlockPrompt('left');
      const right = createDirijenBlockPrompt('right');
      const child = createDirijenCustomBlock(right, 'instruction', { body: 'x' });
      left.append(child);
    } catch {
      refused = true;
    }
    ok = ok && refused;
  } else {
    let failed = false;
    try {
      createDirijenBlockPrompt('bad slug!');
    } catch {
      failed = true;
    }
    ok = ok && failed;
  }
  promptBlockResult = ok ? 'ok' : 'fail';
};

export const promptBlockContractHolds = () => promptBlockResult !== 'fail';
