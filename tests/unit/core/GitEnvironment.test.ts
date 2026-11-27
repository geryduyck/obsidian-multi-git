import { describe, expect, it, vi } from 'vitest';

import {
  buildGitEnv,
  type ExecFileFn,
  findGitBinary,
  GitEnvironment,
  mergePathEntries,
  parseGitVersion,
  parseLoginShellPath,
  sshBatchCommand,
  UNIX_FALLBACK_PATHS,
  WINDOWS_FALLBACK_PATHS,
} from '../../../src/core/git/GitEnvironment';
import { fileManagerCommand } from '../../../src/core/system/openFolder';
import { createFakeGitEnvironment } from '../../helpers/fakeGit';

describe('parseLoginShellPath', () => {
  it('reads the PATH between the markers and ignores the noise a shell prints around it', () => {
    const output = 'Last login: Tue\nWelcome!\n__MGIT__/opt/homebrew/bin:/usr/bin:relative/bin::/Users/me/.local/bin__MGIT__\nbye\n';

    expect(parseLoginShellPath(output)).toEqual(['/opt/homebrew/bin', '/usr/bin', '/Users/me/.local/bin']);
  });

  it('returns null when the markers are missing', () => {
    expect(parseLoginShellPath('nothing useful')).toBeNull();
    expect(parseLoginShellPath('__MGIT__/usr/bin')).toBeNull();
  });
});

describe('mergePathEntries', () => {
  it('keeps the first occurrence and the order, earlier lists first', () => {
    expect(mergePathEntries(['/a', '/b'], ['/b', '/c'], ['/a', '/d'])).toEqual(['/a', '/b', '/c', '/d']);
    expect(mergePathEntries([], [])).toEqual([]);
  });
});

