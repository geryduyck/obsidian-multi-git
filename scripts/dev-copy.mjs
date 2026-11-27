/**
 * Copies the built plugin files into a manual-test vault during `npm run dev`.
 *
 * The target is `$MGIT_TEST_VAULT/.obsidian/plugins/multi-git/`. The copy only happens when the
 * variable points to a vault that scripts/make-test-vault.mjs created (it holds the marker file
 * `.mgit-test-vault`), so a typo or a stale variable can never drop files into another folder.
 * Otherwise the build still runs and a message says why nothing is copied.
 */
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { hasMarker, MARKER_FILE, normaliseFolder, vaultLocationProblem } from './lib/test-vault.mjs';

/** Folder name of the plugin inside `.obsidian/plugins/`. Must equal the id in manifest.json. */
export const PLUGIN_FOLDER = 'multi-git';

/** The files Obsidian needs to load the plugin. */
export const PLUGIN_FILES = ['main.js', 'manifest.json', 'styles.css'];

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Works out where `npm run dev` should copy to.
 *
 * @param {Record<string, string | undefined>} [env] the environment to read (default: process.env)
 * @param {{ projectRoot?: string, home?: string }} [options] folders that are refused (default: this project, the user's home)
 * @returns {{ dir: string | null, message: string }} `dir` is null when the copy must be skipped; `message` explains why or where.
 */
export function resolveTestVaultPluginDir(env = process.env, { projectRoot = PROJECT_ROOT, home = homedir() } = {}) {
  const requested = env.MGIT_TEST_VAULT?.trim();
  if (!requested) {
    return {
      dir: null,
      message:
        'MGIT_TEST_VAULT is not set: building only, nothing is copied into a vault. ' +
        'Create one with `node scripts/make-test-vault.mjs <dir>` and set MGIT_TEST_VAULT=<dir> to enable the copy.',
    };
  }

  const vault = normaliseFolder(requested, home);
  if (!existsSync(vault) || !statSync(vault).isDirectory()) {
    return {
      dir: null,
      message: `MGIT_TEST_VAULT points to ${vault}, which is not an existing folder: building only, nothing is copied.`,
    };
  }
  const problem = vaultLocationProblem(vault, { projectRoot, home });
  if (problem) {
    return { dir: null, message: `MGIT_TEST_VAULT points to ${vault}, but ${problem}: building only, nothing is copied.` };
  }
  if (!hasMarker(vault)) {
    return {
      dir: null,
      message:
        `MGIT_TEST_VAULT points to ${vault}, which does not contain the ${MARKER_FILE} marker that ` +
        '`node scripts/make-test-vault.mjs <dir>` writes: building only, nothing is copied.',
    };
  }

  const dir = join(vault, '.obsidian', 'plugins', PLUGIN_FOLDER);
  return { dir, message: `Copying ${PLUGIN_FILES.join(', ')} to ${dir} after every build.` };
}

/**
 * Copies the plugin files from `rootDir` into `targetDir`, creating it when needed.
 * Files that do not exist yet are reported in `missing` instead of failing.
 *
 * @param {{ rootDir: string, targetDir: string }} options
 * @returns {{ copied: string[], missing: string[] }}
 */
export function copyPluginFiles({ rootDir, targetDir }) {
  mkdirSync(targetDir, { recursive: true });
  const copied = [];
  const missing = [];
  for (const file of PLUGIN_FILES) {
    const source = join(rootDir, file);
    if (!existsSync(source)) {
      missing.push(file);
      continue;
    }
    copyFileSync(source, join(targetDir, file));
    copied.push(file);
  }
  return { copied, missing };
}
