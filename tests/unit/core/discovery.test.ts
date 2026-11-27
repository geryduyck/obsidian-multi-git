import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { discoverRepos,type DiscoveryOptions, type DiscoveryResult } from '../../../src/core/discovery/RepoDiscovery';
import { GitRunner } from '../../../src/core/git/GitRunner';
import { sandboxRunnerConfig } from '../../helpers/fakeGit';
import { createSandbox, type Sandbox } from '../../helpers/gitFixtures';

interface Vault {
  sandbox: Sandbox;
  root: string;
  /** Marks a folder as a repository the cheap way: an empty `.git` folder. */
  repo(relativePath: string): void;
  folder(relativePath: string): string;
  scan(overrides?: Partial<DiscoveryOptions>): Promise<DiscoveryResult>;
}

function createVault(): Vault {
  const sandbox = createSandbox();
  const root = sandbox.path('vault');
  mkdirSync(root);

  const folder = (relativePath: string): string => {
    const dir = join(root, relativePath);
    mkdirSync(dir, { recursive: true });
    return dir;
  };

  return {
    sandbox,
    root,
    folder,
    repo: (relativePath) => {
      mkdirSync(join(folder(relativePath), '.git'));
    },
    scan: (overrides = {}) =>
      discoverRepos({
        basePath: root,
        mode: 'multi',
        singleRepoPath: '',
        excludedFolders: [],
        maxDepth: 4,
        configDir: '.obsidian',
        resolveToplevel: async (absDir) => {
          const runner = new GitRunner(absDir, () => sandboxRunnerConfig(sandbox));
          try {
            return (await runner.read(['rev-parse', '--show-toplevel'])).trim();
          } catch {
            return null;
          }
        },
        ...overrides,
      }),
  };
}

function reposOf(result: DiscoveryResult): string[] {
  expect(result.status).toBe('ok');
  return result.status === 'ok' ? result.repos.map((repo) => repo.vaultPath) : [];
}

describe('RepoDiscovery, multiple mode', () => {
  it('finds every repository at any depth, sorted by path, with name, id and absolute path', async () => {
    const vault = createVault();
    vault.repo('client-b/project-two');
    vault.repo('client-a/project-one');
    vault.repo('solo');
    vault.folder('client-a/notes-only');

    const result = await vault.scan();

    expect(result).toEqual({
      status: 'ok',
      repos: [
        { id: 'client-a/project-one', name: 'project-one', vaultPath: 'client-a/project-one', absPath: join(vault.root, 'client-a/project-one') },
        { id: 'client-b/project-two', name: 'project-two', vaultPath: 'client-b/project-two', absPath: join(vault.root, 'client-b/project-two') },
        { id: 'solo', name: 'solo', vaultPath: 'solo', absPath: join(vault.root, 'solo') },
      ],
    });
  });

  it('returns an empty list when there is no repository', async () => {
    const vault = createVault();
    vault.folder('notes/daily');

    await expect(vault.scan()).resolves.toEqual({ status: 'ok', repos: [] });
  });

  it('never descends into a repository, so a nested repository is ignored', async () => {
    const vault = createVault();
    vault.repo('outer');
    vault.repo('outer/inner');
    vault.repo('outer/docs/deep/inner-two');

    expect(reposOf(await vault.scan())).toEqual(['outer']);
  });

  it('reports rootIsRepo when the vault folder holds a .git folder or a .git file', async () => {
    const vault = createVault();
    vault.repo('project');
    mkdirSync(join(vault.root, '.git'));

    await expect(vault.scan()).resolves.toEqual({ status: 'rootIsRepo' });

    const fileVault = createVault();
    writeFileSync(join(fileVault.root, '.git'), 'gitdir: /somewhere/else\n');
    await expect(fileVault.scan()).resolves.toEqual({ status: 'rootIsRepo' });
  });

  it('counts a folder with a .git file (worktree or submodule style) as a repository', async () => {
    const vault = createVault();
    writeFileSync(join(vault.folder('worktree-copy'), '.git'), 'gitdir: /somewhere/else/.git/worktrees/copy\n');

    expect(reposOf(await vault.scan())).toEqual(['worktree-copy']);
  });

  it('skips the configuration folder, .trash and node_modules wherever they are', async () => {
    const vault = createVault();
    vault.repo('.obsidian/plugins/something');
    vault.repo('.trash/deleted-project');
    vault.repo('node_modules/package');
    vault.repo('client/node_modules/package');
    vault.repo('client/.trash/old');
    vault.repo('client/real');

    expect(reposOf(await vault.scan())).toEqual(['client/real']);
  });

  it('skips the configuration folder under the name Obsidian reports for it', async () => {
    const vault = createVault();
    vault.repo('.config-custom/plugins/x');
    vault.repo('.obsidian/plugins/y');

    expect(reposOf(await vault.scan({ configDir: '.config-custom' }))).toEqual(['.obsidian/plugins/y']);
  });

  it('skips excluded folders with everything below them: any slash style, any case, repositories included', async () => {
    const vault = createVault();
    vault.repo('clients/old');
    vault.repo('clients/old/nested-group/inner');
    vault.repo('clients/new');
    vault.repo('archive');
    vault.repo('archive-2023');
    vault.repo('Playground/test');

    const result = await vault.scan({ excludedFolders: ['clients/old', 'archive/', '\\playground', '', '../outside', 'nonexistent/path'] });

    expect(reposOf(result)).toEqual(['archive-2023', 'clients/new']);
  });

  it('stops at the maximum depth: a repository at the limit is found, one below it is not', async () => {
    const vault = createVault();
    vault.repo('a/b/c/d');
    vault.repo('a/b/c/d2/e');
    vault.repo('a/shallow');

    expect(reposOf(await vault.scan({ maxDepth: 4 }))).toEqual(['a/b/c/d', 'a/shallow']);
    expect(reposOf(await vault.scan({ maxDepth: 2 }))).toEqual(['a/shallow']);
    expect(reposOf(await vault.scan({ maxDepth: 5 }))).toEqual(['a/b/c/d', 'a/b/c/d2/e', 'a/shallow']);
    expect(reposOf(await vault.scan({ maxDepth: 1 }))).toEqual([]);
  });

  it('does not follow symbolic links', async () => {
    const vault = createVault();
    vault.repo('real/project');
    const outside = vault.sandbox.path('outside-repo');
    mkdirSync(join(outside, '.git'), { recursive: true });
    symlinkSync(outside, join(vault.root, 'linked-repo'), 'dir');
    symlinkSync(join(vault.root, 'real'), join(vault.root, 'linked-folder'), 'dir');

    expect(reposOf(await vault.scan())).toEqual(['real/project']);
  });

  it('copes with names that need care: spaces, accents and a repository folder that is also a name prefix of another', async () => {
    const vault = createVault();
    vault.repo('Café Notes/ünï project');
    vault.repo('proj');
    vault.repo('proj-extra');

    const result = await vault.scan({ excludedFolders: ['proj'] });

    expect(reposOf(result)).toEqual(['Café Notes/ünï project', 'proj-extra']);
  });
});

