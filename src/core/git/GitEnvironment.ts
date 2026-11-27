import { execFile } from 'node:child_process';
import { constants as fsConstants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, win32 } from 'node:path';

/** Result of looking for git and asking it for its version. Shown in the settings tab and the "git not found" state. */
export interface GitCheck {
  ok: boolean;
  /** Absolute path of the git program that was tried, or null when none was found. */
  path: string | null;
  /** Version text, for example `2.54.0 (Apple Git-157)`. Null when git could not be run. */
  version: string | null;
  /** Why it failed. Null when `ok`. */
  error: string | null;
}

/** The binary and environments a GitRunner needs. The objects are stable between calls until the configuration changes. */
export interface GitRunnerConfig {
  binary: string;
  env: NodeJS.ProcessEnv;
  /** Same as `env` plus `GIT_OPTIONAL_LOCKS=0`, for commands that only read. */
  readOnlyEnv: NodeJS.ProcessEnv;
  /**
   * The environment of a command that talks to a remote. `sshCommand` is the `core.sshCommand` of the
   * repository (null when it has none): the user's own command stays in charge, only without prompts.
   */
  networkEnv(sshCommand: string | null): NodeJS.ProcessEnv;
}

export interface ExecResult {
  stdout: string;
}

export type ExecFileFn = (file: string, args: readonly string[], options: { env: NodeJS.ProcessEnv; timeoutMs: number }) => Promise<ExecResult>;

export interface GitEnvironmentOptions {
  platform?: NodeJS.Platform;
  /** The environment of the Obsidian process (default: process.env). */
  baseEnv?: NodeJS.ProcessEnv;
  homeDir?: string;
  /** Runs a program and returns its stdout. Rejects on a non-zero exit, a start failure or a timeout. */
  exec?: ExecFileFn;
  /** True when `path` is a file the user may run. */
  isExecutable?: (path: string) => Promise<boolean>;
  loginShellTimeoutMs?: number;
}

/** Marker printed around the PATH so that noise from shell start-up files can be told apart from it. */
export const PATH_MARKER = '__MGIT__';

export const LOGIN_SHELL_TIMEOUT_MS = 10_000;
export const GIT_VERSION_TIMEOUT_MS = 10_000;

/** Folders that hold git on macOS and Linux but are missing from the minimal PATH of an app started from the Dock. */
export const UNIX_FALLBACK_PATHS = ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'] as const;
export const WINDOWS_FALLBACK_PATHS = ['C:\\Program Files\\Git\\cmd'] as const;

/**
 * GIT_* variables of the calling process that are kept. Every other GIT_* variable is dropped, so a
 * stray `GIT_DIR` or `GIT_INDEX_FILE` (for example when Obsidian is started from a git hook) can
 * never point git at another repository.
 */
export const PASS_THROUGH_GIT_VARIABLES: ReadonlySet<string> = new Set([
  'GIT_SSH_COMMAND',
  'GIT_SSH',
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_SYSTEM',
  'GIT_CONFIG_NOSYSTEM',
  'GIT_EXEC_PATH',
]);

/**
 * Variables that only matter for an interactive session: an editor, a pager or a password dialog.
 * Git runs without a terminal here, so they are dropped. simple-git refuses to start when they are
 * present, which is why they must not leak in from the user's shell.
 */
export const DROPPED_VARIABLES: ReadonlySet<string> = new Set(['EDITOR', 'VISUAL', 'PAGER', 'SSH_ASKPASS', 'PREFIX']);

const SSH_BATCH_OPTION = '-o BatchMode=yes';

/**
 * The `GIT_SSH_COMMAND` that never waits for a password or a question: `ssh -o BatchMode=yes`. When the user has a
 * `core.sshCommand` (a key file, a jump host), that command is kept and only the option is added. An environment
 * variable beats the configuration in git, so leaving the command out would silently drop the user's choice.
 */
export function sshBatchCommand(configured?: string | null): string {
  const own = configured?.trim() ?? '';
  return own === '' ? `ssh ${SSH_BATCH_OPTION}` : `${own} ${SSH_BATCH_OPTION}`;
}

/** Pulls the PATH out of the output of the login shell command. Returns null when the markers are missing. */
export function parseLoginShellPath(stdout: string): string[] | null {
  const start = stdout.indexOf(PATH_MARKER);
  if (start < 0) return null;
  const from = start + PATH_MARKER.length;
  const end = stdout.indexOf(PATH_MARKER, from);
  if (end < 0) return null;
  return splitPath(stdout.slice(from, end));
}

/** Splits a PATH value into its absolute entries. */
export function splitPath(value: string, separator: string = delimiter): string[] {
  return value
    .split(separator)
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '' && (isAbsolute(entry) || win32.isAbsolute(entry)));
}

