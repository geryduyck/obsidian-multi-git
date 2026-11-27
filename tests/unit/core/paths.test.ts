import { describe, expect, it } from 'vitest';

import {
  isSameOrInside,
  joinVaultPath,
  normaliseAbsolutePath,
  normaliseRelativePath,
  normaliseVaultPath,
  repoForVaultPath,
  toAbsolutePath,
  toRepoPath,
  toVaultPath,
  toVaultRelative,
} from '../../../src/core/paths';

const repo = (vaultPath: string): { vaultPath: string } => ({ vaultPath });

describe('normaliseRelativePath and normaliseVaultPath', () => {
  it('uses / separators, drops empty and . segments and resolves ..', () => {
    expect(normaliseRelativePath('clients\\acme\\notes')).toBe('clients/acme/notes');
    expect(normaliseRelativePath('./clients//acme/./notes/')).toBe('clients/acme/notes');
    expect(normaliseRelativePath('clients/acme/../beta')).toBe('clients/beta');
    expect(normaliseRelativePath('')).toBe('');
    expect(normaliseRelativePath('/')).toBe('');
  });

  it('treats a leading slash as the vault root and returns null for a path that leaves the vault', () => {
    expect(normaliseVaultPath('/clients/acme')).toBe('clients/acme');
    expect(normaliseVaultPath('../outside')).toBeNull();
    expect(normaliseVaultPath('a/../../outside')).toBeNull();
    expect(normaliseVaultPath('a/..')).toBe('');
  });
});

describe('normaliseAbsolutePath, toAbsolutePath and toVaultRelative', () => {
  it('turns Windows paths into / paths with an upper-case drive letter', () => {
    expect(normaliseAbsolutePath('c:\\Users\\me\\Vault\\')).toBe('C:/Users/me/Vault');
    expect(normaliseAbsolutePath('C:\\')).toBe('C:/');
    expect(normaliseAbsolutePath('/Users/me/vault/')).toBe('/Users/me/vault');
    expect(normaliseAbsolutePath('/')).toBe('/');
  });

  it('joins a vault-relative path onto the vault folder and refuses to leave the vault', () => {
    expect(toAbsolutePath('/Users/me/vault', 'clients/acme')).toBe('/Users/me/vault/clients/acme');
    expect(toAbsolutePath('/Users/me/vault/', '')).toBe('/Users/me/vault');
    expect(toAbsolutePath('C:\\Vault', 'a\\b')).toBe('C:/Vault/a/b');
    expect(() => toAbsolutePath('/Users/me/vault', '../other')).toThrow(/outside the vault/);
  });

  it('turns an absolute path back into a vault-relative one, or null when it is outside', () => {
    expect(toVaultRelative('/Users/me/vault', '/Users/me/vault/clients/acme')).toBe('clients/acme');
    expect(toVaultRelative('/Users/me/vault', '/Users/me/vault')).toBe('');
    expect(toVaultRelative('/Users/me/vault', '/Users/me/vault-two/x')).toBeNull();
    expect(toVaultRelative('C:\\Vault', 'c:\\Vault\\a\\b')).toBe('a/b');
  });
});

describe('toVaultPath and toRepoPath', () => {
  it('converts both ways for a repository below the vault root', () => {
    const acme = repo('clients/acme');

    expect(toVaultPath(acme, 'notes/plan.md')).toBe('clients/acme/notes/plan.md');
    expect(toVaultPath(acme, 'a b/ünï.md')).toBe('clients/acme/a b/ünï.md');
    expect(toRepoPath(acme, 'clients/acme/notes/plan.md')).toBe('notes/plan.md');
    expect(toRepoPath(acme, 'clients/acme')).toBe('');
  });

  it('accepts Windows-style vault paths', () => {
    expect(toRepoPath(repo('clients/acme'), 'clients\\acme\\notes\\plan.md')).toBe('notes/plan.md');
    expect(toVaultPath(repo('clients/acme'), 'notes\\plan.md')).toBe('clients/acme/notes/plan.md');
  });

  it('works when the repository is the vault root', () => {
    expect(toVaultPath(repo(''), 'notes/plan.md')).toBe('notes/plan.md');
    expect(toRepoPath(repo(''), 'notes/plan.md')).toBe('notes/plan.md');
  });

  it('returns null for a file outside the repository, also for a folder that only shares a prefix', () => {
    expect(toRepoPath(repo('clients/acme'), 'clients/beta/x.md')).toBeNull();
    expect(toRepoPath(repo('clients/acme'), 'clients/acme-two/x.md')).toBeNull();
    expect(toRepoPath(repo('clients/acme'), '../x.md')).toBeNull();
  });
});

describe('repoForVaultPath', () => {
  const repos = [repo('clients'), repo('clients/acme'), repo('clients/acme/deep'), repo('other')];

  it('picks the deepest repository that contains the path', () => {
    expect(repoForVaultPath(repos, 'clients/acme/deep/notes/x.md')?.vaultPath).toBe('clients/acme/deep');
    expect(repoForVaultPath(repos, 'clients/acme/readme.md')?.vaultPath).toBe('clients/acme');
    expect(repoForVaultPath(repos, 'clients/zed/x.md')?.vaultPath).toBe('clients');
    expect(repoForVaultPath(repos, 'clients\\acme\\readme.md')?.vaultPath).toBe('clients/acme');
  });

  it('matches whole folder names only and returns null when nothing contains the path', () => {
    expect(repoForVaultPath(repos, 'other-things/x.md')).toBeNull();
    expect(repoForVaultPath(repos, 'elsewhere/x.md')).toBeNull();
    expect(repoForVaultPath(repos, '../x.md')).toBeNull();
  });

  it('lets a repository at the vault root contain everything, but never beat a deeper one', () => {
    const withRoot = [repo(''), repo('clients/acme')];

    expect(repoForVaultPath(withRoot, 'readme.md')?.vaultPath).toBe('');
    expect(repoForVaultPath(withRoot, 'clients/acme/x.md')?.vaultPath).toBe('clients/acme');
  });
});

describe('helpers', () => {
  it('joinVaultPath ignores empty segments', () => {
    expect(joinVaultPath('', 'a', '', 'b')).toBe('a/b');
    expect(joinVaultPath('', '')).toBe('');
  });

  it('isSameOrInside treats the vault root as the parent of everything', () => {
    expect(isSameOrInside('', 'a/b')).toBe(true);
    expect(isSameOrInside('a', 'a')).toBe(true);
    expect(isSameOrInside('a', 'a/b')).toBe(true);
    expect(isSameOrInside('a', 'ab')).toBe(false);
  });
});
