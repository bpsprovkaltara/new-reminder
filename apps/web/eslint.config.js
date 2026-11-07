//  @ts-check

import { tanstackConfig } from '@tanstack/eslint-config'

export default [
  ...tanstackConfig,
  {
    rules: {
      'import/no-cycle': 'off',
      'import/order': 'off',
      'sort-imports': 'off',
      '@typescript-eslint/array-type': 'off',
      '@typescript-eslint/require-await': 'off',
      'pnpm/json-enforce-catalog': 'off',
    },
  },
  {
    ignores: ['eslint.config.js', 'prettier.config.js'],
  },
  {
    // Salinan registry DS (ADR 0003 repo DS): di-lint & dites di repo DS, jangan diedit di sini.
    ignores: [
      'src/components/ui/**',
      'src/components/patterns/**',
      'src/hooks/use-toast.ts',
      'src/lib/utils.ts',
    ],
  },
]