describe('buildGitEnv', () => {
  const entries = ['/opt/homebrew/bin', '/usr/bin'];

  it('sets the variables of technical plan 3.1, and keeps Git Credential Manager from opening a window', () => {
    const env = buildGitEnv({ HOME: '/home/me' }, { pathEntries: entries, readOnly: true });

    expect(env.GIT_TERMINAL_PROMPT).toBe('0');
    expect(env.GCM_INTERACTIVE).toBe('never');
    expect(env.GIT_SSH_COMMAND).toBe('ssh -o BatchMode=yes');
    expect(env.LC_ALL).toBe('C');
    expect(env.GIT_OPTIONAL_LOCKS).toBe('0');
    expect(env.PATH).toBe('/opt/homebrew/bin:/usr/bin');
    expect(env.HOME).toBe('/home/me');
  });

  it('never lets Git Credential Manager be interactive, whatever the user has in the environment', () => {
    expect(buildGitEnv({ GCM_INTERACTIVE: 'always' }, { pathEntries: entries, readOnly: false }).GCM_INTERACTIVE).toBe('never');
    expect(buildGitEnv({}, { pathEntries: entries, readOnly: false }).GCM_INTERACTIVE).toBe('never');
  });

  it("builds on the user's core.sshCommand instead of replacing it: the command stays, BatchMode is added", () => {
    const withKey = buildGitEnv({}, { pathEntries: entries, readOnly: false, sshCommand: 'ssh -i ~/.ssh/work_ed25519 -o IdentitiesOnly=yes' });
    const spaces = buildGitEnv({}, { pathEntries: entries, readOnly: false, sshCommand: '  /usr/bin/ssh -F /tmp/config  ' });
    const none = buildGitEnv({}, { pathEntries: entries, readOnly: false, sshCommand: null });
    const empty = buildGitEnv({}, { pathEntries: entries, readOnly: false, sshCommand: '   ' });

    expect(withKey.GIT_SSH_COMMAND).toBe('ssh -i ~/.ssh/work_ed25519 -o IdentitiesOnly=yes -o BatchMode=yes');
    expect(spaces.GIT_SSH_COMMAND).toBe('/usr/bin/ssh -F /tmp/config -o BatchMode=yes');
    expect(none.GIT_SSH_COMMAND).toBe('ssh -o BatchMode=yes');
    expect(empty.GIT_SSH_COMMAND).toBe('ssh -o BatchMode=yes');
    expect(sshBatchCommand()).toBe('ssh -o BatchMode=yes');
  });

  it('the environment variables of the user come before core.sshCommand', () => {
    const variable = buildGitEnv({ GIT_SSH_COMMAND: 'ssh -i ~/.ssh/own' }, { pathEntries: entries, readOnly: false, sshCommand: 'ssh -i ~/.ssh/config' });
    const program = buildGitEnv({ GIT_SSH: '/usr/local/bin/my-ssh' }, { pathEntries: entries, readOnly: false, sshCommand: 'ssh -i ~/.ssh/config' });

    expect(variable.GIT_SSH_COMMAND).toBe('ssh -i ~/.ssh/own');
    expect(program.GIT_SSH_COMMAND).toBeUndefined();
  });

  it('adds GIT_OPTIONAL_LOCKS only for read-only calls', () => {
    expect(buildGitEnv({}, { pathEntries: entries, readOnly: false }).GIT_OPTIONAL_LOCKS).toBeUndefined();
  });

  it("keeps the user's own GIT_SSH_COMMAND or GIT_SSH instead of forcing BatchMode", () => {
    const own = buildGitEnv({ GIT_SSH_COMMAND: 'ssh -i ~/.ssh/work' }, { pathEntries: entries, readOnly: false });
    const program = buildGitEnv({ GIT_SSH: '/usr/local/bin/my-ssh' }, { pathEntries: entries, readOnly: false });

    expect(own.GIT_SSH_COMMAND).toBe('ssh -i ~/.ssh/work');
    expect(program.GIT_SSH_COMMAND).toBeUndefined();
    expect(program.GIT_SSH).toBe('/usr/local/bin/my-ssh');
  });

  it('never lets a stray GIT_DIR or GIT_INDEX_FILE through, but keeps the user-level configuration variables', () => {
    const env = buildGitEnv(
      { GIT_DIR: '/elsewhere/.git', GIT_INDEX_FILE: '/tmp/index', GIT_WORK_TREE: '/x', GIT_EDITOR: 'vim', GIT_CONFIG_GLOBAL: '/home/me/.gitconfig', GIT_CONFIG_NOSYSTEM: '1' },
      { pathEntries: entries, readOnly: false },
    );

    expect(env.GIT_DIR).toBeUndefined();
    expect(env.GIT_INDEX_FILE).toBeUndefined();
    expect(env.GIT_WORK_TREE).toBeUndefined();
    expect(env.GIT_EDITOR).toBeUndefined();
    expect(env.GIT_CONFIG_GLOBAL).toBe('/home/me/.gitconfig');
    expect(env.GIT_CONFIG_NOSYSTEM).toBe('1');
  });

  it('drops the editor, pager and askpass variables of an interactive shell (simple-git refuses to start with them)', () => {
    const env = buildGitEnv(
      { EDITOR: 'vim', VISUAL: 'code -w', PAGER: 'less', SSH_ASKPASS: '/usr/bin/askpass', PREFIX: '/usr/local', LANG: 'en_GB.UTF-8', SSH_AUTH_SOCK: '/tmp/agent' },
      { pathEntries: entries, readOnly: false },
    );

    for (const name of ['EDITOR', 'VISUAL', 'PAGER', 'SSH_ASKPASS', 'PREFIX']) expect(env[name]).toBeUndefined();
    expect(env.LANG).toBe('en_GB.UTF-8');
    expect(env.SSH_AUTH_SOCK).toBe('/tmp/agent');
  });

  it('writes the search path into the variable the platform calls it, with the platform separator', () => {
    const env = buildGitEnv({ Path: 'C:\\Windows' }, { pathEntries: ['C:\\Program Files\\Git\\cmd', 'C:\\Windows'], readOnly: false, platform: 'win32' });

    expect(env.Path).toBe('C:\\Program Files\\Git\\cmd;C:\\Windows');
    expect(env.PATH).toBeUndefined();
  });
});

describe('parseGitVersion', () => {
  it('reads the version of git, with or without a vendor suffix', () => {
    expect(parseGitVersion('git version 2.54.0 (Apple Git-157)\n')).toBe('2.54.0 (Apple Git-157)');
    expect(parseGitVersion('git version 2.43.0')).toBe('2.43.0');
    expect(parseGitVersion('hello')).toBeNull();
  });
});

