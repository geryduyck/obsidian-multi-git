import { type SimpleGit, simpleGit } from 'simple-git';

import { toGitError } from './errors';
import type { GitRunnerConfig } from './GitEnvironment';

/** Runs git commands in one repository. The interface the rest of the core depends on, so tests can supply a fake. */
export interface GitCommandRunner {
  /** Runs a command that may change the repository. Callers wrap these in the repository's OperationQueue. */
  raw(args: readonly string[]): Promise<string>;
  /** Runs a command that only reads (git does not take optional locks, so a status never blocks a commit). */
  read(args: readonly string[]): Promise<string>;
}

/** Stops a git process that has been silent for this long. */
export const BLOCK_TIMEOUT_MS = 60_000;

/** Git always prints paths as they are, without quoting non-ASCII names (technical plan 3.4). */
const FIXED_CONFIG = ['core.quotePath=false'];

export type SimpleGitFactory = typeof simpleGit;

/**
 * One repository's gateway to git, built on simple-git's `raw()`.
 *
 * Arguments are always an array and are never joined into a shell string. Output is returned as git
 * printed it (untrimmed), so the callers' parsers see every byte. A failure is thrown as a GitError.
 */
export class GitRunner implements GitCommandRunner {
  private instances: { config: GitRunnerConfig; normal: SimpleGit; readOnly: SimpleGit } | null = null;

  constructor(
    readonly baseDir: string,
    private readonly getConfig: () => GitRunnerConfig,
    private readonly factory: SimpleGitFactory = simpleGit,
  ) {}

  raw(args: readonly string[]): Promise<string> {
    return this.run(args, false);
  }

  read(args: readonly string[]): Promise<string> {
    return this.run(args, true);
  }

  private async run(args: readonly string[], readOnly: boolean): Promise<string> {
    try {
      const git = this.instance(readOnly);
      return await git.raw([...args]);
    } catch (error) {
      throw toGitError(error, args);
    }
  }

  /** The simple-git instances follow the environment: they are rebuilt when the binary or the environment changed. */
  private instance(readOnly: boolean): SimpleGit {
    const config = this.getConfig();
    if (this.instances?.config !== config) {
      this.instances = {
        config,
        normal: this.create(config, config.env),
        readOnly: this.create(config, config.readOnlyEnv),
      };
    }
    return readOnly ? this.instances.readOnly : this.instances.normal;
  }

  private create(config: GitRunnerConfig, env: NodeJS.ProcessEnv): SimpleGit {
    // simple-git blocks GIT_* variables unless they are named here. These are the ones the
    // environment builder chose itself (or the user's own, such as GIT_SSH_COMMAND), not user input.
    const allowEnvironment = Object.keys(env).filter((key) => key.toUpperCase().startsWith('GIT_'));
    return this.factory({
      baseDir: this.baseDir,
      binary: config.binary,
      maxConcurrentProcesses: 4,
      timeout: { block: BLOCK_TIMEOUT_MS },
      config: FIXED_CONFIG,
      allowConfig: ['core.quotePath'],
      allowEnvironment,
      // The binary path comes from the user's own settings or from our PATH search. It is started
      // without a shell, so characters such as spaces and brackets are harmless.
      unsafe: { allowUnsafeCustomBinary: true },
    }).env(env);
  }
}
