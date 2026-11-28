import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

import { describe, expect, it } from 'vitest';

import { GitRunner } from '../../../src/core/git/GitRunner';
import { sandboxRunnerConfig } from '../../helpers/fakeGit';
import { commitFile, createSandbox, setIdentity } from '../../helpers/gitFixtures';
import { createSyncFixture, startServer, until } from '../../helpers/syncFixture';

const ID = 'project';

describe('git runs without any prompt (functional plan 8: authentication failures)', () => {
  it('fails fast with kind "auth" when the remote asks for a login, for fetch, pull and push, and never hangs', async () => {
    const server = await startServer((_request, response) => {
      response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Multi Git test"' });
      response.end('Login required');
    });
    try {
      const f = await createSyncFixture();
      f.git('remote', 'set-url', 'origin', `${server.url}/team/repo.git`);

      for (const action of ['fetch', 'pull', 'push'] as const) {
        const started = Date.now();
        const failure = await f.sync[action](ID).then(
          () => null,
          (error: unknown) => error,
        );

        expect(failure, `${action} must fail`).toMatchObject({ kind: 'auth' });
        // Well inside the test timeout, and far below the 60 seconds of the silence limit: git did not wait for anyone.
        expect(Date.now() - started, `${action} must not wait`).toBeLessThan(15_000);
        expect(f.store.context(ID)?.queue.busy).toBe(false);
        expect(f.sync.activity(ID)).toBeNull();
      }
      expect(server.requests).toBeGreaterThan(0);
    } finally {
      await server.close();
    }
  });

  it('keeps the raw text of git on the error, for "Show details"', async () => {
    const server = await startServer((_request, response) => {
      response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Multi Git test"' });
      response.end();
    });
    try {
      const f = await createSyncFixture();
      f.git('remote', 'set-url', 'origin', `${server.url}/team/repo.git`);

      const failure = await f.sync.fetch(ID).then(
        () => null,
        (error: unknown) => error as { stderr: string; args: string[] },
      );

      expect(failure?.stderr).toMatch(/could not read Username|terminal prompts disabled|Authentication failed/);
      expect(failure?.args).toEqual(['fetch', '--prune', 'origin']);
    } finally {
      await server.close();
    }
  });
});

describe('a remote that never answers (functional plan 8: cancel after 60 seconds without progress)', () => {
  it('Cancel kills the git process, ends in a clean state, and releases the queue for the next operation', async () => {
    const server = await startServer(() => {
      // Never answers.
    });
    try {
      const f = await createSyncFixture();
      f.git('remote', 'set-url', 'origin', `${server.url}/team/repo.git`);

      const fetching = f.sync.fetch(ID);
      await until(() => server.requests > 0, 'git to reach the server');
      expect(f.sync.activity(ID)).toMatchObject({ action: 'fetch', stalled: false });
      expect(f.store.getState(ID)?.busyLabel).toBe('Fetching');

      expect(f.sync.cancel(ID)).toBe(true);

      await expect(fetching).resolves.toEqual({ status: 'cancelled' });
      // The server saw the client go away: the process was really killed.
      await server.clientGone;
      expect(f.sync.activity(ID)).toBeNull();
      expect(f.store.getState(ID)?.busyLabel).toBeNull();
      expect(f.store.context(ID)?.queue.busy).toBe(false);
      expect(f.sync.cancel(ID)).toBe(false);

      // The queue works again: a local operation runs straight away.
      f.write('after.md', 'after\n');
      await f.changes.stageAll(ID);
      expect(f.git('status', '--porcelain')).toBe('A  after.md');
    } finally {
      await server.close();
    }
  });

  it('a pull that is cancelled leaves the repository as it was', async () => {
    const server = await startServer(() => undefined);
    try {
      const f = await createSyncFixture();
      f.git('remote', 'set-url', 'origin', `${server.url}/team/repo.git`);
      const head = f.git('rev-parse', 'HEAD');

      const pulling = f.sync.pull(ID);
      await until(() => server.requests > 0, 'git to reach the server');
      f.sync.cancel(ID);

      await expect(pulling).resolves.toEqual({ status: 'cancelled' });
      expect(f.git('rev-parse', 'HEAD')).toBe(head);
      expect(f.git('status', '--porcelain')).toBe('');
      expect(existsSync(`${f.dir}/.git/index.lock`)).toBe(false);
    } finally {
      await server.close();
    }
  });

  it('the silence limit also ends a hang: kind "timeout", a clean state and a released queue', async () => {
    const server = await startServer(() => undefined);
    try {
      const f = await createSyncFixture({ blockTimeoutMs: 400 });
      f.git('remote', 'set-url', 'origin', `${server.url}/team/repo.git`);
      const started = Date.now();

      await expect(f.sync.fetch(ID)).rejects.toMatchObject({ kind: 'timeout' });

      expect(Date.now() - started).toBeLessThan(15_000);
      expect(f.sync.activity(ID)).toBeNull();
      expect(f.store.context(ID)?.queue.busy).toBe(false);
      expect(f.store.getState(ID)?.busyLabel).toBeNull();
      await expect(f.sync.pull(ID)).rejects.toMatchObject({ kind: 'timeout' });
    } finally {
      await server.close();
    }
  });

  it('M4: looking at the shared copy for the delete dialog gives up after a short silence: it counts as unreadable, the queue is free and the delete keeps the shared copy', async () => {
    const server = await startServer(() => undefined);
    try {
      // The real limit is eight seconds; the test injects a small one. The default (the long silence limit) would end after 60 seconds.
      const f = await createSyncFixture({ inspectTimeoutMs: 400 });
      const { sandbox, author } = f.collab;
      sandbox.git(author.dir, 'switch', '-c', 'feature/x');
      commitFile(sandbox, author.dir, 'x.md', 'x\n', 'Colleague adds x');
      sandbox.git(author.dir, 'push', '-u', 'origin', 'feature/x');
      f.git('fetch', 'origin');
      f.git('switch', '--track', '-c', 'feature/x', 'origin/feature/x');
      f.git('switch', 'main');
      await f.store.refreshBranches(ID);
      f.git('remote', 'set-url', 'origin', `${server.url}/team/repo.git`);
      const started = Date.now();

      const plan = await f.branches.describeDelete(ID, 'feature/x');

      expect(Date.now() - started).toBeLessThan(15_000);
      expect(server.requests).toBeGreaterThan(0);
      // Not looked at: no number to show, and the dialog does not offer to delete it.
      expect(plan.remoteBranch).toEqual({ remote: 'origin', name: 'feature/x', notInDefault: null });
      expect(f.store.context(ID)?.queue.busy).toBe(false);

      const result = await f.branches.delete(ID, 'feature/x', { discardUnmerged: true, deleteRemote: true });

      expect(result).toMatchObject({ remoteDeleted: false, remoteKept: 'unreadable' });
      expect(f.git('branch', '--list', 'feature/x')).toBe('');
    } finally {
      await server.close();
    }
  });

  it('reports a remote that cannot be reached at all as kind "network"', async () => {
    const f = await createSyncFixture();
    // Nothing listens on port 1.
    f.git('remote', 'set-url', 'origin', 'http://127.0.0.1:1/team/repo.git');

    await expect(f.sync.fetch(ID)).rejects.toMatchObject({ kind: 'network' });
  });
});

