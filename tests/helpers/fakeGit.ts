import { buildGitEnv, GitEnvironment, type GitEnvironmentOptions, type GitRunnerConfig, splitPath } from '../../src/core/git/GitEnvironment';

/**
 * A GitEnvironment that never starts a process or reads the machine: git is "found" at /usr/bin/git
 * and answers `git version 2.50.0`, and the login shell reports a fixed PATH. Options replace parts.
 */
export function createFakeGitEnvironment(options: GitEnvironmentOptions = {}): GitEnvironment {
  return new GitEnvironment({
    platform: 'linux',
    baseEnv: { PATH: '/usr/bin:/bin', SHELL: '/bin/zsh', HOME: '/home/test' },
    homeDir: '/home/test',
    exec: (file) => Promise.resolve({ stdout: file === '/bin/zsh' ? '__MGIT__/opt/tools/bin:/usr/bin__MGIT__' : 'git version 2.50.0\n' }),
    isExecutable: (path) => Promise.resolve(path === '/usr/bin/git'),
    ...options,
  });
}

/** The runner configuration for a sandbox: real git, the sandbox's isolated user configuration, no ambient GIT_* variables. */
export function sandboxRunnerConfig(sandbox: { env: NodeJS.ProcessEnv }, binary = 'git'): GitRunnerConfig {
  const pathEntries = splitPath(sandbox.env.PATH ?? '');
  return {
    binary,
    env: buildGitEnv(sandbox.env, { pathEntries, readOnly: false }),
    readOnlyEnv: buildGitEnv(sandbox.env, { pathEntries, readOnly: true }),
    networkEnv: (sshCommand) => buildGitEnv(sandbox.env, { pathEntries, readOnly: false, sshCommand }),
  };
}
