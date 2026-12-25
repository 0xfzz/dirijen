/**
 * `components.json` validation and workspace SDK-root discovery.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { LintViolation } from './shadcn-types.ts';

export function validateComponentsConfig(rootDir: string): LintViolation[] {
  const file = 'components.json';
  const fullPath = join(rootDir, file);
  const violations: LintViolation[] = [];

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(readFileSync(fullPath, 'utf8')) as Record<string, unknown>;
  } catch (error) {
    return [
      {
        file,
        line: 1,
        rule: 'shadcn/components-json',
        message: `Unable to read components.json: ${error instanceof Error ? error.message : String(error)}`,
      },
    ];
  }

  if (parsed['style'] !== 'new-york') {
    violations.push({ file, line: 1, rule: 'shadcn/components-json', message: 'style must be "new-york".' });
  }
  if (parsed['iconLibrary'] !== 'phosphor') {
    violations.push({
      file,
      line: 1,
      rule: 'shadcn/components-json',
      message: 'iconLibrary must be "phosphor".',
    });
  }
  const tailwind = (parsed['tailwind'] ?? {}) as Record<string, unknown>;
  if (tailwind['cssVariables'] !== true || tailwind['baseColor'] !== 'neutral' || tailwind['prefix'] !== '') {
    violations.push({
      file,
      line: 1,
      rule: 'shadcn/components-json',
      message: 'tailwind config must use neutral baseColor, cssVariables: true, and prefix: "".',
    });
  }
  const aliases = (parsed['aliases'] ?? {}) as Record<string, unknown>;
  const componentsAlias = typeof aliases['components'] === 'string' ? aliases['components'] : '';
  const uiAlias = typeof aliases['ui'] === 'string' ? aliases['ui'] : '';
  const utilsAlias = typeof aliases['utils'] === 'string' ? aliases['utils'] : '';
  const standardAliases =
    componentsAlias === '@/components' && uiAlias === '@/components/ui' && utilsAlias === '@/lib/utils';
  const resolvedWorkspaceAliases =
    componentsAlias !== '' &&
    uiAlias !== '' &&
    utilsAlias !== '' &&
    existsSync(join(rootDir, componentsAlias)) &&
    existsSync(join(rootDir, uiAlias));
  if (!standardAliases && !resolvedWorkspaceAliases) {
    violations.push({
      file,
      line: 1,
      rule: 'shadcn/components-json',
      message:
        'aliases must map @/components, @/components/ui, and @/lib/utils (or existing workspace directories).',
    });
  }

  return violations;
}

export function resolveSdkRoot(rootDir: string, explicit?: string): string | undefined {
  if (explicit !== undefined) return explicit;
  const sibling = join(rootDir, '..', 'web-sdk');
  return existsSync(join(sibling, 'src', 'ui', 'components', 'ui')) ? sibling : undefined;
}
