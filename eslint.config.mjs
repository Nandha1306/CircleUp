import tseslint from 'typescript-eslint';

export default [
  { ignores: ['**/dist/**', '**/.expo/**', '**/node_modules/**', '.tmp/**'] },
  ...tseslint.configs.recommended,
];
