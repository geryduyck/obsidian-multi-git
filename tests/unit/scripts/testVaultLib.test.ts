import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, parse } from 'node:path';

import { describe, expect, it } from 'vitest';

import { expandHome, hasMarker, IN_PROJECT_NAME_PART, MARKER_FILE, MARKER_TEXT, normaliseFolder, vaultLocationProblem } from '../../../scripts/lib/test-vault.mjs';
import { createSandbox } from '../../helpers/gitFixtures';

describe('scripts/lib/test-vault.mjs', () => {
  describe('expandHome', () => {
    const home = '/home/someone';

    it('expands a leading ~ and ~/', () => {
      expect(expandHome('~', home)).toBe(home);
      expect(expandHome('~/vaults/one', home)).toBe(join(home, 'vaults', 'one'));
    });

    it('leaves every other path alone', () => {
      for (const path of ['/abs/path', 'relative/path', 'a/~/b', '~other/x', './~']) {
        expect(expandHome(path, home)).toBe(path);
      }
    });

    it('normaliseFolder also makes the result absolute', () => {
      expect(normaliseFolder('~/x', home)).toBe(join(home, 'x'));
      expect(normaliseFolder('some/where', home)).toBe(join(process.cwd(), 'some', 'where'));
    });
  });

  describe('hasMarker', () => {
    it('accepts only the marker that make-test-vault.mjs writes', () => {
      const sandbox = createSandbox('mgit-marker-');
      const good = sandbox.path('good');
      const wrong = sandbox.path('wrong');
      mkdirSync(good);
      mkdirSync(wrong);
      writeFileSync(join(good, MARKER_FILE), MARKER_TEXT);
      writeFileSync(join(wrong, MARKER_FILE), 'someone else');

      expect(MARKER_FILE).toBe('.mgit-test-vault');
      expect(hasMarker(good)).toBe(true);
      expect(hasMarker(wrong)).toBe(false);
      expect(hasMarker(sandbox.path('absent'))).toBe(false);
    });
  });

  describe('vaultLocationProblem', () => {
    function folders() {
      const sandbox = createSandbox('mgit-location-');
      const projectRoot = sandbox.path('project');
      const home = sandbox.path('home');
      mkdirSync(projectRoot);
      mkdirSync(home);
      return { sandbox, projectRoot, home };
    }

    it('refuses the filesystem root and the home folder', () => {
      const { sandbox, projectRoot, home } = folders();

      expect(vaultLocationProblem(parse(sandbox.root).root, { projectRoot, home })).toContain('filesystem root');
      expect(vaultLocationProblem(home, { projectRoot, home })).toContain('home folder');
    });

    it('refuses the home folder when it is reached through a symbolic link', () => {
      const { sandbox, projectRoot, home } = folders();
      symlinkSync(home, sandbox.path('shortcut'));

      expect(vaultLocationProblem(sandbox.path('shortcut'), { projectRoot, home })).toContain('home folder');
    });

    it('refuses the project folder and everything in it, unless the name contains test-vault', () => {
      const { sandbox, projectRoot, home } = folders();

      expect(IN_PROJECT_NAME_PART).toBe('test-vault');
      expect(vaultLocationProblem(projectRoot, { projectRoot, home })).toContain('inside the project folder');
      expect(vaultLocationProblem(join(projectRoot, 'src'), { projectRoot, home })).toContain('inside the project folder');
      expect(vaultLocationProblem(join(projectRoot, 'a', 'b', 'notes'), { projectRoot, home })).toContain('inside the project folder');
      expect(vaultLocationProblem(join(projectRoot, 'test-vault'), { projectRoot, home })).toBeNull();
      expect(vaultLocationProblem(join(projectRoot, 'my-test-vault-2'), { projectRoot, home })).toBeNull();
      expect(vaultLocationProblem(sandbox.path('project-sibling'), { projectRoot, home })).toBeNull();
    });

    it('refuses the project folder when it is reached through a symbolic link', () => {
      const { sandbox, projectRoot, home } = folders();
      symlinkSync(projectRoot, sandbox.path('shortcut'));

      expect(vaultLocationProblem(sandbox.path('shortcut'), { projectRoot, home })).toContain('inside the project folder');
    });

    it('accepts an ordinary folder elsewhere, also one that does not exist yet', () => {
      const { sandbox, projectRoot, home } = folders();

      expect(vaultLocationProblem(sandbox.path('elsewhere', 'vault'), { projectRoot, home })).toBeNull();
    });
  });
});
