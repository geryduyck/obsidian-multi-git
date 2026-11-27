import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';

import { commitFile, createCollaboration, createSandbox, type Sandbox } from '../helpers/gitFixtures';

const persistentSandboxes: Sandbox[] = [];

afterEach(() => {
  vi.unstubAllEnvs();
});

afterAll(() => {
  for (const sandbox of persistentSandboxes) sandbox.cleanup();
});

describe('git fixtures', () => {
  describe('createSandbox', () => {
    it('writes an isolated global config and points git at it', () => {
      const sandbox = createSandbox();

      expect(sandbox.env.HOME).toBe(sandbox.home);
      expect(sandbox.env.GIT_CONFIG_NOSYSTEM).toBe('1');
      expect(sandbox.env.GIT_CONFIG_GLOBAL).toBe(join(sandbox.home, '.gitconfig'));
      expect(sandbox.env.GIT_TERMINAL_PROMPT).toBe('0');
      expect(readFileSync(join(sandbox.home, '.gitconfig'), 'utf8')).toContain('defaultBranch = main');
    });

    it('only ever reads configuration files that live inside the sandbox', () => {
      const sandbox = createSandbox();
      const repo = sandbox.path('repo');
      sandbox.git(sandbox.root, 'init', repo);

      const origins = sandbox
        .git(repo, 'config', '--list', '--show-origin')
        .split('\n')
        .map((line) => line.split('\t')[0] ?? '');

      expect(origins.length).toBeGreaterThan(0);
      for (const origin of origins) {
        expect(origin).toMatch(/^file:/);
        // Repository-local files are reported relative to the working directory, the global one by absolute path.
        const file = resolve(repo, origin.slice('file:'.length));
        expect(file.startsWith(sandbox.root)).toBe(true);
      }
      expect(origins).toContain(`file:${join(sandbox.home, '.gitconfig')}`);
      expect(origins.join('\n')).not.toContain(homedir());
    });

    it('creates repositories on main by default', () => {
      const sandbox = createSandbox();
      const repo = sandbox.path('repo');
      sandbox.git(sandbox.root, 'init', repo);

      expect(sandbox.git(repo, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
    });

    it('drops GIT_* variables inherited from the calling process', () => {
      vi.stubEnv('GIT_AUTHOR_NAME', 'Leaky Author');
      vi.stubEnv('GIT_DIR', '/nonexistent/.git');

      const sandbox = createSandbox();

      expect(sandbox.env.GIT_AUTHOR_NAME).toBeUndefined();
      expect(sandbox.env.GIT_DIR).toBeUndefined();
    });

    it('sets LC_ALL=C, so git messages can be matched', () => {
      const sandbox = createSandbox();

      expect(sandbox.env.LC_ALL).toBe('C');
    });

    it('fails a commit that has no identity, instead of guessing one from the machine', () => {
      const sandbox = createSandbox();
      const repo = sandbox.path('repo');
      sandbox.git(sandbox.root, 'init', repo);
      sandbox.writeFile(repo, 'a.md', 'one\n');
      sandbox.git(repo, 'add', '--', 'a.md');

      expect(readFileSync(join(sandbox.home, '.gitconfig'), 'utf8')).toContain('useConfigOnly = true');
      expect(() => sandbox.git(repo, 'commit', '-m', 'No identity')).toThrow(/no email was given|identity unknown|auto-detection is disabled/i);
    });

    it('still fails that commit when the calling process has EMAIL, NAME or GIT_AUTHOR_* set', () => {
      vi.stubEnv('EMAIL', 'leak@example.test');
      vi.stubEnv('NAME', 'Leaky Name');
      vi.stubEnv('GIT_AUTHOR_NAME', 'Leaky Author');
      vi.stubEnv('GIT_AUTHOR_EMAIL', 'leaky.author@example.test');
      vi.stubEnv('GIT_COMMITTER_NAME', 'Leaky Committer');
      vi.stubEnv('GIT_COMMITTER_EMAIL', 'leaky.committer@example.test');
      const sandbox = createSandbox();
      const repo = sandbox.path('repo');
      sandbox.git(sandbox.root, 'init', repo);
      sandbox.writeFile(repo, 'a.md', 'one\n');
      sandbox.git(repo, 'add', '--', 'a.md');

      for (const name of ['EMAIL', 'NAME', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
        expect(sandbox.env[name]).toBeUndefined();
      }
      expect(() => sandbox.git(repo, 'commit', '-m', 'No identity')).toThrow(/no email was given|identity unknown|auto-detection is disabled/i);
    });

    it('refuses to run git outside the sandbox', () => {
      const sandbox = createSandbox();

      expect(() => sandbox.git(homedir(), 'status')).toThrow(/outside the sandbox/);
      expect(() => sandbox.git(join(sandbox.root, '..'), 'status')).toThrow(/outside the sandbox/);
    });

    it('reports git failures with the command and its stderr', () => {
      const sandbox = createSandbox();

      expect(() => sandbox.git(sandbox.root, 'rev-parse', '--verify', 'no-such-ref')).toThrow(/git rev-parse --verify no-such-ref failed/);
    });

    it('keeps leading spaces of the output, as porcelain status needs them', () => {
      const sandbox = createSandbox();
      const repo = sandbox.path('repo');
      sandbox.git(sandbox.root, 'init', repo);
      sandbox.git(repo, 'config', 'user.name', 'Tester');
      sandbox.git(repo, 'config', 'user.email', 'tester@example.test');
      commitFile(sandbox, repo, 'a.md', 'one\n', 'Add a');
      sandbox.writeFile(repo, 'a.md', 'two\n');

      expect(sandbox.git(repo, 'status', '--porcelain')).toBe(' M a.md');
    });

    it('removes the folder on cleanup, and cleanup can be repeated', () => {
      const sandbox = createSandbox();
      expect(existsSync(sandbox.root)).toBe(true);

      sandbox.cleanup();
      sandbox.cleanup();

      expect(existsSync(sandbox.root)).toBe(false);
    });
  });

  describe('persistent sandboxes', () => {
    it('are created like any other sandbox', () => {
      const sandbox = createSandbox('mgit-test-', { persistent: true });
      persistentSandboxes.push(sandbox);

      expect(existsSync(sandbox.root)).toBe(true);
    });

    it('survive the end of the test that created them, and go away on explicit cleanup', () => {
      const [sandbox] = persistentSandboxes;

      expect(sandbox && existsSync(sandbox.root)).toBe(true);
      sandbox?.cleanup();
      expect(sandbox && existsSync(sandbox.root)).toBe(false);
    });
  });

  describe('createCollaboration', () => {
    it('creates a bare remote and two clones that share the initial commit on main', () => {
      const { sandbox, remote, author, reviewer } = createCollaboration();

      expect(sandbox.git(remote, 'rev-parse', '--is-bare-repository')).toBe('true');
      expect(sandbox.git(author.dir, 'symbolic-ref', '--short', 'HEAD')).toBe('main');
      expect(sandbox.git(reviewer.dir, 'symbolic-ref', '--short', 'HEAD')).toBe('main');

      const initial = sandbox.git(author.dir, 'rev-parse', 'HEAD');
      expect(sandbox.git(reviewer.dir, 'rev-parse', 'HEAD')).toBe(initial);
      expect(sandbox.git(remote, 'rev-parse', 'refs/heads/main')).toBe(initial);
      expect(sandbox.git(author.dir, 'log', '-1', '--format=%s')).toBe('Initial commit');
      expect(sandbox.git(author.dir, 'rev-list', '--count', 'HEAD')).toBe('1');
    });

    it('gives each clone its own identity, and commits carry it', () => {
      const { sandbox, author, reviewer } = createCollaboration();

      expect(author.name).not.toBe(reviewer.name);
      expect(author.email).not.toBe(reviewer.email);
      expect(sandbox.git(author.dir, 'config', 'user.name')).toBe(author.name);
      expect(sandbox.git(author.dir, 'config', 'user.email')).toBe(author.email);
      expect(sandbox.git(reviewer.dir, 'config', 'user.name')).toBe(reviewer.name);
      expect(sandbox.git(reviewer.dir, 'config', 'user.email')).toBe(reviewer.email);

      commitFile(sandbox, reviewer.dir, 'notes.md', 'hello\n', 'Reviewer note');
      expect(sandbox.git(reviewer.dir, 'log', '-1', '--format=%an <%ae>')).toBe(`${reviewer.name} <${reviewer.email}>`);
      expect(sandbox.git(author.dir, 'log', '-1', '--format=%an <%ae>')).toBe(`${author.name} <${author.email}>`);
    });

    it('lets the clones exchange work through the remote', () => {
      const { sandbox, author, reviewer } = createCollaboration();

      const sha = commitFile(sandbox, author.dir, 'docs/intro.md', 'Welcome\n', 'Add intro');
      sandbox.git(author.dir, 'push', 'origin', 'main');
      sandbox.git(reviewer.dir, 'pull', '--no-rebase', '--no-edit');

      expect(sandbox.git(reviewer.dir, 'rev-parse', 'HEAD')).toBe(sha);
      expect(readFileSync(join(reviewer.dir, 'docs', 'intro.md'), 'utf8')).toBe('Welcome\n');
    });

    it('reports a rejected push when the remote has moved on', () => {
      const { sandbox, author, reviewer } = createCollaboration();

      commitFile(sandbox, author.dir, 'a.md', 'a\n', 'Author change');
      sandbox.git(author.dir, 'push', 'origin', 'main');
      commitFile(sandbox, reviewer.dir, 'b.md', 'b\n', 'Reviewer change');

      expect(() => sandbox.git(reviewer.dir, 'push', 'origin', 'main')).toThrow(/rejected/);
    });

    it('can be created inside an existing sandbox', () => {
      const sandbox = createSandbox();
      const collaboration = createCollaboration({}, sandbox);

      expect(collaboration.sandbox).toBe(sandbox);
      expect(collaboration.remote).toBe(sandbox.path('remote.git'));
    });
  });
});