/** Joins PATH lists into one, keeping the first occurrence of every entry. Earlier lists win. */
export function mergePathEntries(...lists: readonly (readonly string[])[]): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const list of lists) {
    for (const entry of list) {
      if (seen.has(entry)) continue;
      seen.add(entry);
      merged.push(entry);
    }
  }
  return merged;
}

/** The name the PATH variable has in `env`: Windows calls it `Path`. */
function pathKey(env: NodeJS.ProcessEnv): string {
  return Object.keys(env).find((key) => key.toUpperCase() === 'PATH') ?? 'PATH';
}

/**
 * The environment for every git call (technical plan 3.1):
 *
 *   GIT_TERMINAL_PROMPT=0   git never waits for a password
 *   GCM_INTERACTIVE=never   Git Credential Manager never opens a window
 *   GIT_SSH_COMMAND         `ssh -o BatchMode=yes` (after the user's `core.sshCommand`, see `sshCommand`), only when
 *                           the user has not set GIT_SSH_COMMAND or GIT_SSH
 *   LC_ALL=C                messages are English, so errors can be matched
 *   GIT_OPTIONAL_LOCKS=0    only for read-only calls: status never takes the index lock
 */
export function buildGitEnv(
  baseEnv: NodeJS.ProcessEnv,
  options: {
    pathEntries: readonly string[];
    readOnly: boolean;
    platform?: NodeJS.Platform;
    /** The `core.sshCommand` of the repository, when known. Only used when the user has no GIT_SSH_COMMAND or GIT_SSH. */
    sshCommand?: string | null;
  },
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (DROPPED_VARIABLES.has(upper)) continue;
    if (upper.startsWith('GIT_') && !PASS_THROUGH_GIT_VARIABLES.has(upper)) continue;
    env[key] = value;
  }

  const pathSeparator = (options.platform ?? process.platform) === 'win32' ? ';' : ':';
  env[pathKey(env)] = options.pathEntries.join(pathSeparator);

  env.GIT_TERMINAL_PROMPT = '0';
  env.GCM_INTERACTIVE = 'never';
  if (!env.GIT_SSH_COMMAND && !env.GIT_SSH) env.GIT_SSH_COMMAND = sshBatchCommand(options.sshCommand);
  env.LC_ALL = 'C';
  if (options.readOnly) env.GIT_OPTIONAL_LOCKS = '0';
  return env;
}

/** Reads `git version 2.54.0 (Apple Git-157)` as `2.54.0 (Apple Git-157)`. Null when the text is not git's. */
export function parseGitVersion(stdout: string): string | null {
  const match = /^git version (.+)$/m.exec(stdout.trim());
  return match?.[1]?.trim() ?? null;
}

/** First folder of `pathEntries` that holds an executable `git`. */
export async function findGitBinary(
  pathEntries: readonly string[],
  platform: NodeJS.Platform,
  isExecutable: (path: string) => Promise<boolean>,
): Promise<string | null> {
  const fileName = platform === 'win32' ? 'git.exe' : 'git';
  const joinPath = (folder: string, name: string): string => (platform === 'win32' ? win32.join(folder, name) : join(folder, name));
  for (const entry of pathEntries) {
    const candidate = joinPath(entry, fileName);
    if (await isExecutable(candidate)) return candidate;
  }
  return null;
}

