/**
 * Keeps the OpenUI library affordable in the browser bundle: extras Dirijen does
 * not offer are swapped for small stand-ins, and the stylesheet drops the parts
 * for OpenUI's own chat application.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const STAND_INS = {
  // Code belongs in Markdown, so no highlighter: CodeBlock is not offered.
  'react-syntax-highlighter': `import { createElement } from 'react';
export const Prism = ({ children }) => createElement('pre', null, createElement('code', null, children));`,
  'react-syntax-highlighter/dist/cjs/styles/prism/index.js':
    'export const oneLight = {}; export const vscDarkPlus = {};',
  // Maths typesetting is about 260 KB of KaTeX.
  'rehype-katex': 'export default function noMath() {}',
  'remark-math': 'export default function noMath() {}',
  // The icon set would add some 1,600 chunk files.
  'lucide-react/dynamicIconImports.mjs': 'export default {};',
};

/** Styles of OpenUI's chat shell, which Dirijen never mounts. */
const CHAT_SHELL_SHEETS = new Set([
  'index.css',
  'agentInterface.css',
  'modelSwitcher.css',
  'toolCall.css',
  'toolResult.css',
  'dotMatrixLoader.css',
]);

function componentStyles(indexPath) {
  const dir = dirname(indexPath);
  return readdirSync(dir)
    .filter((file) => file.endsWith('.css') && !CHAT_SHELL_SHEETS.has(file))
    .sort((a, b) => a.localeCompare(b))
    .map((file) => readFileSync(join(dir, file), 'utf8'))
    .join('\n');
}

export function createOpenUiPlugin() {
  return {
    name: 'openui-slim',
    setup(builder) {
      builder.onResolve(
        { filter: /^(react-syntax-highlighter|rehype-katex|remark-math|lucide-react\/dynamicIconImports)/ },
        (args) =>
          args.importer.includes('@openuidev') && Object.hasOwn(STAND_INS, args.path)
            ? { path: args.path, namespace: 'openui-stand-in' }
            : undefined,
      );
      builder.onLoad({ filter: /.*/, namespace: 'openui-stand-in' }, (args) => ({
        contents: STAND_INS[args.path],
        loader: 'js',
      }));
      builder.onLoad(
        { filter: /@openuidev[\\/]react-ui[\\/]dist[\\/]layered[\\/]styles[\\/]index\.css$/ },
        (args) => ({ contents: componentStyles(args.path), loader: 'text' }),
      );
    },
  };
}
