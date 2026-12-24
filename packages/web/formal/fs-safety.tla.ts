/**
 * DIRECT — exercises `packages/web/src/server/files/fs-safety.ts` re-exporting
 * the containment and relative-subpath rules (`isPathInside`,
 * `splitSafeSubpath`, implemented in `files-policy.ts`).
 *
 * State: `lastCase` selects a path scenario; `caseHolds` records the evaluated
 * result in the action.
 * Bounds: fixed literal root/candidate/relative paths.
 * Properties: containment is equality or a strict boundary child, including
 * filesystem root `/`; prefix collisions like `/root2` are not inside; subpaths
 * reject NUL, backslash, leading/trailing slash, empty/dot/dotdot segments and
 * forbidden segments; allowed empty maps to `[]`; ordinary nested relative
 * paths normalize.
 * Exclusions: realpath/stat/open I/O, O_NOFOLLOW/O_NONBLOCK open errors,
 * bounded reads, platform path separator differences beyond `/`.
 */
import { isPathInside, splitSafeSubpath } from '../src/server/files/fs-safety.ts';

type CaseId =
  | 'inside_equal'
  | 'inside_child'
  | 'inside_root_child'
  | 'inside_root_equal'
  | 'inside_prefix_collision'
  | 'inside_parent_false'
  | 'inside_sibling_false'
  | 'subpath_nested'
  | 'subpath_empty_allowed'
  | 'subpath_empty_rejected'
  | 'subpath_dot'
  | 'subpath_dotdot'
  | 'subpath_leading_slash'
  | 'subpath_trailing_slash'
  | 'subpath_backslash'
  | 'subpath_nul'
  | 'subpath_forbidden';

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const evaluate = (id: CaseId): boolean => {
  if (id === 'inside_equal') return isPathInside('/workspace/root', '/workspace/root');
  if (id === 'inside_child') return isPathInside('/workspace/root', '/workspace/root/src/app.ts');
  if (id === 'inside_root_child') return isPathInside('/', '/etc/passwd');
  if (id === 'inside_root_equal') return isPathInside('/', '/') && !isPathInside('/workspace', '/');
  if (id === 'inside_prefix_collision') return !isPathInside('/workspace/root', '/workspace/root2');
  if (id === 'inside_parent_false') return !isPathInside('/workspace/root', '/workspace');
  if (id === 'inside_sibling_false') return !isPathInside('/workspace/root', '/workspace/other');
  if (id === 'subpath_nested') return splitSafeSubpath('src/app.ts')?.join('|') === 'src|app.ts';
  if (id === 'subpath_empty_allowed') return splitSafeSubpath('')?.length === 0;
  if (id === 'subpath_empty_rejected') {
    return splitSafeSubpath('', { allowEmpty: false }) === null;
  }
  if (id === 'subpath_dot') return splitSafeSubpath('./app.ts') === null && splitSafeSubpath('a/.') === null;
  if (id === 'subpath_dotdot')
    return splitSafeSubpath('../etc/passwd') === null && splitSafeSubpath('a/../b') === null;
  if (id === 'subpath_leading_slash') return splitSafeSubpath('/src/app.ts') === null;
  if (id === 'subpath_trailing_slash') return splitSafeSubpath('src/') === null;
  if (id === 'subpath_backslash') return splitSafeSubpath('foo\\bar') === null;
  if (id === 'subpath_nul') return splitSafeSubpath('foo\0bar') === null;
  return (
    splitSafeSubpath('.git/config', { forbidSegments: new Set(['.git']) }) === null &&
    splitSafeSubpath('src/.git/config', { forbidSegments: new Set(['.git']) }) === null &&
    splitSafeSubpath('src/config', { forbidSegments: new Set(['.git']) })?.join('|') === 'src|config'
  );
};

export const checkFsSafetyCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const fsSafetyCasesHold = () => lastCase === 'none' || caseHolds;
