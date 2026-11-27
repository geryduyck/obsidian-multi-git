import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig, globalIgnores } from 'eslint/config';
import obsidianmd from 'eslint-plugin-obsidianmd';
import simpleImportSort from 'eslint-plugin-simple-import-sort';
import globals from 'globals';

import { boundaryConfigs } from './scripts/lib/eslint-boundaries.mjs';

const tsconfigRootDir = dirname(fileURLToPath(import.meta.url));

export default defineConfig([
  globalIgnores([
    'node_modules/',
    'coverage/',
    'main.js',
    'styles.css',
    'release/',
    'package-lock.json',
    '**/*test-vault*/',
  ]),

  // eslint core recommended, typescript-eslint (recommended type-checked for .ts) and all obsidianmd rules.
  ...obsidianmd.configs.recommended,

  // Type information for the type-checked rules comes from tsconfig.json (src, tests and vitest.config.ts).
  {
    files: ['**/*.{ts,mts}'],
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir,
      },
    },
  },

  // Layer boundaries: core never imports ui, settings or Obsidian values; ui never imports core/git.
  ...boundaryConfigs,

  {
    files: ['**/*.{ts,mts,mjs}'],
    plugins: { 'simple-import-sort': simpleImportSort },
    rules: {
      'simple-import-sort/imports': 'error',
      'simple-import-sort/exports': 'error',
      'no-console': 'error',
    },
  },

  {
    files: ['src/**/*.ts'],
    rules: {
      // The agreed command name is "Open Multi Git" (functional plan section 5), which contains the plugin name.
      'obsidianmd/commands/no-plugin-name-in-command-name': 'off',
    },
  },

  // Node scripts, build and test tooling run in Node, not in Obsidian.
  {
    files: ['esbuild.config.mjs', 'eslint.config.mjs', 'scripts/**/*.mjs', 'tests/**/*.ts', 'vitest.config.ts', 'vitest.perf.config.ts'],
    languageOptions: { globals: globals.node },
  },
]);
