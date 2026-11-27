import { readFile } from 'node:fs/promises';

import { GitError } from '../git/errors';
import type { GitCommandRunner } from '../git/GitRunner';
import type { RepoStore } from '../repo/RepoStore';
import { resolveInsideRepo, UnsafePathError } from '../repo/safePath';

/**
 * One side of a comparison (technical plan 4.1). Plain data, so a diff view can store it in its state:
 *
 *   revision  the file at a commit, branch or other revision (`git show <rev>:<path>`); `path` is the
 *             old path when the file was renamed
 *   index     the staged version (`git show :<path>`)
 *   worktree  the file on disk, as the user sees it
 *   empty     nothing: the left side of a new file, the right side of a deleted one
 *
 * `label` is the heading shown above the side.
 */
export type RevisionSpec =
  | { kind: 'revision'; rev: string; path?: string; label?: string }
  | { kind: 'index'; path?: string; label?: string }
  | { kind: 'worktree'; label?: string }
  | { kind: 'empty'; label?: string };

/** Which two versions of one file to compare. `path` is relative to the repository. */
export interface DiffRequest {
  repoId: string;
  path: string;
  left: RevisionSpec;
  right: RevisionSpec;
}

export interface DiffContent {
  left: string;
  right: string;
  /** True when git or the content says the file is not text. The texts are empty then. */
  binary: boolean;
}

/** The repository of a request is not known (any more). */
export class UnknownRepoError extends Error {
  constructor(readonly repoId: string) {
    super(`Unknown repository "${repoId}".`);
    this.name = 'UnknownRepoError';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function parseSpec(value: unknown): RevisionSpec | null {
  if (!isRecord(value)) return null;
  const label = optionalString(value.label);
  const path = optionalString(value.path);
  switch (value.kind) {
    case 'revision':
      return typeof value.rev === 'string' && value.rev !== '' ? { kind: 'revision', rev: value.rev, ...(path !== undefined && { path }), ...(label !== undefined && { label }) } : null;
    case 'index':
      return { kind: 'index', ...(path !== undefined && { path }), ...(label !== undefined && { label }) };
    case 'worktree':
      return { kind: 'worktree', ...(label !== undefined && { label }) };
    case 'empty':
      return { kind: 'empty', ...(label !== undefined && { label }) };
    default:
      return null;
  }
}

/** Reads a diff request from stored view state. Returns null when it is not valid. */
export function parseDiffRequest(value: unknown): DiffRequest | null {
  if (!isRecord(value)) return null;
  const { repoId, path } = value;
  const left = parseSpec(value.left);
  const right = parseSpec(value.right);
  if (typeof repoId !== 'string' || typeof path !== 'string' || path === '' || !left || !right) return null;
  return { repoId, path, left, right };
}

/** Texts of a file shorter than this are checked for NUL bytes, which text files do not contain. */
const BINARY_SNIFF_LENGTH = 8_000;

const hasNul = (text: string): boolean => text.slice(0, BINARY_SNIFF_LENGTH).includes('\0');

/** What `git show` says when the path or the commit does not exist: for the diff that is an empty side. */
const MISSING = /exists on disk, but not in|does not exist in|path '.*' does not exist|bad revision|invalid object name|unknown revision or path/i;

/**
 * The two texts of a comparison (technical plan 3.5). Read-only, so it never waits for the operation queue.
 * Binary files are recognised through `git diff --numstat` (which prints `-` for them) and by NUL bytes.
 */
export class DiffService {
  constructor(private readonly store: RepoStore) {}

  async load(request: DiffRequest): Promise<DiffContent> {
    const context = this.store.context(request.repoId);
    if (!context) throw new UnknownRepoError(request.repoId);
    const { runner, info } = context;

    if ((await this.numstatSaysBinary(runner, request)) === true) return { left: '', right: '', binary: true };

    const [left, right] = await Promise.all([this.readSide(runner, info.absPath, request.left, request.path), this.readSide(runner, info.absPath, request.right, request.path)]);
    if (left === null || right === null || hasNul(left) || hasNul(right)) return { left: '', right: '', binary: true };
    return { left, right, binary: false };
  }

  /** Null when it is unknown (new, untracked or unusual comparisons): the content check decides then. */
  private async numstatSaysBinary(runner: GitCommandRunner, request: DiffRequest): Promise<boolean | null> {
    const { left, right, path } = request;
    let args: string[] | null = null;
    if (left.kind === 'revision' && right.kind === 'index') args = ['diff', '--cached', '--numstat', left.rev];
    else if (left.kind === 'revision' && right.kind === 'worktree') args = ['diff', '--numstat', left.rev];
    else if (left.kind === 'index' && right.kind === 'worktree') args = ['diff', '--numstat'];
    else if (left.kind === 'revision' && right.kind === 'revision') args = ['diff', '--numstat', left.rev, right.rev];
    else if (left.kind === 'empty' && right.kind === 'index') args = ['diff', '--cached', '--numstat'];
    else if (left.kind === 'index' && right.kind === 'empty') args = ['diff', '--cached', '--numstat'];
    if (!args) return null;

    try {
      const output = await runner.read([...args, '--', path]);
      const first = output.split('\n').find((line) => line !== '');
      if (first === undefined) return null;
      // "<added>\t<removed>\t<path>", with "-" for both numbers when the file is binary.
      return first.startsWith('-\t-\t');
    } catch {
      return null;
    }
  }

  /** The text of one side, '' for an empty side, null when the side is not text. */
  private async readSide(runner: GitCommandRunner, absPath: string, spec: RevisionSpec, path: string): Promise<string | null> {
    switch (spec.kind) {
      case 'empty':
        return '';
      case 'worktree': {
        try {
          const bytes = await readFile(await resolveInsideRepo(absPath, path));
          if (bytes.subarray(0, BINARY_SNIFF_LENGTH).includes(0)) return null;
          return bytes.toString('utf8');
        } catch (error) {
          // A file or folder that is gone has nothing to show.
          if (error instanceof UnsafePathError || (error as NodeJS.ErrnoException).code === 'ENOENT') return '';
          throw error;
        }
      }
      case 'index':
        return this.show(runner, `:${spec.path ?? path}`);
      case 'revision':
        return this.show(runner, `${spec.rev}:${spec.path ?? path}`);
    }
  }

  /** `git show <object>`, with '' when the object does not exist (for example HEAD before the first commit). */
  private async show(runner: GitCommandRunner, object: string): Promise<string> {
    try {
      return await runner.read(['show', object]);
    } catch (error) {
      if (error instanceof GitError && MISSING.test(error.stderr)) return '';
      throw error;
    }
  }
}
