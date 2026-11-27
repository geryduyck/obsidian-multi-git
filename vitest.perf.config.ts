import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

const obsidianStub = fileURLToPath(new URL('./tests/stubs/obsidian.ts', import.meta.url));

/**
 * The performance test (`npm run test:perf`). It builds large fixtures (a vault with 20 repositories, a repository with 5,000 commits,
 * a repository with 2,000 files) and times the plugin on them. It is not part of `npm test`: the regular config only includes
 * `*.test.ts`, this one only `*.perf.ts`.
 */
export default defineConfig({
  resolve: {
    alias: [{ find: /^obsidian$/, replacement: obsidianStub }],
  },
  test: {
    environment: 'node',
    include: ['tests/perf/**/*.perf.ts'],
    pool: 'forks',
    testTimeout: 300_000,
    hookTimeout: 300_000,
    // Measurements must not compete with each other.
    fileParallelism: false,
  },
});
