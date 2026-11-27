import { existsSync, mkdirSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { GitError } from '../../../src/core/git/errors';
import { GitRunner } from '../../../src/core/git/GitRunner';
import { sandboxRunnerConfig } from '../../helpers/fakeGit';
import { commitFile, createSandbox, setIdentity } from '../../helpers/gitFixtures';

function createRepo(): { dir: string; runner: GitRunner; sandbox: ReturnType<typeof createSandbox> } {
  const sandbox = createSandbox();
  const dir = sandbox.path('repo');
  mkdirSync(dir);
  sandbox.git(dir, 'init');
  setIdentity(sandbox, dir, { name: 'Test Person', email: 'test.person@example.test' });
  return { dir, sandbox, runner: new GitRunner(dir, () => sandboxRunnerConfig(sandbox)) };
}

describe('GitRunner (real git)', () => {
  it('runs commands with argument arrays: text with quotes, spaces and shell characters stays text', async () => {
    const { dir, runner, sandbox } = createRepo();
    sandbox.writeFile(dir, 'a.md', 'one');
    await runner.raw(['add', '--', 'a.md']);
    const message = 'say "hi" && touch pwned; echo $HOME `id`';

    await runner.raw(['commit', '-m', message]);

    expect(await runner.read(['log', '-1', '--format=%s'])).toBe(`${message}\n`);
    expect(existsSync(sandbox.path('repo', 'pwned'))).toBe(false);
    expect(existsSync(sandbox.path('pwned'))).toBe(false);
  });

  it('prints non-ASCII file names as they are (core.quotePath=false) and keeps names with spaces whole', async () => {
    const { dir, runner, sandbox } = createRepo();
    sandbox.writeFile(dir, 'notes/ünï-cøde.md', 'x');
    sandbox.writeFile(dir, 'notes/with space.md', 'x');

    const short = await runner.read(['status', '--porcelain', '--', 'notes/ünï-cøde.md']);
    const names = await runner.read(['ls-files', '-z', '--others', '--', 'notes']);

    expect(short).toBe('?? notes/ünï-cøde.md\n');
    expect(names.split('\0').filter(Boolean).sort()).toEqual(['notes/with space.md', 'notes/ünï-cøde.md']);
  });

  it('keeps leading spaces in the output, which porcelain status needs', async () => {
    const { dir, runner, sandbox } = createRepo();
    commitFile(sandbox, dir, 'a.md', 'one', 'first');
    sandbox.writeFile(dir, 'a.md', 'two');

    expect(await runner.read(['status', '--porcelain'])).toBe(' M a.md\n');
  });

  it('throws a GitError with kind notARepo and the raw stderr outside a repository', async () => {
    const sandbox = createSandbox();
    const dir = sandbox.path('plain');
    mkdirSync(dir);
    const runner = new GitRunner(dir, () => sandboxRunnerConfig(sandbox));

    const failure = await runner.read(['status']).then(
      () => null,
      (error: unknown) => error,
    );

    expect(failure).toBeInstanceOf(GitError);
    expect((failure as GitError).kind).toBe('notARepo');
    expect((failure as GitError).stderr).toContain('not a git repository');
    expect((failure as GitError).args).toEqual(['status']);
  });

  it('reports a folder that no longer exists as notARepo, and a missing git program as gitMissing', async () => {
    const sandbox = createSandbox();

    const gone = new GitRunner(sandbox.path('gone'), () => sandboxRunnerConfig(sandbox));
    await expect(gone.read(['status'])).rejects.toMatchObject({ kind: 'notARepo' });

    const dir = sandbox.path('here');
    mkdirSync(dir);
    const noGit = new GitRunner(dir, () => sandboxRunnerConfig(sandbox, '/nonexistent/path with space (x86)/git'));
    await expect(noGit.read(['status'])).rejects.toMatchObject({ kind: 'gitMissing' });
  });

  it('rebuilds itself when the environment configuration object changes', async () => {
    const { dir, sandbox } = createRepo();
    let config = sandboxRunnerConfig(sandbox, '/nonexistent/git');
    const runner = new GitRunner(dir, () => config);

    await expect(runner.read(['status'])).rejects.toMatchObject({ kind: 'gitMissing' });
    config = sandboxRunnerConfig(sandbox);

    await expect(runner.read(['status', '--porcelain'])).resolves.toBe('');
  });
});
