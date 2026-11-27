/**
 * Puts the files of a release into `release/multi-git/` and says how big they are.
 *
 * `npm run release` runs the full `npm run check` first (typecheck, lint, tests, production build, safety check), so what is copied
 * here was just built and passed every gate. The folder holds exactly what a user needs: `main.js`, `manifest.json` and
 * `styles.css`, ready to be copied into `<vault>/.obsidian/plugins/multi-git/`.
 */
import { rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { copyPluginFiles, PLUGIN_FILES, PLUGIN_FOLDER } from './dev-copy.mjs';
import { isMainModule } from './lib/is-main.mjs';

const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Name of the folder (below the project) that receives the release. It is in .gitignore. */
export const RELEASE_FOLDER = 'release';

/**
 * Copies the three plugin files into `<rootDir>/release/multi-git/`. An older release in that folder is removed first, so nothing stale stays.
 * Throws when one of the files does not exist (the build did not run).
 *
 * @param {{ rootDir?: string }} [options] the project folder (default: this project)
 * @returns {{ targetDir: string, sizes: { file: string, bytes: number }[] }}
 */
export function buildRelease({ rootDir = PROJECT_ROOT } = {}) {
  const targetDir = join(rootDir, RELEASE_FOLDER, PLUGIN_FOLDER);
  rmSync(targetDir, { recursive: true, force: true });
  const { missing } = copyPluginFiles({ rootDir, targetDir });
  if (missing.length > 0) {
    throw new Error(`Cannot make a release: ${missing.join(', ')} not found in ${rootDir}. Run \`npm run build\` first.`);
  }
  return { targetDir, sizes: PLUGIN_FILES.map((file) => ({ file, bytes: statSync(join(targetDir, file)).size })) };
}

/**
 * `main.js     737.4 KB` style lines for the three files.
 *
 * @param {{ file: string, bytes: number }[]} sizes
 * @returns {string[]}
 */
export function formatSizes(sizes) {
  const width = Math.max(...sizes.map((entry) => entry.file.length));
  return sizes.map(({ file, bytes }) => `${file.padEnd(width)}  ${(bytes / 1024).toFixed(1)} KB (${bytes} bytes)`);
}

if (isMainModule(import.meta.url)) {
  try {
    const { targetDir, sizes } = buildRelease();
    process.stdout.write(`Release written to ${targetDir}\n${formatSizes(sizes).join('\n')}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
