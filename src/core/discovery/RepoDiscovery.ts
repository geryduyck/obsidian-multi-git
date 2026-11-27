import type { Dirent } from 'node:fs';
import { readdir, realpath, stat } from 'node:fs/promises';
import { basename } from 'node:path';

import { joinVaultPath, normaliseAbsolutePath, normaliseVaultPath, toAbsolutePath } from '../paths';
import type { RepoInfo } from '../repo/types';

export type RepoMode = 'single' | 'multi';

export interface DiscoveryOptions {
  /** Absolute path of the vault folder. */
  basePath: string;
  mode: RepoMode;
  /** Single mode: vault-relative folder of the repository, `''` for the vault root. */
  singleRepoPath: string;
  /** Vault-relative folders to skip (the folder and everything below it). */
  excludedFolders: readonly string[];
  /** How many levels below the vault root are searched. */
  maxDepth: number;
  /** Name of Obsidian's configuration folder (`app.vault.configDir`). It is never searched. */
  configDir: string;
  /** Name shown for the vault root when it is the repository (single mode). Defaults to the folder name. */
  vaultName?: string;
  /**
   * Single mode: returns the top-level folder of the repository that contains `absDir`
   * (`git rev-parse --show-toplevel`), or null when it is not inside a repository.
   */
  resolveToplevel?: (absDir: string) => Promise<string | null>;
}

/**
 * What a scan found:
 *
 *   ok             a list of repositories (empty when none were found)
 *   rootIsRepo     multiple mode, but the vault folder itself is a repository
 *   singleNotRepo  single mode, but the configured folder is not the top of a repository
 */
export type DiscoveryResult =
  | { status: 'ok'; repos: RepoInfo[] }
  | { status: 'rootIsRepo' }
  | { status: 'singleNotRepo'; path: string };

/** Folders that never hold a project, wherever they are. The configuration folder of Obsidian is added at run time. */
export const ALWAYS_SKIPPED_FOLDERS: ReadonlySet<string> = new Set(['.trash', 'node_modules']);

/** Folders read at the same time, so a large vault cannot run out of file handles. */
const READ_CONCURRENCY = 16;

/** True when the entries of a folder include a `.git` folder or `.git` file (a worktree or submodule). Links do not count. */
function hasGitMarker(entries: readonly Dirent[]): boolean {
  return entries.some((entry) => entry.name === '.git' && (entry.isDirectory() || entry.isFile()));
}

async function readFolder(absPath: string): Promise<Dirent[] | null> {
  try {
    return await readdir(absPath, { withFileTypes: true });
  } catch {
    // A folder that cannot be read (permissions, removed meanwhile) is skipped, not fatal.
    return null;
  }
}

function toRepoInfo(basePath: string, vaultPath: string, vaultName: string | undefined): RepoInfo {
  const absPath = toAbsolutePath(basePath, vaultPath);
  const name = vaultPath === '' ? (vaultName ?? basename(basePath)) : (vaultPath.split('/').pop() ?? vaultPath);
  return { id: vaultPath, name, vaultPath, absPath };
}

/** Finds the repositories of the vault (functional plan 4.1 and 4.2, technical plan 3.3). Uses Node `fs`: the vault API hides `.git`. */
export async function discoverRepos(options: DiscoveryOptions): Promise<DiscoveryResult> {
  return options.mode === 'single' ? discoverSingle(options) : discoverMultiple(options);
}

async function discoverSingle(options: DiscoveryOptions): Promise<DiscoveryResult> {
  const vaultPath = normaliseVaultPath(options.singleRepoPath);
  if (vaultPath === null) return { status: 'singleNotRepo', path: options.singleRepoPath };

  const absPath = toAbsolutePath(options.basePath, vaultPath);
  const notRepo: DiscoveryResult = { status: 'singleNotRepo', path: vaultPath };

  try {
    if (!(await stat(absPath)).isDirectory()) return notRepo;
  } catch {
    return notRepo;
  }

  if (!options.resolveToplevel) return notRepo;
  const toplevel = await options.resolveToplevel(absPath);
  if (toplevel === null) return notRepo;
  if (!(await samePlace(toplevel, absPath))) return notRepo;

  return { status: 'ok', repos: [toRepoInfo(options.basePath, vaultPath, options.vaultName)] };
}

/** True when both paths are the same folder, ignoring symbolic links in the path, case on Windows and slash style. */
async function samePlace(a: string, b: string): Promise<boolean> {
  const resolve = async (path: string): Promise<string> => {
    try {
      return normaliseAbsolutePath(await realpath(path));
    } catch {
      return normaliseAbsolutePath(path);
    }
  };
  const [left, right] = await Promise.all([resolve(a), resolve(b)]);
  const trim = (path: string): string => (path.length > 1 ? path.replace(/\/$/, '') : path);
  const [x, y] = [trim(left), trim(right)];
  return x === y || (process.platform === 'win32' && x.toLowerCase() === y.toLowerCase());
}

interface Folder {
  abs: string;
  vault: string;
  depth: number;
}

async function discoverMultiple(options: DiscoveryOptions): Promise<DiscoveryResult> {
  const { basePath, maxDepth } = options;
  const skipped = new Set([...ALWAYS_SKIPPED_FOLDERS, basename(options.configDir)]);
  const excluded = new Set(
    options.excludedFolders
      .map((folder) => normaliseVaultPath(folder))
      .filter((folder): folder is string => folder !== null && folder !== '')
      .map((folder) => folder.toLowerCase()),
  );

  const rootEntries = await readdir(basePath, { withFileTypes: true });
  if (hasGitMarker(rootEntries)) return { status: 'rootIsRepo' };

  const repos: RepoInfo[] = [];
  let level: { folder: Folder; entries: Dirent[] }[] = [{ folder: { abs: basePath, vault: '', depth: 0 }, entries: rootEntries }];

  while (level.length > 0) {
    // Folders found in this level; their contents are read in the next round.
    const candidates: Folder[] = [];
    for (const { folder, entries } of level) {
      if (folder.depth >= maxDepth) continue;
      for (const entry of entries) {
        // `isDirectory` is false for symbolic links, so links are never followed.
        if (!entry.isDirectory()) continue;
        if (skipped.has(entry.name) || entry.name === '.git') continue;
        const vault = joinVaultPath(folder.vault, entry.name);
        if (excluded.has(vault.toLowerCase())) continue;
        candidates.push({ abs: toAbsolutePath(basePath, vault), vault, depth: folder.depth + 1 });
      }
    }

    const next: { folder: Folder; entries: Dirent[] }[] = [];
    for (let start = 0; start < candidates.length; start += READ_CONCURRENCY) {
      const batch = candidates.slice(start, start + READ_CONCURRENCY);
      const read = await Promise.all(batch.map(async (folder) => ({ folder, entries: await readFolder(folder.abs) })));
      for (const { folder, entries } of read) {
        if (entries === null) continue;
        // A repository is a result; its contents are never searched (nested repositories are ignored).
        if (hasGitMarker(entries)) repos.push(toRepoInfo(basePath, folder.vault, options.vaultName));
        else next.push({ folder, entries });
      }
    }
    level = next;
  }

  repos.sort((a, b) => a.vaultPath.localeCompare(b.vaultPath, undefined, { sensitivity: 'base', numeric: true }));
  return { status: 'ok', repos };
}
