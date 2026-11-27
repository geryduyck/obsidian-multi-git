/**
 * "Is this module the script that node was started with?"
 *
 * Node resolves symbolic links for the main module (`import.meta.url` is a real path) but leaves
 * `process.argv[1]` as typed, so comparing the two directly fails whenever the script is started
 * through a symlink (on macOS even /tmp is one). A script that decides wrongly would do nothing and
 * exit 0, so every CLI entry point of this repository uses this helper instead.
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * @param {string} moduleUrl the caller's `import.meta.url`
 * @param {string | undefined} [argv1] the script path node was started with (default: `process.argv[1]`)
 * @returns {boolean}
 */
export function isMainModule(moduleUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try {
    return realpathSync(fileURLToPath(moduleUrl)) === realpathSync(argv1);
  } catch {
    return false;
  }
}
