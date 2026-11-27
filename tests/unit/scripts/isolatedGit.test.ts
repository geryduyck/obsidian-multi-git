import { mkdirSync, symlinkSync } from 'node:fs';
import { join, parse } from 'node:path';

import { describe, expect, it } from 'vitest';

import { isInside, isolatedGitEnv, resolveReal } from '../../../scripts/lib/isolated-git.mjs';
import { createSandbox } from '../../helpers/gitFixtures';

describe('scripts/lib/isolated-git.mjs', () => {
  describe('resolveReal', () => {
    it('keeps every segment of a missing path that sits directly under the filesystem root', () => {
      const root = parse(process.cwd()).root;
      const missing = join(root, 'mgit-no-such-folder-for-tests', 'child', 'grandchild');

      expect(resolveReal(missing)).toBe(missing);
      expect(resolveReal(join(root, 'mgit-no-such-folder-for-tests'))).toBe(join(root, 'mgit-no-such-folder-for-tests'));
    });

    it('resolves symbolic links of the part that exists and appends the part that does not', () => {
      const sandbox = createSandbox('mgit-real-');
      mkdirSync(sandbox.path('real'));
      symlinkSync(sandbox.path('real'), sandbox.path('link'));

      expect(resolveReal(sandbox.path('link', 'a', 'b'))).toBe(sandbox.path('real', 'a', 'b'));
      expect(resolveReal(sandbox.path('link'))).toBe(sandbox.path('real'));
    });
  });

  describe('isInside', () => {
    it('knows a folder is inside the filesystem root, itself and a symlinked parent, but not a sibling', () => {
      const sandbox = createSandbox('mgit-real-');
      mkdirSync(sandbox.path('real'));
      symlinkSync(sandbox.path('real'), sandbox.path('link'));
      const root = parse(sandbox.root).root;

      expect(isInside(root, join(root, 'mgit-no-such-folder-for-tests', 'x'))).toBe(true);
      expect(isInside(sandbox.path('real'), sandbox.path('real'))).toBe(true);
      expect(isInside(sandbox.path('link'), sandbox.path('real', 'deep'))).toBe(true);
      expect(isInside(sandbox.path('real'), sandbox.path('realistic'))).toBe(false);
      expect(isInside(sandbox.path('real'), sandbox.root)).toBe(false);
    });
  });

  describe('isolatedGitEnv', () => {
    it('drops GIT_* variables and the EMAIL and NAME fallbacks, and keeps the rest', () => {
      const env = isolatedGitEnv('/tmp/home-for-test', {
        PATH: '/usr/bin',
        EMAIL: 'a@example.test',
        NAME: 'A',
        GIT_AUTHOR_NAME: 'A',
        GIT_COMMITTER_EMAIL: 'a@example.test',
        GIT_DIR: '/x',
        KEEP_ME: 'yes',
      });

      expect(env).toMatchObject({ PATH: '/usr/bin', KEEP_ME: 'yes', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' });
      for (const name of ['EMAIL', 'NAME', 'GIT_AUTHOR_NAME', 'GIT_COMMITTER_EMAIL', 'GIT_DIR']) {
        expect(env[name]).toBeUndefined();
      }
    });
  });
});
