import tseslint from 'typescript-eslint';

export default [
  { ignores: ['**/dist/**', '**/.expo/**', '**/node_modules/**', '.tmp/**', 'outputs/**', '.pnpm-store/**'] },
  ...tseslint.configs.recommended,
];