describe('progress', () => {
  it('makes git print its progress, so a slow transfer is not mistaken for a silent hang, and tells the caller', async () => {
    const f = await createSyncFixture();
    f.colleaguePush('news.md', 'news\n');
    let reports = 0;

    await f.store.context(ID)?.runner.raw(['fetch', 'origin'], {
      network: true,
      onProgress: () => {
        reports += 1;
      },
    });

    expect(reports).toBeGreaterThan(0);
  });
});

describe('ssh (technical plan 3.1)', () => {
  it("keeps the user's core.sshCommand and only adds BatchMode, so keys and jump hosts keep working without prompts", async () => {
    const sandbox = createSandbox();
    const dir = sandbox.path('repo');
    mkdirSync(dir);
    sandbox.git(dir, 'init');
    setIdentity(sandbox, dir, { name: 'Test Person', email: 'test.person@example.test' });
    const record = sandbox.path('ssh-arguments.txt');
    const fakeSsh = sandbox.path('fake-ssh.sh');
    writeFileSync(fakeSsh, `#!/bin/sh\nprintf '%s\\n' "$@" > "${record}"\nexit 255\n`);
    chmodSync(fakeSsh, 0o755);
    sandbox.git(dir, 'config', 'core.sshCommand', fakeSsh);
    sandbox.git(dir, 'remote', 'add', 'origin', 'ssh://git@git.example.invalid/team/repo.git');
    const runner = new GitRunner(dir, () => sandboxRunnerConfig(sandbox));

    await expect(runner.raw(['fetch', 'origin'], { network: true })).rejects.toBeDefined();

    expect(existsSync(record)).toBe(true);
    const received = readFileSync(record, 'utf8').split('\n');
    expect(received.slice(0, 2)).toEqual(['-o', 'BatchMode=yes']);
    expect(received).toContain('git@git.example.invalid');
  });

  it('asks plain ssh for BatchMode when there is no core.sshCommand', async () => {
    const sandbox = createSandbox();
    const dir = sandbox.path('repo');
    mkdirSync(dir);
    sandbox.git(dir, 'init');
    const config = sandboxRunnerConfig(sandbox);

    expect(config.networkEnv(null).GIT_SSH_COMMAND).toBe('ssh -o BatchMode=yes');
    expect(config.networkEnv('ssh -i ~/.ssh/work').GIT_SSH_COMMAND).toBe('ssh -i ~/.ssh/work -o BatchMode=yes');
  });
});
