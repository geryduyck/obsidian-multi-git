import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, parse } from 'node:path';

import { describe, expect, it } from 'vitest';

import { copyPluginFiles, PLUGIN_FILES, PLUGIN_FOLDER, resolveTestVaultPluginDir } from '../../../scripts/dev-copy.mjs';
import { MARKER_FILE, MARKER_TEXT } from '../../../scripts/lib/test-vault.mjs';
import { createSandbox } from '../../helpers/gitFixtures';
import { readManifest } from '../../helpers/pluginManifest';

describe('scripts/dev-copy.mjs', () => {
  describe('resolveTestVaultPluginDir', () => {
    /** A project folder and a home folder next to each other, and a function that makes a marked vault. */
    function setup() {
      const sandbox = createSandbox('mgit-copy-');
      const projectRoot = sandbox.path('project');
      const home = sandbox.path('home');
      mkdirSync(projectRoot);
      mkdirSync(home);
      const makeVault = (path: string): string => {
        mkdirSync(path, { recursive: true });
        writeFileSync(join(path, MARKER_FILE), MARKER_TEXT);
        return path;
      };
      const resolveFor = (value: string | undefined) =>
        resolveTestVaultPluginDir(value === undefined ? {} : { MGIT_TEST_VAULT: value }, { projectRoot, home });
      return { sandbox, projectRoot, home, makeVault, resolveFor };
    }

    it('skips the copy, with a message that names the variable, when MGIT_TEST_VAULT is unset or blank', () => {
      const { resolveFor } = setup();

      for (const value of [undefined, '', '   ']) {
        const result = resolveFor(value);

        expect(result.dir).toBeNull();
        expect(result.message).toContain('MGIT_TEST_VAULT is not set');
        expect(result.message).toContain('make-test-vault');
      }
    });

    it('skips the copy when the variable points to something that is not a folder', () => {
      const { sandbox, resolveFor } = setup();
      sandbox.writeFile(sandbox.root, 'a-file', 'x');

      for (const vault of [sandbox.path('missing'), sandbox.path('a-file')]) {
        const result = resolveFor(vault);

        expect(result.dir).toBeNull();
        expect(result.message).toContain('not an existing folder');
      }
    });

    it('targets .obsidian/plugins/multi-git inside a vault that carries the marker', () => {
      const { sandbox, makeVault, resolveFor } = setup();
      const vault = makeVault(sandbox.path('vault'));

      const result = resolveFor(` ${vault} `);

      expect(result.dir).toBe(join(vault, '.obsidian', 'plugins', 'multi-git'));
      expect(result.message).toContain(result.dir ?? '');
    });

    it('expands a leading ~/ to the home folder', () => {
      const { home, makeVault, resolveFor } = setup();
      const vault = makeVault(join(home, 'mgit-vault'));

      expect(resolveFor('~/mgit-vault').dir).toBe(join(vault, '.obsidian', 'plugins', 'multi-git'));
    });

    it('refuses an existing folder without the marker, and says how to get a proper vault', () => {
      const { sandbox, resolveFor } = setup();
      mkdirSync(sandbox.path('ordinary-vault', '.obsidian'), { recursive: true });

      const result = resolveFor(sandbox.path('ordinary-vault'));

      expect(result.dir).toBeNull();
      expect(result.message).toContain('.mgit-test-vault');
      expect(result.message).toContain('make-test-vault');
    });

    it('refuses a marker that make-test-vault.mjs did not write', () => {
      const { sandbox, resolveFor } = setup();
      sandbox.writeFile(sandbox.path('vault'), MARKER_FILE, 'someone else');

      expect(resolveFor(sandbox.path('vault')).dir).toBeNull();
    });

    it('refuses the filesystem root, even with a marker in it', () => {
      const { resolveFor } = setup();

      const result = resolveFor(parse(process.cwd()).root);

      expect(result.dir).toBeNull();
      expect(result.message).toContain('filesystem root');
    });

    it('refuses the home folder, even with a marker in it, also as ~', () => {
      const { home, resolveFor } = setup();
      writeFileSync(join(home, MARKER_FILE), MARKER_TEXT);

      for (const value of [home, '~']) {
        const result = resolveFor(value);

        expect(result.dir).toBeNull();
        expect(result.message).toContain('home folder');
      }
    });

    it('refuses the project folder, "." and folders inside it, even with a marker', () => {
      const { projectRoot, home, makeVault } = setup();
      makeVault(projectRoot);
      const inside = makeVault(join(projectRoot, 'notes'));

      for (const value of [projectRoot, inside]) {
        const result = resolveTestVaultPluginDir({ MGIT_TEST_VAULT: value }, { projectRoot, home });

        expect(result.dir).toBeNull();
        expect(result.message).toContain('inside the project folder');
      }
      expect(resolveTestVaultPluginDir({ MGIT_TEST_VAULT: '.' }, { projectRoot: process.cwd(), home }).dir).toBeNull();
    });

    it('accepts a marked vault inside the project folder when its name contains test-vault, like make-test-vault does', () => {
      const { projectRoot, home, makeVault } = setup();
      const vault = makeVault(join(projectRoot, 'test-vault'));

      const result = resolveTestVaultPluginDir({ MGIT_TEST_VAULT: vault }, { projectRoot, home });

      expect(result.dir).toBe(join(vault, '.obsidian', 'plugins', 'multi-git'));
    });

    it('uses the plugin id from manifest.json as the folder name', () => {
      expect(PLUGIN_FOLDER).toBe(readManifest().id);
    });
  });

  describe('copyPluginFiles', () => {
    it('copies main.js, manifest.json and styles.css, creating the target folder', () => {
      const sandbox = createSandbox('mgit-copy-');
      const rootDir = sandbox.path('build');
      mkdirSync(rootDir);
      for (const file of PLUGIN_FILES) writeFileSync(join(rootDir, file), `content of ${file}`);
      writeFileSync(join(rootDir, 'package.json'), '{}');
      const targetDir = sandbox.path('vault', '.obsidian', 'plugins', 'multi-git');

      const result = copyPluginFiles({ rootDir, targetDir });

      expect(PLUGIN_FILES).toEqual(['main.js', 'manifest.json', 'styles.css']);
      expect(result).toEqual({ copied: PLUGIN_FILES, missing: [] });
      expect(readdirSync(targetDir).sort()).toEqual(['main.js', 'manifest.json', 'styles.css']);
      expect(readFileSync(join(targetDir, 'main.js'), 'utf8')).toBe('content of main.js');
    });

    it('reports files that do not exist yet instead of failing, and writes nothing else', () => {
      const sandbox = createSandbox('mgit-copy-');
      const rootDir = sandbox.path('build');
      mkdirSync(rootDir);
      writeFileSync(join(rootDir, 'main.js'), 'js');
      const targetDir = sandbox.path('target');

      const result = copyPluginFiles({ rootDir, targetDir });

      expect(result).toEqual({ copied: ['main.js'], missing: ['manifest.json', 'styles.css'] });
      expect(readdirSync(targetDir)).toEqual(['main.js']);
      expect(readdirSync(sandbox.root).sort()).toEqual(['.home', 'build', 'target']);
    });

    it('overwrites the previous build', () => {
      const sandbox = createSandbox('mgit-copy-');
      const rootDir = sandbox.path('build');
      mkdirSync(rootDir);
      writeFileSync(join(rootDir, 'main.js'), 'new');
      const targetDir = sandbox.path('target');
      mkdirSync(targetDir);
      writeFileSync(join(targetDir, 'main.js'), 'old');

      copyPluginFiles({ rootDir, targetDir });

      expect(readFileSync(join(targetDir, 'main.js'), 'utf8')).toBe('new');
      expect(existsSync(join(targetDir, 'styles.css'))).toBe(false);
    });
  });
});
