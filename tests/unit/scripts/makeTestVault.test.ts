import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestVault, MARKER_FILE } from '../../../scripts/make-test-vault.mjs';
import { createSandbox, type Sandbox } from '../../helpers/gitFixtures';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'scripts', 'make-test-vault.mjs');

type Vault = ReturnType<typeof createTestVault>;

function repoNamed(vault: Vault, name: string): Vault['repos'][number] {
  const repo = vault.repos.find((candidate) => candidate.name === name);
  if (!repo) throw new Error(`No repo ${name} in the test vault`);
  return repo;
}

describe('scripts/make-test-vault.mjs', () => {
  describe('the generated vault', () => {
    // One vault for the read-only checks, one for the checks that change state (pull, fetch).
    let readOnly: { sandbox: Sandbox; vault: Vault };
    let mutable: { sandbox: Sandbox; vault: Vault };

    beforeAll(() => {
      for (const holder of ['readOnly', 'mutable'] as const) {
        const sandbox = createSandbox('mgit-vault-', { persistent: true });
        const vault = createTestVault({ dir: sandbox.path('vault') });
        if (holder === 'readOnly') readOnly = { sandbox, vault };
        else mutable = { sandbox, vault };
      }
    });

    afterAll(() => {
      readOnly.sandbox.cleanup();
      mutable.sandbox.cleanup();
    });

    it('puts the vault and its remotes next to each other and writes nothing else', () => {
      const { sandbox, vault } = readOnly;

      expect(vault.vaultDir).toBe(sandbox.path('vault'));
      expect(vault.remotesDir).toBe(sandbox.path('vault-remotes'));
      expect(readdirSync(sandbox.root).sort()).toEqual(['.home', 'vault', 'vault-remotes']);
    });

    it('marks both folders as created by the script', () => {
      const { vault } = readOnly;

      expect(existsSync(join(vault.vaultDir, MARKER_FILE))).toBe(true);
      expect(existsSync(join(vault.remotesDir, MARKER_FILE))).toBe(true);
    });

    it('is an Obsidian vault whose root is not a git repository', () => {
      const { vault } = readOnly;

      expect(existsSync(join(vault.vaultDir, '.obsidian'))).toBe(true);
      expect(existsSync(join(vault.vaultDir, '.git'))).toBe(false);
      expect(existsSync(join(vault.vaultDir, 'Welcome.md'))).toBe(true);
      expect(JSON.parse(readFileSync(join(vault.vaultDir, '.obsidian', 'community-plugins.json'), 'utf8'))).toEqual(['multi-git']);
    });

    it('contains four repositories at depth 1, 2, 3 and 2', () => {
      const { sandbox, vault } = readOnly;

      expect(vault.repos.map((repo) => repo.path)).toEqual(['project-alpha', 'clients/project-beta', 'archive/2024/project-gamma', 'clients/project-delta']);
      expect(vault.repos.map((repo) => repo.path.split('/').length)).toEqual([1, 2, 3, 2]);
      for (const repo of vault.repos) {
        expect(repo.dir).toBe(join(vault.vaultDir, repo.path));
        expect(existsSync(join(repo.dir, '.git'))).toBe(true);
        expect(sandbox.git(repo.dir, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
      }
    });

    it('gives every repository a bare remote in the remotes folder, tracked as origin/main', () => {
      const { sandbox, vault } = readOnly;

      for (const repo of vault.repos) {
        expect(repo.remote).toBe(join(vault.remotesDir, `${repo.name}.git`));
        expect(sandbox.git(repo.remote, 'rev-parse', '--is-bare-repository')).toBe('true');
        expect(sandbox.git(repo.dir, 'remote', 'get-url', 'origin')).toBe(repo.remote);
        expect(sandbox.git(repo.dir, 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/main');
      }
    });

    it('gives every repository a colleague clone with a different identity', () => {
      const { sandbox, vault } = readOnly;

      for (const repo of vault.repos) {
        expect(repo.colleagueDir).toBe(join(vault.remotesDir, 'colleague', repo.name));
        expect(sandbox.git(repo.colleagueDir, 'remote', 'get-url', 'origin')).toBe(repo.remote);
        expect(sandbox.git(repo.colleagueDir, 'config', 'user.email')).not.toBe(sandbox.git(repo.dir, 'config', 'user.email'));
        expect(sandbox.git(repo.colleagueDir, 'config', 'user.name')).not.toBe(sandbox.git(repo.dir, 'config', 'user.name'));
      }
    });

    it('has a repository inside project-alpha that git itself ignores', () => {
      const { sandbox, vault } = readOnly;
      const alpha = repoNamed(vault, 'project-alpha');
      const nested = join(alpha.dir, 'external', 'nested-repo');

      expect(existsSync(join(nested, '.git'))).toBe(true);
      expect(sandbox.git(nested, 'rev-parse', '--show-toplevel')).toBe(nested);
      expect(sandbox.git(alpha.dir, 'status', '--porcelain')).toBe('');
    });

    it('leaves uncommitted work in project-gamma', () => {
      const { sandbox, vault } = readOnly;
      const gamma = repoNamed(vault, 'project-gamma');

      expect(sandbox.git(gamma.dir, 'status', '--porcelain').split('\n').sort()).toEqual([' M notes/log.md', '?? notes/new-idea.md']);
    });

    it('lists what to try in MGIT-TEST-CASES.md, in the vault root and outside every repository', () => {
      const { vault } = readOnly;

      expect(vault.casesFile).toBe(join(vault.vaultDir, 'MGIT-TEST-CASES.md'));
      const text = readFileSync(vault.casesFile, 'utf8');
      for (const repo of vault.repos) expect(text).toContain(repo.name);
      for (const branch of ['budget-update', 'colleague/meeting-templates', 'colleague/fix-glossary-typos', 'colleague/earlier-launch', 'vera/launch-plan', 'vera/faq-update']) {
        expect(text).toContain(branch);
      }
      expect(text).not.toContain('\u2014');
    });

    it('shares review requests from the colleague in project-delta, each with a note in the format the plugin reads', () => {
      const { sandbox, vault } = readOnly;
      const delta = repoNamed(vault, 'project-delta');
      const colleague = sandbox.git(delta.colleagueDir, 'config', 'user.email');
      const noteOf = (dir: string, ref: string): string => sandbox.git(dir, 'log', '-1', '--format=%(trailers:key=Multi-Git-Review,valueonly)', ref);

      for (const branch of ['colleague/meeting-templates', 'colleague/fix-glossary-typos', 'colleague/earlier-launch']) {
        expect(noteOf(delta.remote, branch)).toBe('requested');
        expect(sandbox.git(delta.remote, 'log', '-1', '--format=%ae', branch)).toBe(colleague);
        expect(sandbox.git(delta.remote, 'log', '-1', '--format=%(trailers:key=Multi-Git-Reviewer,valueonly)', branch)).toBe(`Colin Colleague <${colleague}>`);
      }
      // The big one has three commits and a note, and every kind of change; the small one has one commit.
      expect(sandbox.git(delta.remote, 'rev-list', '--count', 'main..colleague/meeting-templates')).toBe('4');
      const kinds = sandbox.git(delta.remote, 'diff', '--name-status', 'main...colleague/meeting-templates').split('\n').map((line) => line.split('\t')[0]);
      expect(kinds.sort()).toEqual(['A', 'A', 'D', 'M', 'M', 'R100']);
      expect(sandbox.git(delta.remote, 'rev-list', '--count', 'main..colleague/fix-glossary-typos')).toBe('2');
      expect(sandbox.git(delta.remote, 'diff', '--name-only', 'main...colleague/fix-glossary-typos')).toBe('notes/glossary.md');
      // Nothing is fetched yet: the colleague's branches are unknown to Vera.
      expect(sandbox.git(delta.dir, 'branch', '--remotes', '--format=%(refname:short)').split('\n')).not.toContain('origin/colleague/meeting-templates');
    });

    it('answers the two branches Vera shared for review in project-delta, on the shared copy only', () => {
      const { sandbox, vault } = readOnly;
      const delta = repoNamed(vault, 'project-delta');
      const vera = sandbox.git(delta.dir, 'config', 'user.email');
      const colleague = sandbox.git(delta.colleagueDir, 'config', 'user.email');
      const noteOf = (dir: string, ref: string): string => sandbox.git(dir, 'log', '-1', '--format=%(trailers:key=Multi-Git-Review,valueonly)', ref);

      // Newest first: the answer of the colleague, the request note of Vera, the work of Vera.
      expect(sandbox.git(delta.remote, 'log', '--format=%ae', 'main..vera/launch-plan').split('\n')).toEqual([colleague, vera, vera]);
      expect(sandbox.git(delta.remote, 'log', '--format=%ae', 'main..vera/faq-update').split('\n')).toEqual([colleague, vera, vera]);
      expect(noteOf(delta.remote, 'vera/launch-plan')).toBe('changes-requested');
      expect(sandbox.git(delta.remote, 'log', '-1', '--format=%b', 'vera/launch-plan')).toContain('audit week');
      expect(noteOf(delta.remote, 'vera/faq-update')).toBe('approved');
      // Vera has not fetched the answers yet.
      expect(noteOf(delta.dir, 'origin/vera/launch-plan')).toBe('requested');
      expect(noteOf(delta.dir, 'origin/vera/faq-update')).toBe('requested');
      expect(sandbox.git(delta.dir, 'branch', '--format=%(refname:short)').split('\n')).toEqual(['main', 'vera/faq-update', 'vera/launch-plan']);
      expect(sandbox.git(delta.dir, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
    });

    // This one and the next run before the pull test below, which leaves project-alpha in the middle of a merge.
    it('prepares a second pull conflict in project-alpha, on the branch budget-update, with three kinds of file', () => {
      const { sandbox, vault } = mutable;
      const alpha = repoNamed(vault, 'project-alpha');

      sandbox.git(alpha.dir, 'switch', 'budget-update');
      sandbox.git(alpha.dir, 'fetch', 'origin');
      expect(sandbox.git(alpha.dir, 'rev-list', '--count', 'origin/budget-update..budget-update')).toBe('1');
      expect(sandbox.git(alpha.dir, 'rev-list', '--count', 'budget-update..origin/budget-update')).toBe('1');

      expect(() => sandbox.git(alpha.dir, 'pull', '--no-rebase', '--no-edit')).toThrow(/CONFLICT/);
      expect(sandbox.git(alpha.dir, 'status', '--porcelain').split('\n').sort()).toEqual(['UD notes/old-risks.md', 'UU assets/logo.png', 'UU data/budget.csv']);

      sandbox.git(alpha.dir, 'merge', '--abort');
      sandbox.git(alpha.dir, 'switch', 'main');
      expect(sandbox.git(alpha.dir, 'status', '--porcelain')).toBe('');
    });

    it('prepares a review in project-delta that conflicts with a newer commit on main when it is approved, and two that merge cleanly', () => {
      const { sandbox, vault } = mutable;
      const delta = repoNamed(vault, 'project-delta');

      sandbox.git(delta.dir, 'fetch', 'origin');
      expect(sandbox.git(delta.dir, 'rev-list', '--count', 'origin/main..main')).toBe('0');
      expect(() => sandbox.git(delta.dir, 'merge', '--no-edit', 'origin/colleague/earlier-launch')).toThrow(/CONFLICT \(content\): Merge conflict in notes\/roadmap\.md/);
      expect(sandbox.git(delta.dir, 'status', '--porcelain').split('\n').sort()).toEqual(['A  notes/launch-risks.md', 'UU notes/roadmap.md']);
      sandbox.git(delta.dir, 'merge', '--abort');

      sandbox.git(delta.dir, 'merge', '--no-edit', 'origin/colleague/meeting-templates');
      sandbox.git(delta.dir, 'merge', '--no-edit', 'origin/colleague/fix-glossary-typos');
      expect(sandbox.git(delta.dir, 'status', '--porcelain')).toBe('');
    });

    it('prepares a pull conflict in project-alpha: the colleague already pushed, the local change is not pushed yet', () => {
      const { sandbox, vault } = mutable;
      const alpha = repoNamed(vault, 'project-alpha');

      expect(sandbox.git(alpha.dir, 'rev-list', '--count', 'origin/main..main')).toBe('1');
      sandbox.git(alpha.dir, 'fetch', 'origin');
      expect(sandbox.git(alpha.dir, 'rev-list', '--count', 'main..origin/main')).toBe('1');

      expect(() => sandbox.git(alpha.dir, 'pull', '--no-rebase', '--no-edit')).toThrow(/CONFLICT \(content\): Merge conflict in notes\/plan\.md/);
      expect(sandbox.git(alpha.dir, 'status', '--porcelain')).toBe('UU notes/plan.md');
      const conflicted = readFileSync(join(alpha.dir, 'notes', 'plan.md'), 'utf8');
      expect(conflicted).toContain('Status: ready for review');
      expect(conflicted).toContain('Status: approved by the client');
      expect(conflicted).toContain('<<<<<<<');
    });

    it('prepares a review branch and news on main in project-beta, both unknown until the first fetch', () => {
      const { sandbox, vault } = mutable;
      const beta = repoNamed(vault, 'project-beta');

      expect(sandbox.git(beta.dir, 'branch', '--all', '--format=%(refname:short)')).toBe('main\norigin/main');

      sandbox.git(beta.dir, 'fetch', '--prune', 'origin');

      expect(sandbox.git(beta.dir, 'branch', '--remotes', '--format=%(refname:short)').split('\n')).toContain('origin/colleague/refresh-intro');
      expect(sandbox.git(beta.dir, 'rev-list', '--count', 'origin/main..origin/colleague/refresh-intro')).toBe('1');
      expect(sandbox.git(beta.dir, 'log', '-1', '--format=%ae', 'origin/colleague/refresh-intro')).toBe(sandbox.git(beta.colleagueDir, 'config', 'user.email'));
      expect(sandbox.git(beta.dir, 'rev-list', '--count', 'main..origin/main')).toBe('1');
      expect(sandbox.git(beta.dir, 'status', '--porcelain')).toBe('');
    });
  });

  describe('refusing to overwrite things', () => {
    it('writes into an existing empty folder', () => {
      const sandbox = createSandbox('mgit-vault-');
      mkdirSync(sandbox.path('vault'));

      const vault = createTestVault({ dir: sandbox.path('vault') });

      expect(vault.repos).toHaveLength(4);
    });

    it('refuses a vault folder that is not empty, and leaves it untouched', () => {
      const sandbox = createSandbox('mgit-vault-');
      sandbox.writeFile(sandbox.path('vault'), 'precious.md', 'keep me');

      expect(() => createTestVault({ dir: sandbox.path('vault') })).toThrow(/already exists and is not empty/);

      expect(readFileSync(sandbox.path('vault', 'precious.md'), 'utf8')).toBe('keep me');
      expect(existsSync(sandbox.path('vault-remotes'))).toBe(false);
    });

    it('refuses a remotes folder that is not empty, before creating the vault', () => {
      const sandbox = createSandbox('mgit-vault-');
      sandbox.writeFile(sandbox.path('vault-remotes'), 'precious.txt', 'keep me');

      expect(() => createTestVault({ dir: sandbox.path('vault') })).toThrow(/vault-remotes.*not empty/);

      expect(existsSync(sandbox.path('vault'))).toBe(false);
    });

    it('does not delete a non-empty folder without the marker, even with --force-recreate', () => {
      const sandbox = createSandbox('mgit-vault-');
      sandbox.writeFile(sandbox.path('vault'), 'precious.md', 'keep me');

      expect(() => createTestVault({ dir: sandbox.path('vault'), forceRecreate: true })).toThrow(/does not contain the \.mgit-test-vault marker/);

      expect(readFileSync(sandbox.path('vault', 'precious.md'), 'utf8')).toBe('keep me');
      expect(existsSync(sandbox.path('vault-remotes'))).toBe(false);
    });

    it('does not trust a marker file that was not written by the script', () => {
      const sandbox = createSandbox('mgit-vault-');
      sandbox.writeFile(sandbox.path('vault'), MARKER_FILE, 'someone else wrote this');
      sandbox.writeFile(sandbox.path('vault'), 'precious.md', 'keep me');

      expect(() => createTestVault({ dir: sandbox.path('vault'), forceRecreate: true })).toThrow(/marker/);

      expect(existsSync(sandbox.path('vault', 'precious.md'))).toBe(true);
    });

    it('deletes nothing when only one of the two folders carries the marker', () => {
      const sandbox = createSandbox('mgit-vault-');
      const first = createTestVault({ dir: sandbox.path('vault') });
      writeFileSync(join(first.remotesDir, MARKER_FILE), 'tampered');

      expect(() => createTestVault({ dir: sandbox.path('vault'), forceRecreate: true })).toThrow(/vault-remotes.*marker/);

      expect(existsSync(join(first.vaultDir, 'Welcome.md'))).toBe(true);
      expect(existsSync(first.repos[0]?.remote ?? '')).toBe(true);
    });

    it('rebuilds a vault it created earlier with --force-recreate, and only that', () => {
      const sandbox = createSandbox('mgit-vault-');
      const first = createTestVault({ dir: sandbox.path('vault') });
      sandbox.writeFile(first.vaultDir, 'stray.md', 'left behind by a manual test');
      sandbox.writeFile(sandbox.root, 'unrelated.txt', 'outside both folders');
      const messages: string[] = [];

      const second = createTestVault({ dir: sandbox.path('vault'), forceRecreate: true, log: (message) => messages.push(message) });

      expect(existsSync(join(second.vaultDir, 'stray.md'))).toBe(false);
      expect(second.repos).toHaveLength(4);
      expect(sandbox.git(second.repos[0]?.dir ?? '', 'rev-list', '--count', 'HEAD')).toBe('2');
      expect(readFileSync(sandbox.path('unrelated.txt'), 'utf8')).toBe('outside both folders');
      expect(messages.filter((m) => m.startsWith('Removing'))).toHaveLength(2);
    });

    it('refuses a symbolic link as the vault folder', () => {
      const sandbox = createSandbox('mgit-vault-');
      mkdirSync(sandbox.path('elsewhere'));
      symlinkSync(sandbox.path('elsewhere'), sandbox.path('vault'));

      expect(() => createTestVault({ dir: sandbox.path('vault') })).toThrow(/symbolic link/);

      expect(readdirSync(sandbox.path('elsewhere'))).toEqual([]);
    });

    it('refuses the filesystem root and the home folder', () => {
      expect(() => createTestVault({ dir: '/' })).toThrow(/Refusing to use/);
      expect(() => createTestVault({ dir: homedir() })).toThrow(/Refusing to use/);
    });

    it('expands a leading ~/ to the home folder', () => {
      const sandbox = createSandbox('mgit-vault-');
      const home = sandbox.path('home');
      mkdirSync(home);

      const vault = createTestVault({ dir: '~/my-vault', home });

      expect(vault.vaultDir).toBe(join(home, 'my-vault'));
      expect(vault.remotesDir).toBe(join(home, 'my-vault-remotes'));
      expect(existsSync(join(home, 'my-vault', 'Welcome.md'))).toBe(true);
      expect(existsSync(join(sandbox.root, '~'))).toBe(false);
    });

    it('refuses ~ itself: that is the home folder', () => {
      const sandbox = createSandbox('mgit-vault-');
      const home = sandbox.path('home');
      mkdirSync(home);

      expect(() => createTestVault({ dir: '~', home })).toThrow(/home folder/);
      expect(() => createTestVault({ dir: home, home })).toThrow(/home folder/);
      expect(readdirSync(home)).toEqual([]);
    });

    it('refuses a folder inside the project unless its name contains test-vault, and writes nothing', () => {
      const sandbox = createSandbox('mgit-vault-');
      const projectRoot = sandbox.path('project');
      mkdirSync(projectRoot);

      expect(() => createTestVault({ dir: join(projectRoot, 'notes'), projectRoot })).toThrow(/inside the project folder/);
      expect(() => createTestVault({ dir: projectRoot, projectRoot })).toThrow(/inside the project folder/);

      expect(readdirSync(projectRoot)).toEqual([]);
      expect(readdirSync(sandbox.root).sort()).toEqual(['.home', 'project']);
    });

    it('accepts folders inside the project whose name contains test-vault (the .gitignore ignores them)', () => {
      const sandbox = createSandbox('mgit-vault-');
      const projectRoot = sandbox.path('project');
      mkdirSync(projectRoot);

      const first = createTestVault({ dir: join(projectRoot, 'test-vault'), projectRoot });
      const second = createTestVault({ dir: join(projectRoot, 'my-test-vault'), projectRoot });

      expect(first.repos).toHaveLength(4);
      expect(second.remotesDir).toBe(join(projectRoot, 'my-test-vault-remotes'));
      expect(readdirSync(projectRoot).sort()).toEqual(['my-test-vault', 'my-test-vault-remotes', 'test-vault', 'test-vault-remotes']);
    });

    it('never touches the real project, not even with --force-recreate', () => {
      const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

      for (const dir of [join(projectRoot, 'src'), projectRoot, join(projectRoot, 'tests', 'unit')]) {
        expect(() => createTestVault({ dir, forceRecreate: true })).toThrow(/inside the project folder/);
      }

      expect(existsSync(join(projectRoot, 'src', 'main.ts'))).toBe(true);
      expect(existsSync(join(projectRoot, 'package.json'))).toBe(true);
    });

    it('needs a folder', () => {
      expect(() => createTestVault({ dir: '' })).toThrow(/Missing folder/);
    });
  });

  describe('command line', () => {
    function run(args: string[], env: NodeJS.ProcessEnv): { status: number | null; stdout: string; stderr: string } {
      const result = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env });
      return { status: result.status, stdout: result.stdout, stderr: result.stderr };
    }

    it('creates the vault, then tells how to use it', () => {
      const sandbox = createSandbox('mgit-vault-');

      const result = run([sandbox.path('vault')], sandbox.env);

      expect(result.status).toBe(0);
      expect(result.stdout).toContain(`Test vault ready: ${sandbox.path('vault')}`);
      expect(result.stdout).toContain('MGIT_TEST_VAULT=');
      expect(result.stdout).toContain('What to try');
      expect(result.stdout).toContain('colleague/earlier-launch');
      expect(existsSync(sandbox.path('vault', 'MGIT-TEST-CASES.md'))).toBe(true);
      expect(existsSync(sandbox.path('vault', 'clients', 'project-beta', '.git'))).toBe(true);
    });

    it('fails with a clear message when the folder is in use, and --force-recreate recreates it', () => {
      const sandbox = createSandbox('mgit-vault-');
      expect(run([sandbox.path('vault')], sandbox.env).status).toBe(0);

      const refused = run([sandbox.path('vault')], sandbox.env);
      expect(refused.status).toBe(1);
      expect(refused.stderr).toContain('make-test-vault:');
      expect(refused.stderr).toContain('--force-recreate');

      const recreated = run([sandbox.path('vault'), '--force-recreate'], sandbox.env);
      expect(recreated.status).toBe(0);
      expect(recreated.stdout).toContain('Removing the earlier test vault folder');
    });

    it('expands ~/ in the argument with the HOME of the caller (a quoted ~ is not expanded by the shell)', () => {
      const sandbox = createSandbox('mgit-vault-');
      const home = sandbox.path('home');
      mkdirSync(home);

      const result = run(['~/cli-vault'], { ...sandbox.env, HOME: home });

      expect(result.status).toBe(0);
      expect(existsSync(join(home, 'cli-vault', 'project-alpha', '.git'))).toBe(true);
    });

    it('rejects unknown options and a missing folder', () => {
      const sandbox = createSandbox('mgit-vault-');

      expect(run([sandbox.path('vault'), '--nope'], sandbox.env).status).toBe(1);
      expect(run([], sandbox.env).status).toBe(1);
      expect(existsSync(sandbox.path('vault'))).toBe(false);
    });
  });
});
