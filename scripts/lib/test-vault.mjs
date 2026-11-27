/**
 * Rules shared by the scripts that create (make-test-vault.mjs) and use (dev-copy.mjs) the manual
 * test vault: how a vault is recognised, and which folders must never be used as one.
 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, parse, resolve } from 'node:path';

import { isInside, resolveReal } from './isolated-git.mjs';

/** Marker file that make-test-vault.mjs writes into the vault and into its remotes folder. */
export const MARKER_FILE = '.mgit-test-vault';

/** The exact content of the marker: a file with another content was not written by the script. */
export const MARKER_TEXT = 'Multi Git test vault. Created by scripts/make-test-vault.mjs; safe to delete with --force-recreate.\n';

/** A vault inside the project folder is only accepted when its name says what it is (and .gitignore ignores it). */
export const IN_PROJECT_NAME_PART = 'test-vault';

/** True when `dir` holds the marker file, with the content the script writes. */
export function hasMarker(dir) {
  const marker = join(dir, MARKER_FILE);
  return existsSync(marker) && readFileSync(marker, 'utf8') === MARKER_TEXT;
}

/** Expands a leading `~` or `~/` to the home folder (quoted paths and environment variables are not expanded by the shell). */
export function expandHome(path, home = homedir()) {
  if (path === '~') return home;
  if (path.startsWith('~/') || path.startsWith('~\\')) return join(home, path.slice(2));
  return path;
}

/**
 * Explains why `dir` must not be used as a test vault, or returns null when the location is acceptable:
 * the filesystem root, the home folder and the project folder (or anything in it unless the name contains `test-vault`).
 *
 * @param {string} dir
 * @param {{ projectRoot: string, home?: string }} options
 * @returns {string | null}
 */
export function vaultLocationProblem(dir, { projectRoot, home = homedir() }) {
  const real = resolveReal(dir);
  if (real === parse(real).root) return 'it is the filesystem root';
  if (real === resolveReal(home)) return 'it is your home folder';
  if (isInside(projectRoot, real) && !basename(real).includes(IN_PROJECT_NAME_PART)) {
    return `it is inside the project folder and its name does not contain "${IN_PROJECT_NAME_PART}" (so .gitignore would not ignore it)`;
  }
  return null;
}

/** Absolute, normalised form of a user-supplied folder: `~` expanded, relative paths resolved against the cwd. */
export function normaliseFolder(path, home = homedir()) {
  return resolve(expandHome(path, home));
}