async function defaultIsExecutable(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    if (!info.isFile()) return false;
    await access(path, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

const defaultExec: ExecFileFn = (file, args, { env, timeoutMs }) =>
  new Promise<ExecResult>((resolve, reject) => {
    const child = execFile(
      file,
      [...args],
      { env, timeout: timeoutMs, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) reject(new Error(error.message, { cause: error }));
        else resolve({ stdout });
      },
    );
    // An interactive shell must never wait for input that will not come.
    child.stdin?.end();
  });

/**
 * Finds git and builds the environment it runs in.
 *
 * An app started from the Dock or Start menu has a minimal PATH, so on macOS and Linux the PATH of the
 * user's login shell is read once (10 second limit) and merged with the usual install folders.
 */
export class GitEnvironment {
  private readonly platform: NodeJS.Platform;
  private readonly baseEnv: NodeJS.ProcessEnv;
  private readonly home: string;
  private readonly exec: ExecFileFn;
  private readonly isExecutable: (path: string) => Promise<boolean>;
  private readonly loginShellTimeoutMs: number;

  private binaryOverride = '';
  private loginPath: Promise<string[]> | null = null;
  private lastCheck: GitCheck | null = null;
  private pathEntries: readonly string[];
  private config: GitRunnerConfig | null = null;

  constructor(options: GitEnvironmentOptions = {}) {
    this.platform = options.platform ?? process.platform;
    this.baseEnv = options.baseEnv ?? process.env;
    this.home = options.homeDir ?? homedir();
    this.exec = options.exec ?? defaultExec;
    this.isExecutable = options.isExecutable ?? defaultIsExecutable;
    this.loginShellTimeoutMs = options.loginShellTimeoutMs ?? LOGIN_SHELL_TIMEOUT_MS;
    this.pathEntries = this.basePathEntries();
  }

  /** Sets the git program chosen in the settings. An empty string means "find it automatically". */
  configure(options: { binaryPath: string }): void {
    const next = options.binaryPath.trim();
    if (next === this.binaryOverride) return;
    this.binaryOverride = next;
    this.lastCheck = null;
    this.config = null;
  }

  /** What the last check found, or null when none ran yet. */
  get current(): GitCheck | null {
    return this.lastCheck;
  }

  /** Binary and environments for GitRunner. Valid after a successful `check()`; before that it falls back to plain `git`. */
  runnerConfig(): GitRunnerConfig {
    const pathEntries = this.pathEntries;
    this.config ??= {
      binary: this.lastCheck?.path ?? (this.binaryOverride === '' ? 'git' : this.expandHome(this.binaryOverride)),
      env: buildGitEnv(this.baseEnv, { pathEntries, readOnly: false, platform: this.platform }),
      readOnlyEnv: buildGitEnv(this.baseEnv, { pathEntries, readOnly: true, platform: this.platform }),
      networkEnv: (sshCommand) => buildGitEnv(this.baseEnv, { pathEntries, readOnly: false, platform: this.platform, sshCommand }),
    };
    return this.config;
  }

  /**
   * Looks for git (the configured path, or `git` on the enhanced PATH) and runs `git --version`.
   * A failed earlier check makes this one read the login shell again, because the user may have fixed something.
   */
  async check(binaryPath: string = this.binaryOverride): Promise<GitCheck> {
    if (this.lastCheck && !this.lastCheck.ok) this.loginPath = null;
    await this.resolvePath();

    const override = binaryPath.trim();
    const result = await this.verify(override);

    // Only the configured setting updates the shared state: "Test" in the settings may try another path.
    if (override === this.binaryOverride) {
      this.lastCheck = result;
      this.config = null;
    }
    return result;
  }

  private async verify(override: string): Promise<GitCheck> {
    const env = buildGitEnv(this.baseEnv, { pathEntries: this.pathEntries, readOnly: true, platform: this.platform });

    let binary: string | null;
    if (override !== '') {
      binary = this.expandHome(override);
    } else {
      binary = await findGitBinary(this.pathEntries, this.platform, this.isExecutable);
      if (binary === null) {
        return { ok: false, path: null, version: null, error: 'Git was not found in any folder on the search path.' };
      }
    }

    try {
      const { stdout } = await this.exec(binary, ['--version'], { env, timeoutMs: GIT_VERSION_TIMEOUT_MS });
      const version = parseGitVersion(stdout);
      if (version === null) return { ok: false, path: binary, version: null, error: 'That program did not answer like git.' };
      return { ok: true, path: binary, version, error: null };
    } catch (error) {
      const detail = error instanceof Error ? error.message.split('\n')[0] ?? '' : String(error);
      return { ok: false, path: binary, version: null, error: detail || 'Git could not be started.' };
    }
  }

  /** Reads the login shell once and rebuilds the search path. */
  private async resolvePath(): Promise<void> {
    this.loginPath ??= this.readLoginShellPath();
    const login = await this.loginPath;
    const next = mergePathEntries(login, this.basePathEntries());
    if (next.join('\0') !== this.pathEntries.join('\0')) {
      this.pathEntries = next;
      this.config = null;
    }
  }

  /** The PATH of this process plus the usual install folders. */
  private basePathEntries(): string[] {
    const key = pathKey(this.baseEnv);
    const own = splitPath(this.baseEnv[key] ?? '', this.platform === 'win32' ? ';' : ':');
    const fallback = this.platform === 'win32' ? WINDOWS_FALLBACK_PATHS : UNIX_FALLBACK_PATHS;
    return mergePathEntries(own, fallback);
  }

  private async readLoginShellPath(): Promise<string[]> {
    if (this.platform === 'win32') return [];
    const shell = this.baseEnv.SHELL;
    if (!shell || !isAbsolute(shell)) return [];
    const script = `printf "${PATH_MARKER}%s${PATH_MARKER}" "$PATH"`;
    try {
      const { stdout } = await this.exec(shell, ['-i', '-l', '-c', script], {
        // The marker lets start-up files skip anything heavy (for example starting a terminal multiplexer).
        env: { ...this.baseEnv, MULTI_GIT_RESOLVING_ENVIRONMENT: '1' },
        timeoutMs: this.loginShellTimeoutMs,
      });
      return parseLoginShellPath(stdout) ?? [];
    } catch {
      // A slow or broken shell start-up is not an error: the fallback folders still apply.
      return [];
    }
  }

  private expandHome(path: string): string {
    if (path === '~') return this.home;
    if (path.startsWith('~/') || path.startsWith('~\\')) return join(this.home, path.slice(2));
    return path;
  }
}
