/**
 * Architecture boundaries as ESLint configuration (technical plan section 2).
 *
 *   - src/core is the git and service layer: it never imports from src/ui or src/settings, and it
 *     only imports types from `obsidian` (no runtime values: no DOM, no Obsidian classes).
 *   - src/ui talks to the core through RepoStore and the services, never to src/core/git directly.
 *
 * Kept in its own module so that the lint tests can run exactly these rules.
 */

/** @type {import('eslint').Linter.Config[]} */
export const boundaryConfigs = [
  {
    name: 'multi-git/core-boundaries',
    files: ['src/core/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: 'obsidian',
              allowTypeImports: true,
              message: 'src/core has no runtime dependency on Obsidian: import types only (`import type`) or pass plain values in.',
            },
          ],
          patterns: [
            { group: ['**/ui', '**/ui/**'], message: 'src/core must not import from src/ui: the core knows nothing about the user interface.' },
            {
              group: ['**/settings', '**/settings/**'],
              message: 'src/core must not import from src/settings: pass the values it needs in as plain arguments.',
            },
          ],
        },
      ],
    },
  },
  {
    name: 'multi-git/ui-boundaries',
    files: ['src/ui/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/core/git', '**/core/git/**'],
              message: 'src/ui must not use src/core/git directly: go through RepoStore and the services in src/core.',
            },
          ],
        },
      ],
    },
  },
];
