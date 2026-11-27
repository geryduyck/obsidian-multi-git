import type { RepoInfo } from './repo/types';

/**
 * Path helpers (technical plan 3.4). Git prints repository-relative paths, Obsidian uses
 * vault-relative ones. Everything here uses `/` as the separator and accepts Windows input.
 */

type RepoLocation = Pick<RepoInfo, 'vaultPath'>;

/**
 * Cleans a relative path: `\` becomes `/`, empty and `.` segments disappear and `..` steps back.
 * The vault root is the empty string. A path that climbs out of its start keeps its leading `..`.
 */
export function normaliseRelativePath(input: string): string {
  const parts: string[] = [];
  for (const segment of input.replace(/\\/g, '/').split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (parts.length > 0 && parts[parts.length - 1] !== '..') parts.pop();
      else parts.push('..');
    } else {
      parts.push(segment);
    }
  }
  return parts.join('/');
}

/** A vault-relative path: normalised, and `''` for the vault root. Returns null when it climbs out of the vault. */
export function normaliseVaultPath(input: string): string | null {
  const normalised = normaliseRelativePath(input);
  return normalised === '..' || normalised.startsWith('../') ? null : normalised;
}

/**
 * Cleans an absolute path to `/` separators. A Windows drive letter is upper-cased (`c:\x` becomes `C:/x`).
 * The root of a drive or of the file system keeps its trailing slash (`C:/`, `/`).
 */
export function normaliseAbsolutePath(input: string): string {
  const slashed = input.replace(/\\/g, '/');
  const drive = /^([A-Za-z]):/.exec(slashed);
  if (drive) return `${(drive[1] ?? '').toUpperCase()}:/${normaliseRelativePath(slashed.slice(2))}`;
  const rest = normaliseRelativePath(slashed);
  return slashed.startsWith('/') ? `/${rest}` : rest;
}

/** Joins vault-relative segments (empty segments are the vault root). */
export function joinVaultPath(...segments: readonly string[]): string {
  return normaliseRelativePath(segments.join('/'));
}

/** True when `path` is `parent` or lies below it. Both are vault-relative; `''` is the vault root and contains everything. */
export function isSameOrInside(parent: string, path: string): boolean {
  if (parent === '') return true;
  return path === parent || path.startsWith(`${parent}/`);
}

/** Converts a path printed by git (relative to the repository) to a vault-relative path. */
export function toVaultPath(repo: RepoLocation, repoPath: string): string {
  return joinVaultPath(repo.vaultPath, repoPath);
}

/** Converts a vault-relative path to a path relative to the repository. Null when the path is outside the repository. */
export function toRepoPath(repo: RepoLocation, vaultPath: string): string | null {
  const path = normaliseVaultPath(vaultPath);
  if (path === null || !isSameOrInside(repo.vaultPath, path)) return null;
  return repo.vaultPath === '' ? path : path.slice(repo.vaultPath.length + 1);
}

/** The repository that contains `vaultPath`. When repositories are nested, the deepest one wins. */
export function repoForVaultPath<T extends RepoLocation>(repos: readonly T[], vaultPath: string): T | null {
  const path = normaliseVaultPath(vaultPath);
  if (path === null) return null;
  let best: T | null = null;
  for (const repo of repos) {
    if (!isSameOrInside(repo.vaultPath, path)) continue;
    if (best === null || repo.vaultPath.length > best.vaultPath.length) best = repo;
  }
  return best;
}

/** Absolute path of a vault-relative path. Throws when the path would leave the vault. */
export function toAbsolutePath(basePath: string, vaultPath: string): string {
  const path = normaliseVaultPath(vaultPath);
  if (path === null) throw new Error(`The path "${vaultPath}" is outside the vault.`);
  const base = normaliseAbsolutePath(basePath);
  return path === '' ? base : `${base.replace(/\/$/, '')}/${path}`;
}

/** Vault-relative path of an absolute path. Null when it is not inside the vault. */
export function toVaultRelative(basePath: string, absPath: string): string | null {
  const base = normaliseAbsolutePath(basePath).replace(/\/$/, '');
  const target = normaliseAbsolutePath(absPath).replace(/\/$/, '');
  if (target === base) return '';
  return target.startsWith(`${base}/`) ? target.slice(base.length + 1) : null;
}
