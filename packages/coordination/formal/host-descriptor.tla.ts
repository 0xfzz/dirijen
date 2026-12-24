/**
 * DIRECT — exercises `packages/coordination/src/host-descriptor.ts`
 * (`parseCoordHostDescriptor`) extracted from `host.ts` so the descriptor
 * validation contract can be model-checked without `node:fs`/`node:crypto`.
 *
 * State: `descriptorProbe` selects one parsed JSON descriptor shape.
 * Actions: `chooseDescriptorProbe`.
 * Bounds: 13 literal descriptor shapes.
 * Properties: valid version-1 descriptors with numeric pid, mode
 * web|daemon, transport unix|pipe|tcp, string endpoint and numeric startedAt
 * are accepted with all fields preserved; optional webUrl is included only
 * when it is a string (empty string included, non-string omitted); any wrong
 * version/type/enum, null, or array is rejected with `null`.
 * Exclusions: file existence/read/parse errors in `host.ts` (modeled by the
 * host lifecycle model), atomic descriptor writes, socket-path hashing.
 * @covers packages/coordination/src/host-descriptor.ts
 */
import { parseCoordHostDescriptor } from '../src/host-descriptor.ts';

type DescriptorProbe =
  | 'valid_full'
  | 'valid_no_weburl'
  | 'valid_empty_weburl'
  | 'valid_numeric_weburl_omitted'
  | 'invalid_version'
  | 'missing_pid'
  | 'string_pid'
  | 'bad_mode'
  | 'bad_transport'
  | 'bad_endpoint'
  | 'bad_started_at'
  | 'null_value'
  | 'array_value';

let descriptorProbe: DescriptorProbe = 'valid_full';

export const chooseDescriptorProbe = (next: DescriptorProbe) => {
  descriptorProbe = next;
};

const rawForProbe = (probe: DescriptorProbe): unknown => {
  const valid = {
    version: 1,
    pid: 42,
    mode: 'daemon',
    transport: 'unix',
    endpoint: '/tmp/coord.sock',
    startedAt: 100,
  };
  if (probe === 'valid_full') return { ...valid, webUrl: 'http://localhost:3000' };
  if (probe === 'valid_no_weburl') return valid;
  if (probe === 'valid_empty_weburl') return { ...valid, webUrl: '' };
  if (probe === 'valid_numeric_weburl_omitted') return { ...valid, webUrl: 17 };
  if (probe === 'invalid_version') return { ...valid, version: 2 };
  if (probe === 'missing_pid') return { ...valid, pid: undefined };
  if (probe === 'string_pid') return { ...valid, pid: '42' };
  if (probe === 'bad_mode') return { ...valid, mode: 'cli' };
  if (probe === 'bad_transport') return { ...valid, transport: 'ws' };
  if (probe === 'bad_endpoint') return { ...valid, endpoint: 7 };
  if (probe === 'bad_started_at') return { ...valid, startedAt: 'yesterday' };
  if (probe === 'null_value') return null;
  return [valid];
};

const oracle = (probe: DescriptorProbe): { readonly valid: boolean; readonly webUrl: string | undefined } => {
  if (
    probe === 'invalid_version' ||
    probe === 'missing_pid' ||
    probe === 'string_pid' ||
    probe === 'bad_mode' ||
    probe === 'bad_transport' ||
    probe === 'bad_endpoint' ||
    probe === 'bad_started_at' ||
    probe === 'null_value' ||
    probe === 'array_value'
  ) {
    return { valid: false, webUrl: undefined };
  }
  if (probe === 'valid_full') return { valid: true, webUrl: 'http://localhost:3000' };
  if (probe === 'valid_empty_weburl') return { valid: true, webUrl: '' };
  return { valid: true, webUrl: undefined };
};

export const descriptorValidationMatchesOracle = () => {
  const parsed = parseCoordHostDescriptor(rawForProbe(descriptorProbe));
  const expected = oracle(descriptorProbe);
  if (!expected.valid) return parsed === null;
  if (parsed === null) return false;
  if (parsed.version !== 1) return false;
  if (parsed.pid !== 42) return false;
  if (parsed.mode !== 'daemon') return false;
  if (parsed.transport !== 'unix') return false;
  if (parsed.endpoint !== '/tmp/coord.sock') return false;
  if (parsed.startedAt !== 100) return false;
  if (expected.webUrl === undefined) return !('webUrl' in parsed);
  return parsed.webUrl === expected.webUrl;
};

export const nonStringWebUrlIsNeverPresent = () =>
  !('webUrl' in (parseCoordHostDescriptor(rawForProbe('valid_numeric_weburl_omitted')) ?? {}));

export const malformedDescriptorsAlwaysReturnNull = () =>
  parseCoordHostDescriptor(null) === null &&
  parseCoordHostDescriptor([1, 2]) === null &&
  parseCoordHostDescriptor('descriptor') === null &&
  parseCoordHostDescriptor(42) === null;