describe('findGitBinary', () => {
  it('returns the first folder with an executable git, by platform file name', async () => {
    const present = new Set(['/usr/bin/git', '/opt/homebrew/bin/git']);

    await expect(findGitBinary(['/opt/homebrew/bin', '/usr/bin'], 'darwin', (path) => Promise.resolve(present.has(path)))).resolves.toBe('/opt/homebrew/bin/git');
    await expect(findGitBinary(['/nowhere'], 'linux', (path) => Promise.resolve(present.has(path)))).resolves.toBeNull();
    await expect(findGitBinary(['C:\\Program Files\\Git\\cmd'], 'win32', (path) => Promise.resolve(path === 'C:\\Program Files\\Git\\cmd\\git.exe'))).resolves.toBe(
      'C:\\Program Files\\Git\\cmd\\git.exe',
    );
  });
});

describe('GitEnvironment.check', () => {
  it('finds git through the login shell PATH and reports path and version', async () => {
    const environment = createFakeGitEnvironment({ isExecutable: (path) => Promise.resolve(path === '/opt/tools/bin/git') });

    const check = await environment.check();

    expect(check).toEqual({ ok: true, path: '/opt/tools/bin/git', version: '2.50.0', error: null });
    expect(environment.runnerConfig().binary).toBe('/opt/tools/bin/git');
    expect(environment.runnerConfig().env.PATH).toBe(['/opt/tools/bin', '/usr/bin', '/bin', '/opt/homebrew/bin', '/usr/local/bin'].join(':'));
  });

  it('hands out the network environment of a repository: the same as the normal one, with its core.sshCommand', async () => {
    const environment = createFakeGitEnvironment();
    await environment.check();

    const config = environment.runnerConfig();

    expect(config.env.GIT_SSH_COMMAND).toBe('ssh -o BatchMode=yes');
    expect(config.networkEnv('ssh -i ~/.ssh/work').GIT_SSH_COMMAND).toBe('ssh -i ~/.ssh/work -o BatchMode=yes');
    expect(config.networkEnv(null)).toEqual(config.env);
    expect(config.networkEnv('ssh -i ~/.ssh/work').GIT_OPTIONAL_LOCKS).toBeUndefined();
    expect(config.networkEnv(null).GCM_INTERACTIVE).toBe('never');
  });

  it('merges the login shell PATH, the process PATH and the usual install folders, in that order and without duplicates', async () => {
    const environment = createFakeGitEnvironment();
    await environment.check();

    const entries = (environment.runnerConfig().env.PATH ?? '').split(':');

    expect(entries.slice(0, 2)).toEqual(['/opt/tools/bin', '/usr/bin']);
    for (const fallback of UNIX_FALLBACK_PATHS) expect(entries).toContain(fallback);
    expect(new Set(entries).size).toBe(entries.length);
  });

  it('reads the login shell once and caches it for the session', async () => {
    const exec = vi.fn<ExecFileFn>((file) => Promise.resolve({ stdout: file === '/bin/zsh' ? '__MGIT__/opt/tools/bin__MGIT__' : 'git version 2.50.0\n' }));
    const environment = createFakeGitEnvironment({ exec });

    await environment.check();
    await environment.check();

    const shellCalls = exec.mock.calls.filter(([file]) => file === '/bin/zsh');
    expect(shellCalls).toHaveLength(1);
    expect(shellCalls[0]?.[1]).toEqual(['-i', '-l', '-c', 'printf "__MGIT__%s__MGIT__" "$PATH"']);
    expect(shellCalls[0]?.[2].timeoutMs).toBe(10_000);
    expect(shellCalls[0]?.[2].env.MULTI_GIT_RESOLVING_ENVIRONMENT).toBe('1');
  });

  it('still works with the fallback folders when the login shell fails or times out', async () => {
    const exec: ExecFileFn = (file) => (file === '/bin/zsh' ? Promise.reject(new Error('timed out')) : Promise.resolve({ stdout: 'git version 2.50.0\n' }));
    const environment = createFakeGitEnvironment({ exec, isExecutable: (path) => Promise.resolve(path === '/opt/homebrew/bin/git') });

    await expect(environment.check()).resolves.toMatchObject({ ok: true, path: '/opt/homebrew/bin/git' });
  });

  it('reports "not found" when no folder has git, and reads the login shell again on the next check', async () => {
    let found = false;
    const exec = vi.fn<ExecFileFn>((file) => Promise.resolve({ stdout: file === '/bin/zsh' ? '__MGIT__/new/bin__MGIT__' : 'git version 2.50.0\n' }));
    const environment = createFakeGitEnvironment({ exec, isExecutable: (path) => Promise.resolve(found && path === '/new/bin/git') });

    const first = await environment.check();
    expect(first.ok).toBe(false);
    expect(first.path).toBeNull();
    expect(first.error).toMatch(/not found/i);

    found = true;
    const second = await environment.check();
    expect(second.ok).toBe(true);
    expect(exec.mock.calls.filter(([file]) => file === '/bin/zsh')).toHaveLength(2);
  });

  it('uses the configured path instead of searching, expands ~, and says why a bad path fails', async () => {
    const exec = vi.fn<ExecFileFn>((file) => {
      if (file === '/home/test/bin/git') return Promise.resolve({ stdout: 'git version 2.40.1\n' });
      if (file === '/bin/zsh') return Promise.resolve({ stdout: '__MGIT__/usr/bin__MGIT__' });
      return Promise.reject(new Error('spawn /nope ENOENT'));
    });
    const environment = createFakeGitEnvironment({ exec });
    environment.configure({ binaryPath: '~/bin/git' });

    await expect(environment.check()).resolves.toEqual({ ok: true, path: '/home/test/bin/git', version: '2.40.1', error: null });

    // "Test" may try a path that is not saved yet: the answer is not remembered.
    const other = await environment.check('/nope');
    expect(other).toEqual({ ok: false, path: '/nope', version: null, error: 'spawn /nope ENOENT' });
    expect(environment.current?.path).toBe('/home/test/bin/git');
  });

  it('rejects a program that does not answer like git', async () => {
    const environment = createFakeGitEnvironment({ exec: () => Promise.resolve({ stdout: 'GNU bash, version 5' }) });
    environment.configure({ binaryPath: '/bin/bash' });

    const check = await environment.check();

    expect(check.ok).toBe(false);
    expect(check.error).toMatch(/did not answer like git/);
  });

  it('uses the Windows folders and skips the login shell on Windows', async () => {
    const exec = vi.fn<ExecFileFn>(() => Promise.resolve({ stdout: 'git version 2.45.0.windows.1\n' }));
    const environment = new GitEnvironment({
      platform: 'win32',
      baseEnv: { Path: 'C:\\Windows\\System32', SHELL: 'C:\\x\\bash.exe' },
      exec,
      isExecutable: (path) => Promise.resolve(path === 'C:\\Program Files\\Git\\cmd\\git.exe'),
    });

    const check = await environment.check();

    expect(check).toMatchObject({ ok: true, path: 'C:\\Program Files\\Git\\cmd\\git.exe', version: '2.45.0.windows.1' });
    expect(exec).toHaveBeenCalledTimes(1);
    expect(WINDOWS_FALLBACK_PATHS[0]).toBe('C:\\Program Files\\Git\\cmd');
    expect(environment.runnerConfig().env.Path).toBe('C:\\Windows\\System32;C:\\Program Files\\Git\\cmd');
  });
});

describe('fileManagerCommand', () => {
  it('picks the right program per platform and passes the folder as one argument', () => {
    expect(fileManagerCommand('darwin', '/Users/me/My Vault/repo')).toEqual({ command: 'open', args: ['/Users/me/My Vault/repo'] });
    expect(fileManagerCommand('win32', 'C:\\My Vault\\repo')).toEqual({ command: 'explorer.exe', args: ['C:\\My Vault\\repo'] });
    expect(fileManagerCommand('linux', '/home/me/vault')).toEqual({ command: 'xdg-open', args: ['/home/me/vault'] });
  });
});
