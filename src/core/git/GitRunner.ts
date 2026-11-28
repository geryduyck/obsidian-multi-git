import { type SimpleGit, simpleGit,type SimpleGitOptions } from 'simple-git';

import { toGitError } from './errors';
import type { GitRunnerConfig } from './GitEnvironment';

/** What a caller may ask of a command that talks to a remote. */
export interface RawOptions {
  /**
   * The command talks to a remote: it runs with the network environment (never a prompt, the user's own
   * `core.sshCommand` kept) and git prints its progress, so a slow transfer is not mistaken for a silent hang.
   */
  network?: boolean;
  /** Stops the git process when the signal is aborted. The command then fails. */
  signal?: AbortSignal;
  /** Called whenever git reports the progress of a transfer (a percentage line). Only with `network`. */
  onProgress?: () => void;
  /** How long this command may stay silent before it is stopped, instead of the usual limit. Only with `network`. */
  blockTimeoutMs?: number;
}

/** Runs git commands in one repository. The interface the rest of the core depends on, so tests can supply a fake. */
export interface GitCommandRunner {
  /** Runs a command that may change the repository. Callers wrap these in the repository's OperationQueue. */
  raw(args: readonly string[], options?: RawOptions): Promise<string>;
  /** Runs a command that only reads (git does not take optional locks, so a status never blocks a commit). */
  read(args: readonly string[]): Promise<string>;
  /**
   * The bytes of one object (`:2:path`, `HEAD:path`), unchanged. A string would damage a file that is not text, so
   * previews of binary files use this. A runner that cannot do it leaves it out.
   */
  readBlob?(object: string): Promise<Uint8Array>;
}

/** Stops a git process that has been silent for this long. */
export const BLOCK_TIMEOUT_MS = 60_000;

/** Git always prints paths as they are, without quoting non-ASCII names (technical plan 3.4). */
const FIXED_CONFIG = ['core.quotePath=false'];

export type SimpleGitFactory = typeof simpleGit;

export interface GitRunnerOptions {
  /** How long a git process may stay silent before it is stopped. Replaceable for tests. */
  blockTimeoutMs?: number;
}

/**
 * One repository's gateway to git, built on simple-git's `raw()`.
 *
 * Arguments are always an array and are never joined into a shell string. Output is returned as git
 * printed it (untrimmed), so the callers' parsers see every byte. A failure is thrown as a GitError.
 */
export class GitRunner implements GitCommandRunner {
  private instances: { config: GitRunnerConfig; normal: SimpleGit; readOnly: SimpleGit } | null = null;
  /** The `core.sshCommand` of this repository, read once per environment configuration. */
  private ssh: { config: GitRunnerConfig; command: Promise<string | null> } | null = null;
  private readonly blockTimeoutMs: number;

  constructor(
    readonly baseDir: string,
    private readonly getConfig: () => GitRunnerConfig,
    private readonly factory: SimpleGitFactory = simpleGit,
    options: GitRunnerOptions = {},
  ) {
    this.blockTimeoutMs = options.blockTimeoutMs ?? BLOCK_TIMEOUT_MS;
  }

  raw(args: readonly string[], options?: RawOptions): Promise<string> {
    return this.run(args, false, options);
  }

  read(args: readonly string[]): Promise<string> {
    return this.run(args, true);
  }

  async readBlob(object: string): Promise<Uint8Array> {
    const args = ['cat-file', 'blob', object];
    try {
      const output: unknown = await this.instance(true).binaryCatFile(['blob', object]);
      if (output instanceof Uint8Array) return output;
      throw new Error('git did not return the file as bytes.');
    } catch (error) {
      throw toGitError(error, args);
    }
  }

  private async run(args: readonly string[], readOnly: boolean, options?: RawOptions): Promise<string> {
    try {
      const git = options?.network ? await this.networkInstance(options) : this.instance(readOnly);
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

  /**
   * A one-off instance for a command that talks to a remote. It carries the abort signal and the progress handler of
   * that command, which simple-git only accepts when an instance is made, and the environment with the user's own
   * `core.sshCommand` in front of the BatchMode option.
   */
  private async networkInstance(options: RawOptions): Promise<SimpleGit> {
    const config = this.getConfig();
    const sshCommand = await this.sshCommandOf(config);
    const onProgress = options.onProgress;
    return this.create(config, config.networkEnv(sshCommand), {
      ...(options.blockTimeoutMs === undefined ? {} : { timeout: { block: options.blockTimeoutMs } }),
      abort: options.signal,
      progress: onProgress
        ? () => {
            onProgress();
          }
        : undefined,
    });
  }

  /** `git config --get core.sshCommand` in this repository (it reads the global and system files too). Null when unset. */
  private sshCommandOf(config: GitRunnerConfig): Promise<string | null> {
    if (this.ssh?.config !== config) {
      const command = this.read(['config', '--get', 'core.sshCommand']).then(
        (output) => (output.trim() === '' ? null : output.trim()),
        () => null,
      );
      this.ssh = { config, command };
    }
    return this.ssh.command;
  }

  private create(config: GitRunnerConfig, env: NodeJS.ProcessEnv, extra: Partial<SimpleGitOptions> = {}): SimpleGit {
    // simple-git blocks GIT_* variables unless they are named here. These are the ones the
    // environment builder chose itself (or the user's own, such as GIT_SSH_COMMAND), not user input.
    const allowEnvironment = Object.keys(env).filter((key) => key.toUpperCase().startsWith('GIT_'));
    return this.factory({
      baseDir: this.baseDir,
      binary: config.binary,
      maxConcurrentProcesses: 4,
      timeout: { block: this.blockTimeoutMs },
      config: FIXED_CONFIG,
      allowConfig: ['core.quotePath'],
      allowEnvironment,
      // The binary path comes from the user's own settings or from our PATH search. It is started
      // without a shell, so characters such as spaces and brackets are harmless.
      unsafe: { allowUnsafeCustomBinary: true },
      ...extra,
    }).env(env);
  }
}
