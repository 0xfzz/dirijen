import { expect, test } from 'bun:test';
import { planStateFindings } from './plan-state.ts';

interface Parts {
  readonly status?: string;
  readonly version?: string;
  readonly covers?: string;
  readonly task?: string;
  readonly automated?: string;
}

const plan = ({
  status = 'done',
  version = 'v2',
  covers = '`B-01`',
  task = '[x] Done',
  automated = '[x]',
}: Parts) => `---
status: ${status}   # comment
version: ${version}
---
## Review card
| \`B-01\` | broken |
## Tasks
| \`T-01\` | 1 | Fix | ${covers} | file | \`${task}\` | cmd |
## Checks
**Automated**
- ${automated} tests
**You check**
- [ ] look at it
## Changelog
| \`v2\` | now |
| \`v1\` | before |
`;

test('a consistent plan passes with the manual checks still open', () => {
  expect(planStateFindings(plan({}))).toEqual([]);
});

test('each contradiction is reported', () => {
  const only = (parts: Parts): string => {
    const findings = planStateFindings(plan(parts));
    expect(findings).toHaveLength(1);
    return findings[0] ?? '';
  };
  expect(only({ status: 'executed' })).toContain('"executed"');
  expect(only({ version: 'v1' })).toContain('"v2"');
  expect(only({ covers: 'none' })).toContain('B-01');
  expect(only({ task: '[ ] Pending' })).toContain('T-01');
  expect(only({ automated: '[ ]' })).toContain('1 automated');
});

test('open work is fine before the plan is done', () => {
  const executing = plan({ status: 'executing', task: '[~] In Progress', automated: '[ ]' });
  expect(planStateFindings(executing)).toEqual([]);
});

test('ranges cover the IDs between their ends', () => {
  const ranged = plan({ covers: '`B-01`–`B-03`' }).replace('| `B-01` | broken |', '| `B-02` | broken |');
  expect(planStateFindings(ranged)).toEqual([]);
});

test('documents without a review card, or with one only inside a code fence, are ignored', () => {
  expect(planStateFindings('# Notes\n')).toEqual([]);
  expect(planStateFindings(`\`\`\`\`markdown\n${plan({ status: 'nope' })}\`\`\`\`\n`)).toEqual([]);
});
