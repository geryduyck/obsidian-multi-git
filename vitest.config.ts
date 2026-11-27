import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

const obsidianStub = fileURLToPath(new URL('./tests/stubs/obsidian.ts', import.meta.url));

export default defineConfig({
  resolve: {
    // `obsidian` only exists as types on npm: tests run against a small stand-in.
    alias: [{ find: /^obsidian$/, replacement: obsidianStub }],
  },
  test: {
    // Node by default. A test file that needs a DOM opts in with `// @vitest-environment jsdom`.
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    // Real git processes, temp folders and cwd-sensitive code: separate processes, generous timeouts.
    pool: 'forks',
    testTimeout: 60_000,
    hookTimeout: 60_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reportsDirectory: 'coverage',
      reporter: ['text', 'lcov'],
    },
  },
});
