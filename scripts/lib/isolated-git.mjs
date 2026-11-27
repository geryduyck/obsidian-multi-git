/**
 * Isolated git environment shared by the test fixtures (tests/helpers/gitFixtures.ts) and the
 * manual test vault script (scripts/make-test-vault.mjs).
 *
 * Git never reads the real user or system configuration here: HOME points to a throw-away folder,
 * GIT_CONFIG_GLOBAL to a config written by us and GIT_CONFIG_NOSYSTEM disables /etc/gitconfig.
 * Any GIT_* variable inherited from the calling process is dropped (GIT_DIR, GIT_AUTHOR_*,
 * GIT_COMMITTER_*, ...), and so are the EMAIL and NAME variables that git falls back on for the
 * identity, so tests started from a git hook or an IDE cannot leak settings.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

/**
 * The global git config of the isolated environment. There is deliberately no user name or email:
 * every clone sets its own identity, and `useConfigOnly` stops git from guessing one from the
 * machine's account and host name, so a commit without an identity fails loudly.
 */
export const ISOLATED_GIT_CONFIG = `[user]
	useConfigOnly = true
[init]
	defaultBranch = main
[commit]
	gpgsign = false
[tag]
	gpgsign = false
[core]
	autocrlf = false
	editor = true
[pull]
	rebase = false
[advice]
	detachedHead = false
`;

/** Variables other than GIT_* that git reads to guess who is committing. */
const IDENTITY_VARIABLES = new Set(['EMAIL', 'NAME']);

/** Creates `homeDir` with the isolated global config inside. */
export function createIsolatedHome(homeDir) {
  mkdirSync(homeDir, { recursive: true });
  writeFileSync(join(homeDir, '.gitconfig'), ISOLATED_GIT_CONFIG);
}

/**
 * Builds the environment for every git call.
 *
 * @param {string} homeDir folder created with createIsolatedHome
 * @param {NodeJS.ProcessEnv} [baseEnv] environment to start from (default: process.env)
 * @returns {NodeJS.ProcessEnv}
 */
export function isolatedGitEnv(homeDir, baseEnv = process.env) {
  /** @type {NodeJS.ProcessEnv} */
  const env = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (!key.startsWith('GIT_') && !IDENTITY_VARIABLES.has(key) && value !== undefined) env[key] = value;
  }
  return {
    ...env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    XDG_CONFIG_HOME: join(homeDir, '.config'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: join(homeDir, '.gitconfig'),
    GIT_TERMINAL_PROMPT: '0',
    GIT_EDITOR: 'true',
    GIT_MERGE_AUTOEDIT: 'no',
    LC_ALL: 'C',
  };
}

/** True when `target` is `root` itself or somewhere below it. Both paths are resolved first. */
export function isInside(root, target) {
  const rel = relative(resolveReal(root), resolveReal(target));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** Resolves symlinks of the deepest existing ancestor, so macOS /var and /private/var compare equal. */
export function resolveReal(path) {
  let current = resolve(path);
  const tail = [];
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) return resolve(path);
    tail.unshift(basename(current));
    current = parent;
  }
  return join(realpathSync(current), ...tail);
}

/**
 * Returns `git(cwd, ...args)`, which runs git with the isolated environment and returns stdout without trailing whitespace.
 * It refuses to run in a folder outside `allowedRoots`, so a mistake cannot touch a real repository.
 *
 * @param {{ env: NodeJS.ProcessEnv, allowedRoots: string[] }} options
 * @returns {(cwd: string, ...args: string[]) => string}
 */
export function createGitRunner({ env, allowedRoots }) {
  return (cwd, ...args) => {
    if (!allowedRoots.some((root) => isInside(root, cwd))) {
      throw new Error(`Refusing to run git outside the sandbox: ${cwd} (allowed: ${allowedRoots.join(', ')})`);
    }
    try {
      // Only the end is trimmed: leading spaces are meaningful (for example the " M" of porcelain status).
      return execFileSync('git', args, {
        cwd,
        env,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      }).trimEnd();
    } catch (error) {
      const stderr = error && typeof error === 'object' && 'stderr' in error ? String(error.stderr) : '';
      const stdout = error && typeof error === 'object' && 'stdout' in error ? String(error.stdout) : '';
      const detail = [stderr.trim(), stdout.trim()].filter(Boolean).join('\n');
      throw new Error(`git ${args.join(' ')} failed in ${cwd}\n${detail}`, { cause: error });
    }
  };
}