describe('RepoDiscovery, single mode', () => {
  it('accepts the vault folder itself when it is a repository, named after the vault', async () => {
    const vault = createVault();
    vault.sandbox.git(vault.root, 'init');

    const result = await vault.scan({ mode: 'single', singleRepoPath: '', vaultName: 'My Vault' });

    expect(result).toEqual({ status: 'ok', repos: [{ id: '', name: 'My Vault', vaultPath: '', absPath: vault.root }] });
  });

  it('accepts a sub-folder that is the top of a repository, even beside other repositories', async () => {
    const vault = createVault();
    vault.sandbox.git(vault.folder('clients/acme'), 'init');
    vault.sandbox.git(vault.folder('clients/beta'), 'init');

    const result = await vault.scan({ mode: 'single', singleRepoPath: 'clients\\acme/' });

    expect(result).toEqual({
      status: 'ok',
      repos: [{ id: 'clients/acme', name: 'acme', vaultPath: 'clients/acme', absPath: join(vault.root, 'clients/acme') }],
    });
  });

  it('reports singleNotRepo for a plain folder, a missing folder and a file', async () => {
    const vault = createVault();
    vault.folder('plain');
    writeFileSync(join(vault.root, 'note.md'), 'x');

    await expect(vault.scan({ mode: 'single', singleRepoPath: 'plain' })).resolves.toEqual({ status: 'singleNotRepo', path: 'plain' });
    await expect(vault.scan({ mode: 'single', singleRepoPath: 'missing' })).resolves.toEqual({ status: 'singleNotRepo', path: 'missing' });
    await expect(vault.scan({ mode: 'single', singleRepoPath: 'note.md' })).resolves.toEqual({ status: 'singleNotRepo', path: 'note.md' });
  });

  it('requires the folder to be the top of the repository, not a folder inside one', async () => {
    const vault = createVault();
    vault.sandbox.git(vault.root, 'init');
    vault.folder('docs/guides');

    await expect(vault.scan({ mode: 'single', singleRepoPath: 'docs/guides' })).resolves.toEqual({
      status: 'singleNotRepo',
      path: 'docs/guides',
    });
  });

  it('refuses a path that leaves the vault', async () => {
    const vault = createVault();
    vault.sandbox.git(vault.sandbox.root, 'init');

    const result = await vault.scan({ mode: 'single', singleRepoPath: '../' });

    expect(result.status).toBe('singleNotRepo');
  });

  it('does not report the vault root as a problem in single mode when it is a repository with sub-repositories', async () => {
    const vault = createVault();
    vault.sandbox.git(vault.root, 'init');
    vault.repo('inner');

    const result = await vault.scan({ mode: 'single', singleRepoPath: '' });

    expect(reposOf(result)).toEqual(['']);
  });
});
