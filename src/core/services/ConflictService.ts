import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { decodeUtf8, looksBinary } from '../conflicts/bytes';
import { type DetectedMerge, mergeCommitMessage, type MergeContinuation, type MergeFollowUp, mergeMessageBranch, type MergeState } from '../conflicts/mergeContext';
import { conflictsOf, normaliseLineBreaks, parseConflicts, type Segment } from '../conflicts/parseConflicts';
import { GitError } from '../git/errors';
import { readGitDir } from '../git/fetchHead';
import type { GitCommandRunner } from '../git/GitRunner';
import { parseNameStatus } from '../git/nameStatus';
import { parseStashList, STASH_LIST_ARGS } from '../git/stashParser';
import type { RepoStore } from '../repo/RepoStore';
import { resolveInsideRepo } from '../repo/safePath';
import { removeUntrackedFiles, stashUntrackedFiles } from '../repo/stashFiles';
import type { ConflictCode, ConflictedFile, RepoInfo, RepoStatus } from '../repo/types';
import type { ParkedChangesService } from './ParkedChangesService';
import { StatusService } from './StatusService';

/**
 * What kind of conflict a file has, from the two letters git reports (the first for "mine", the second for "theirs"):
 *
 *   bothModified   both sides changed the file
 *   bothAdded      both sides added a file with this name
 *   deletedByUs    mine deleted the file, theirs changed it
 *   deletedByThem  theirs deleted the file, mine changed it
 *   addedByUs      only mine has the file (git could not match it with a file of theirs)
 *   addedByThem    only theirs has the file
 *   bothDeleted    both sides deleted it
 *   binary         both sides changed a file that is not text
 */
export type ConflictKind = 'bothModified' | 'bothAdded' | 'deletedByUs' | 'deletedByThem' | 'addedByUs' | 'addedByThem' | 'bothDeleted' | 'binary';

/** The two sides of a conflict. */
export type ConflictSide = 'mine' | 'theirs';

const KIND_BY_CODE: Readonly<Record<ConflictCode, ConflictKind>> = {
  UU: 'bothModified',
  AA: 'bothAdded',
  DU: 'deletedByUs',
  UD: 'deletedByThem',
  AU: 'addedByUs',
  UA: 'addedByThem',
  DD: 'bothDeleted',
};

/** The kind of conflict a status code stands for (without the check whether the file is text). */
export function kindOfCode(code: ConflictCode): ConflictKind {
  return KIND_BY_CODE[code];
}

/**
 * For a file that only one side has (the other deleted it, or never had it) the side that has it, otherwise null. "Keep the
 * file" chooses this side; "Delete the file" chooses the other one.
 */
export function keeperOf(kind: ConflictKind): ConflictSide | null {
  switch (kind) {
    case 'deletedByUs':
    case 'addedByThem':
      return 'theirs';
    case 'deletedByThem':
    case 'addedByUs':
      return 'mine';
    default:
      return null;
  }
}

/** A conflicted file as the banner lists it. */
export interface ConflictFileInfo {
  /** Relative to the repository. */
  path: string;
  code: ConflictCode;
  kind: ConflictKind;
  /** The side that has the file when only one does (see `keeperOf`), otherwise null. */
  keeper: ConflictSide | null;
}

/**
 * How the resolver can settle a file:
 *
 *   sections   text with conflict sections to decide one by one (a file without any left can simply be marked resolved)
 *   whole      one whole version has to be chosen, `reason` says why: `binary` (not text), `unparseable` (the conflict
 *              sections cannot be read) or `noMarkers` (git chose a version and wrote no sections)
 *   oneSided   the file was deleted on one side: keep it or delete it
 */
export type ConflictFileData =
  | { mode: 'sections'; info: ConflictFileInfo; text: string; segments: Segment[] }
  | { mode: 'whole'; info: ConflictFileInfo; reason: 'binary' | 'unparseable' | 'noMarkers' }
  | { mode: 'oneSided'; info: ConflictFileInfo };

/** The versions of a conflicted file as bytes. A side that does not have the file is null. */
export interface ConflictVersions {
  mine: Uint8Array | null;
  theirs: Uint8Array | null;
}

/** Short names of the operations, shown while one runs. They live in the strings file and are passed in. */
export interface ConflictLabels {
  resolve: string;
  finish: string;
  cancel: string;
}

export interface ConflictServiceOptions {
  store: RepoStore;
  labels: ConflictLabels;
  parked: Pick<ParkedChangesService, 'listWith'>;
  /** Writes a file of the repository through the vault (the plugin passes `vault.adapter.write` with the vault-relative path). */
  writeText: (repo: RepoInfo, repoPath: string, text: string) => Promise<void>;
  /** Runs before the working tree is changed: the plugin saves the open notes there. */
  beforeWorkingTreeChange?: (repo: RepoInfo) => Promise<void>;
}

export type FinishResult =
  | { kind: 'merge'; sha: string; followUp: MergeFollowUp | null; followUpError: string | null }
  /** `stashKept`: the parked copy was not dropped, because Multi Git did not bring it back itself (the restore was only found, not started here). */
  | { kind: 'parkedRestore'; branch: string; stashKept?: true };

export type CancelResult =
  | { kind: 'merge'; followUp: MergeFollowUp | null; followUpError: string | null }
  | { kind: 'parkedRestore'; branch: string; removed: string[] };

export interface CancelOptions {
  /**
   * The user confirmed that files which were settled and then edited again lose those edits (`editedAfterResolving` lists them).
   * Without it a cancel that would have to throw such edits away is refused with `EditedAfterResolvingError`.
   */
  discardEdits?: boolean;
}

/** The file is not (or no longer) in conflict. */
export class NotConflictedError extends Error {
  constructor(readonly path: string) {
    super(`"${path}" is not in conflict.`);
    this.name = 'NotConflictedError';
  }
}

/** Some files still need a decision, so the merge cannot be finished. */
export class ConflictsRemainError extends Error {
  constructor(readonly files: readonly string[]) {
    super(`${files.length} file${files.length === 1 ? ' still needs' : 's still need'} a decision.`);
    this.name = 'ConflictsRemainError';
  }
}

/**
 * Git is in the middle of an operation that Multi Git did not start and does not run (a cherry-pick, a revert, a history rewrite or a
 * stash applied in a terminal). Nothing is settled, finished or cancelled here: git swaps "ours" and "theirs" in some of these, so a
 * choice could keep the wrong version. The tool that started the operation has to finish it.
 */
export class OutsideOperationError extends Error {
  constructor() {
    super('This was started outside Multi Git and has to be finished there.');
    this.name = 'OutsideOperationError';
  }
}

/** The file on disk is not the one the resolver loaded (it was edited or synced meanwhile). Nothing was written. */
export class FileChangedError extends Error {
  constructor(readonly path: string) {
    super(`"${path}" changed while it was being resolved.`);
    this.name = 'FileChangedError';
  }
}

/** Settled files were edited again: git refuses to take the merge back until those edits are thrown away. Nothing was changed. */
export class EditedAfterResolvingError extends Error {
  constructor(readonly files: readonly string[]) {
    super(`${files.length} file${files.length === 1 ? ' was' : 's were'} changed after being resolved.`);
    this.name = 'EditedAfterResolvingError';
  }
}

/** There is no merge (or restore) waiting to be finished or cancelled. */
export class NothingWaitingError extends Error {
  constructor() {
    super('No merge is waiting to be finished.');
    this.name = 'NothingWaitingError';
  }
}

/** `--literal-pathspecs` makes git read every path as a plain name: a file called `*.md` or `a[1].md` is that file. */
const LITERAL = '--literal-pathspecs';

/** How many conflicted files are looked at in one go when the list is made. */
const DESCRIBE_AT_ONCE = 4;

/** Paths per git call, so a long list cannot exceed the command line limit. */
const PATHS_PER_CALL = 100;

/**
 * What git leaves in its folder while it is in the middle of an operation that Multi Git does not run: a cherry-pick, a revert, and
 * the two folders of a history rewrite (also used by applying patches). Not a merge: that one has `MERGE_HEAD` and Multi Git settles it.
 */
const OUTSIDE_OPERATION_MARKERS = ['CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'] as const;

function unique<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}

function errorText(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.split('\n', 1)[0]?.trim() ?? '';
}

/**
 * Settles conflicts (functional plan 10, technical plan 3.5). Every change goes through the repository's operation queue and
 * ends with a refresh of the status:
 *
 *   whole file   `git checkout --ours|--theirs -- <path>` then `git add -- <path>`; a deleted side is `git rm -- <path>`
 *   sections     the text built from the user's decisions is written through the vault, then `git add -- <path>`
 *   finish       a merge: `git commit` (the message of `.git/MERGE_MSG` or the one the user edited);
 *                a squash merge (no `MERGE_HEAD`): `git commit -m` with the squash message the user can edit;
 *                parked changes: unstage the resolved files and drop the parked changes
 *   cancel       a merge: `git merge --abort`; a squash merge: `git reset --merge` (git then forgets its squash message);
 *                parked changes: `git reset --merge` and remove the new files they brought, the parked changes stay parked
 *
 * "Mine" is git's `--ours` and "theirs" is `--theirs`, in a merge and in a stash restore alike. In the other operations git can run
 * (a cherry-pick, a revert, a history rewrite) that is not so, which is why none of them is settled here (`OutsideOperationError`).
 */
export class ConflictService {
  /** Whether a conflicted file is text, remembered per repository and path while the file stays in conflict. */
  private readonly binaryCache = new Map<string, boolean>();

  constructor(private readonly options: ConflictServiceOptions) {}

  // -- reading ---------------------------------------------------------------------------------

  /** The conflicted files of a repository, from the status the store knows (or reads one), each with its kind of conflict. */
  async list(repoId: string): Promise<ConflictFileInfo[]> {
    const context = this.requireContext(repoId);
    const status = this.options.store.getState(repoId)?.status ?? (await new StatusService(context.runner).read());
    return this.describe(repoId, context.runner, status.conflicted);
  }

  /** True when git lists the file as unresolved. A cheap check for the notice when a note is opened. */
  async isConflicted(repoId: string, path: string): Promise<boolean> {
    const context = this.options.store.context(repoId);
    if (!context) return false;
    const cached = this.options.store.getState(repoId)?.status;
    if (cached) return cached.conflicted.some((file) => file.path === path);
    return (await this.stagesOf(context.runner, path)).size > 0;
  }

  /** What the resolver shows for a file: its sections, or the reason why only a whole version can be chosen. */
  async load(repoId: string, path: string): Promise<ConflictFileData> {
    const context = this.requireContext(repoId);
    const info = (await this.list(repoId)).find((file) => file.path === path);
    if (!info) throw new NotConflictedError(path);

    if (info.keeper !== null || info.kind === 'bothDeleted') return { mode: 'oneSided', info };
    if (info.kind === 'binary') return { mode: 'whole', info, reason: 'binary' };

    const bytes = await readFile(await resolveInsideRepo(context.info.absPath, path));
    const text = looksBinary(bytes) ? null : decodeUtf8(bytes);
    if (text === null) return { mode: 'whole', info, reason: 'binary' };

    const segments = parseConflicts(text);
    if (segments === null) return { mode: 'whole', info, reason: 'unparseable' };
    if (conflictsOf(segments).length === 0 && (await this.gitChoseAVersion(context.runner, path, text))) {
      return { mode: 'whole', info, reason: 'noMarkers' };
    }
    return { mode: 'sections', info, text, segments };
  }

  /** The two versions of a conflicted file as bytes (stage 2 is mine, stage 3 is theirs), for previews. */
  async getVersions(repoId: string, path: string): Promise<ConflictVersions> {
    const { runner } = this.requireContext(repoId);
    const stages = await this.stagesOf(runner, path);
    return {
      mine: stages.has(2) ? await this.readStage(runner, 2, path) : null,
      theirs: stages.has(3) ? await this.readStage(runner, 3, path) : null,
    };
  }

  /** The commit message a finished merge is prefilled with: the merge message of git without its comment lines. */
  async defaultMessage(repoId: string): Promise<string> {
    // A squash merge brings its own message (the one from the merge dialog): git has no merge message for it.
    const squash = this.options.store.getMergeState(repoId)?.squash;
    if (squash) return squash.message;
    const context = this.requireContext(repoId);
    const gitDir = await readGitDir(context.runner, context.info.absPath);
    if (gitDir !== null) {
      try {
        const message = mergeCommitMessage(await readFile(join(gitDir, 'MERGE_MSG'), 'utf8'));
        if (message !== '') return message;
      } catch {
        // No merge message: the fallback below.
      }
    }
    const theirs = this.options.store.getMergeState(repoId)?.theirsLabel;
    return theirs ? `Merge branch '${theirs}'` : 'Merge';
  }

  /**
   * Works out where a merge comes from when nobody announced it (the store asks when it sees conflicts it does not know, for example
   * after Obsidian restarted or when something was started in a terminal). A merge in progress is "external" and named after what
   * `MERGE_HEAD` points to. Conflicts without a merge are the restore of parked changes only when it is certain that the parked changes
   * were applied (see `stashHolds`); anything else is an operation that was started outside Multi Git (`otherOperation`), which is only
   * shown. Parked changes of the branch are never mistaken for the cause of a conflict they did not make: finishing a restore drops them.
   */
  async detect(repoId: string, status: RepoStatus): Promise<DetectedMerge | null> {
    const context = this.options.store.context(repoId);
    if (!context) return null;
    const { runner } = context;
    const head = status.branch.head;

    // A cherry-pick, a revert or a history rewrite comes first: it can leave `MERGE_HEAD` behind too, and still is not ours to settle.
    if (await this.outsideOperation(runner, context.info)) return { context: 'otherOperation', mineLabel: head, theirsLabel: null };
    if (status.mergeInProgress) {
      return { context: 'external', mineLabel: head, theirsLabel: await this.mergeHeadName(context.info, runner) };
    }
    if (status.conflicted.length === 0) return null;

    if (head !== null) {
      // A squash merge leaves no MERGE_HEAD, but git keeps its squash message while the merge waits for its commit.
      const squash = await this.readSquashMessage(context.info, runner);
      if (squash !== null) return { context: 'merge', mineLabel: head, theirsLabel: null, squash: { message: squash } };

      const entry = (await this.options.parked.listWith(runner)).find((parked) => parked.branch === head);
      const files = status.conflicted.map((file) => file.path);
      if (entry && (await this.stashHolds(runner, entry.sha, files))) {
        return { context: 'parkedRestore', mineLabel: head, theirsLabel: head, parkedRestore: { branch: head, sha: entry.sha, files } };
      }
    }
    return { context: 'otherOperation', mineLabel: head, theirsLabel: null };
  }

  // -- settling a file -------------------------------------------------------------------------

  /**
   * Settles a file with one whole version. For a file that one side deleted, choosing the side that deleted it removes the
   * file and choosing the other side keeps it.
   */
  async resolveWhole(repoId: string, path: string, side: ConflictSide): Promise<void> {
    await this.run(repoId, this.options.labels.resolve, async ({ runner, repo }) => {
      await this.refuseOutsideOperation(repoId, runner, repo);
      await this.options.beforeWorkingTreeChange?.(repo);
      const info = await this.fresh(runner, path);
      const keeper = info.keeper;
      const removes = info.kind === 'bothDeleted' || (keeper !== null && keeper !== side);
      if (removes) {
        await runner.raw([LITERAL, 'rm', '-q', '--', path]);
        return;
      }
      await runner.raw([LITERAL, 'checkout', side === 'mine' ? '--ours' : '--theirs', '--', path]);
      await runner.raw([LITERAL, 'add', '--', path]);
    });
  }

  /**
   * Writes the text the user settled on (no conflict markers left) and marks the file as resolved. `loadedText` is the text the
   * resolver read (`load`): when the file on disk is not exactly that any more (edited in an open note, changed by a sync) nothing is
   * written and `FileChangedError` says so, because the text built from the old sections would replace those edits.
   */
  async saveResolved(repoId: string, path: string, text: string, options: { loadedText?: string } = {}): Promise<void> {
    await this.run(repoId, this.options.labels.resolve, async ({ runner, repo }) => {
      await this.refuseOutsideOperation(repoId, runner, repo);
      // The open notes are saved first, so an edit that is still in an editor counts as a change of the file below.
      await this.options.beforeWorkingTreeChange?.(repo);
      await this.fresh(runner, path);
      // The folder of the file must really be inside the repository (links are followed): the vault write is not checked by git.
      const target = await resolveInsideRepo(repo.absPath, path);
      if (options.loadedText !== undefined) {
        const bytes = await readFile(target).catch(() => null);
        const current = bytes === null || looksBinary(bytes) ? null : decodeUtf8(bytes);
        if (current !== options.loadedText) throw new FileChangedError(path);
      }
      await this.options.writeText(repo, path, text);
      await runner.raw([LITERAL, 'add', '--', path]);
    });
  }

  // -- finishing and cancelling ----------------------------------------------------------------

  /**
   * Finishes what waits for the user. A merge or pull becomes a commit: `message` is the edited commit message (without it,
   * the message git prepared is used). Restored parked changes become normal uncommitted changes again and the parked copy is
   * dropped. Throws `ConflictsRemainError` while a file still needs a decision.
   */
  async finish(repoId: string, options: { message?: string } = {}): Promise<FinishResult> {
    const { store } = this.options;
    const state = store.getState(repoId);
    const restore = state?.parkedRestore ?? null;
    const merge = state?.mergeState ?? null;

    if (restore !== null || merge?.context === 'parkedRestore') {
      if (restore === null) throw new NothingWaitingError();
      const files = unique([...restore.files, ...(merge?.files ?? [])]);
      // The parked copy is only dropped for a restore that Multi Git started: one that was found afterwards (after a restart, or next to a
      // `stash pop` made in a terminal) may not have applied this copy at all, and a dropped copy is gone for good.
      const startedHere = merge?.source === 'started';
      await this.run(repoId, this.options.labels.finish, async ({ runner, repo }) => {
        await this.options.beforeWorkingTreeChange?.(repo);
        const { conflicted } = await new StatusService(runner).read();
        if (conflicted.length > 0) throw new ConflictsRemainError(conflicted.map((file) => file.path));
        // The resolved files were staged one by one: they go back to being plain changes, like any other edit.
        for (const path of files) await runner.raw([LITERAL, 'restore', '--staged', '--', path]).catch(() => undefined);
        const stash = startedHere ? (await this.listStashes(runner)).find((entry) => entry.sha === restore.sha) : undefined;
        if (stash) await runner.raw(['stash', 'drop', stash.ref]);
      });
      store.clearMergeState(repoId);
      return { kind: 'parkedRestore', branch: restore.branch, ...(startedHere ? {} : { stashKept: true as const }) };
    }

    if (merge?.squash) return this.finishSquash(repoId, merge, merge.squash.message, options.message);

    const sha = await this.run(repoId, this.options.labels.finish, async ({ runner, repo }) => {
      await this.refuseOutsideOperation(repoId, runner, repo);
      await this.options.beforeWorkingTreeChange?.(repo);
      const status = await new StatusService(runner).read();
      if (status.conflicted.length > 0) throw new ConflictsRemainError(status.conflicted.map((file) => file.path));
      if (!status.mergeInProgress) throw new NothingWaitingError();

      const edited = options.message?.trim() ?? '';
      const prepared = await this.defaultMessage(repoId);
      const before = await this.quiet(runner, ['rev-parse', '-q', '--verify', 'HEAD']);
      // The merge message git prepared holds comment lines ("# Conflicts:"): the cleanup takes them out.
      const args = edited === '' || edited === prepared ? ['commit', '--no-edit', '--cleanup=strip'] : ['commit', '--cleanup=whitespace', '-m', edited];
      const output = await runner.raw(args);
      const after = await this.quiet(runner, ['rev-parse', '-q', '--verify', 'HEAD']);
      // A hook can refuse and only say so on stdout: that is not a commit.
      if (after === '' || after === before) throw new GitError('unknown', output.trim() || 'git did not create the commit.', args);
      return after.slice(0, 7);
    });

    store.clearMergeState(repoId);
    const follow = await this.followUp(repoId, merge?.onFinished);
    return { kind: 'merge', sha, ...follow };
  }

  /**
   * The files that were settled by the merge (or merged by git without a conflict) and edited again since. Git refuses to take the
   * merge back while such edits exist ("not uptodate"), so the confirmation of "Cancel merge" lists them: cancelling undoes them too.
   * The open notes are saved first, so an edit that is still in an editor is counted.
   */
  async editedAfterResolving(repoId: string): Promise<string[]> {
    const { runner, info } = this.requireContext(repoId);
    await this.options.beforeWorkingTreeChange?.(info);
    return this.editedStagedFiles(runner);
  }

  /**
   * Takes back what waits for the user. A merge or pull is undone: the repository goes back to how it was before. Restored
   * parked changes are taken away again (the branch goes back to its committed state) and stay parked. Settled files that were edited
   * again are only thrown back to their settled state with `discardEdits`, otherwise `EditedAfterResolvingError` lists them (git would
   * refuse to take anything back while they stand, for a merge, a squash and a restore alike).
   */
  async cancel(repoId: string, options: CancelOptions = {}): Promise<CancelResult> {
    const { store } = this.options;
    const state = store.getState(repoId);
    const restore = state?.parkedRestore ?? null;
    const merge = state?.mergeState ?? null;

    if (restore !== null || merge?.context === 'parkedRestore') {
      if (restore === null) throw new NothingWaitingError();
      const removed = await this.run(repoId, this.options.labels.cancel, async ({ runner, repo }) => {
        await this.options.beforeWorkingTreeChange?.(repo);
        await this.makeRoomForAbort(runner, options);
        return this.takeBackRestore(runner, repo, restore.sha);
      });
      store.clearMergeState(repoId);
      return { kind: 'parkedRestore', branch: restore.branch, removed };
    }

    if (merge?.squash) {
      await this.run(repoId, this.options.labels.cancel, async ({ runner, repo }) => {
        await this.refuseOutsideOperation(repoId, runner, repo);
        await this.options.beforeWorkingTreeChange?.(repo);
        await this.makeRoomForAbort(runner, options);
        // The tree was clean before the squash started, so this brings it back; git forgets its squash message on the way.
        await runner.raw(['reset', '--merge']);
      });
      store.clearMergeState(repoId);
      return { kind: 'merge', ...(await this.followUp(repoId, merge.onCancelled)) };
    }

    await this.run(repoId, this.options.labels.cancel, async ({ runner, repo }) => {
      await this.refuseOutsideOperation(repoId, runner, repo);
      await this.options.beforeWorkingTreeChange?.(repo);
      if (!(await new StatusService(runner).read()).mergeInProgress) throw new NothingWaitingError();
      await this.makeRoomForAbort(runner, options);
      await runner.raw(['merge', '--abort']);
    });
    store.clearMergeState(repoId);
    return { kind: 'merge', ...(await this.followUp(repoId, merge?.onCancelled)) };
  }

  // -- internals -------------------------------------------------------------------------------

  /** True when git is in the middle of an operation that Multi Git does not run (see `OUTSIDE_OPERATION_MARKERS`). */
  private async outsideOperation(runner: GitCommandRunner, repo: RepoInfo): Promise<boolean> {
    const gitDir = await readGitDir(runner, repo.absPath);
    if (gitDir === null) return false;
    for (const marker of OUTSIDE_OPERATION_MARKERS) {
      try {
        await stat(join(gitDir, marker));
        return true;
      } catch {
        // Not there: the next one.
      }
    }
    return false;
  }

  /** Stops anything that would settle, finish or cancel an operation that was started outside Multi Git. */
  private async refuseOutsideOperation(repoId: string, runner: GitCommandRunner, repo: RepoInfo): Promise<void> {
    if (this.options.store.getMergeState(repoId)?.context === 'otherOperation' || (await this.outsideOperation(runner, repo))) throw new OutsideOperationError();
  }

  /**
   * True when every one of `paths` is a file that the parked changes `sha` hold (changed, added or deleted by them). Parked changes only
   * count as the cause of a conflict when they could have made all of it: a conflict in a file they never touched comes from something
   * else. Answers false when git cannot say, so a doubtful case is never taken for a restore.
   */
  private async stashHolds(runner: GitCommandRunner, sha: string, paths: readonly string[]): Promise<boolean> {
    // Without rename detection a moved file counts under both of its names: a rename in the parked changes clashes under either.
    const changed = (await this.quiet(runner, ['diff', '--name-only', '--no-renames', '-z', `${sha}^1`, sha], false)).split('\0').filter(Boolean);
    const held = new Set([...changed, ...(await stashUntrackedFiles(runner, sha))]);
    // The branch may have moved a file that the parked changes hold: the clash then shows up under the new name as well.
    const moved = parseNameStatus(await this.quiet(runner, ['diff', '--name-status', '-z', '-M', `${sha}^1`, 'HEAD'], false));
    for (const file of moved) if (file.originalPath !== null && held.has(file.originalPath)) held.add(file.path);
    return paths.length > 0 && paths.every((path) => held.has(path));
  }

  /** The files of the merge that were edited again since git staged them: the ones that make `merge --abort` and `reset --merge` stop. */
  private async editedStagedFiles(runner: GitCommandRunner): Promise<string[]> {
    const names = async (args: readonly string[]): Promise<string[]> => (await this.quiet(runner, args, false)).split('\0').filter(Boolean);
    const [edited, staged, status] = await Promise.all([
      names(['diff', '--name-only', '--no-renames', '-z']),
      names(['diff', '--cached', '--name-only', '--no-renames', '-z']),
      new StatusService(runner).read(),
    ]);
    const inIndex = new Set(staged);
    // A file that still is in conflict is not "settled": taking the merge back handles it.
    const unsettled = new Set(status.conflicted.map((file) => file.path));
    return edited.filter((path) => inIndex.has(path) && !unsettled.has(path));
  }

  /**
   * Git will not take a merge back while a file it staged has other edits in the working copy. With the user's consent those edits are
   * thrown away first (the files go back to what the merge staged), without it nothing is touched.
   */
  private async makeRoomForAbort(runner: GitCommandRunner, options: CancelOptions): Promise<void> {
    const edited = await this.editedStagedFiles(runner);
    if (edited.length === 0) return;
    if (options.discardEdits !== true) throw new EditedAfterResolvingError(edited);
    for (let start = 0; start < edited.length; start += PATHS_PER_CALL) {
      await runner.raw([LITERAL, 'restore', '--worktree', '--', ...edited.slice(start, start + PATHS_PER_CALL)]);
    }
  }

  /**
   * Finishes a squash merge: the result is staged already (every file was settled one by one), so one commit with the message the
   * user edited is all that is left. A squash that ended up changing nothing (every file settled in favour of main) makes no commit.
   */
  private async finishSquash(repoId: string, merge: MergeState, prepared: string, edited: string | undefined): Promise<FinishResult> {
    const typed = edited?.trim() ?? '';
    const message = typed !== '' ? typed : prepared.trim() !== '' ? prepared.trim() : `Merge ${merge.theirsLabel ?? 'branch'}`;

    const sha = await this.run(repoId, this.options.labels.finish, async ({ runner, repo }) => {
      await this.refuseOutsideOperation(repoId, runner, repo);
      await this.options.beforeWorkingTreeChange?.(repo);
      const status = await new StatusService(runner).read();
      if (status.conflicted.length > 0) throw new ConflictsRemainError(status.conflicted.map((file) => file.path));

      if ((await runner.read(['diff', '--cached', '--name-only', '-z'])) === '') {
        await runner.raw(['reset', '--merge']);
        return '';
      }
      const args = ['commit', '--cleanup=whitespace', '-m', message];
      const before = await this.quiet(runner, ['rev-parse', '-q', '--verify', 'HEAD']);
      const output = await runner.raw(args);
      const after = await this.quiet(runner, ['rev-parse', '-q', '--verify', 'HEAD']);
      // A hook can refuse and only say so on stdout: that is not a commit.
      if (after === '' || after === before) throw new GitError('unknown', output.trim() || 'git did not create the commit.', args);
      return after.slice(0, 7);
    });

    this.options.store.clearMergeState(repoId);
    return { kind: 'merge', sha, ...(await this.followUp(repoId, merge.onFinished)) };
  }

  /** The text of `.git/SQUASH_MSG` without git's comment lines, or null when there is none (no squash merge waits). */
  private async readSquashMessage(repo: RepoInfo, runner: GitCommandRunner): Promise<string | null> {
    const gitDir = await readGitDir(runner, repo.absPath);
    if (gitDir === null) return null;
    try {
      return mergeCommitMessage(await readFile(join(gitDir, 'SQUASH_MSG'), 'utf8'));
    } catch {
      return null;
    }
  }

  private requireContext(repoId: string): NonNullable<ReturnType<RepoStore['context']>> {
    const context = this.options.store.context(repoId);
    if (!context) throw new Error(`Unknown repository "${repoId}".`);
    return context;
  }

  private async run<T>(repoId: string, label: string, work: (context: { runner: GitCommandRunner; repo: RepoInfo }) => Promise<T>): Promise<T> {
    const { store } = this.options;
    const context = this.requireContext(repoId);
    try {
      return await context.queue.run(label, () => work({ runner: context.runner, repo: context.info }));
    } finally {
      // Also after a failure: the operation may have changed part of the repository.
      await Promise.all([store.refreshStatus(repoId), store.refreshBranches(repoId)]);
    }
  }

  /** The continuation of a finished or cancelled merge. It runs outside the queue (it takes the queue itself). A failure is reported, not thrown. */
  private async followUp(repoId: string, continuation: MergeContinuation | undefined): Promise<{ followUp: MergeFollowUp | null; followUpError: string | null }> {
    if (!continuation) return { followUp: null, followUpError: null };
    try {
      return { followUp: (await continuation(repoId)) ?? null, followUpError: null };
    } catch (error) {
      return { followUp: null, followUpError: errorText(error) };
    }
  }

  /** The status entry of a file that is in conflict, read from git now. */
  private async fresh(runner: GitCommandRunner, path: string): Promise<ConflictFileInfo> {
    const entry = (await new StatusService(runner).read()).conflicted.find((file) => file.path === path);
    if (!entry) throw new NotConflictedError(path);
    const kind = kindOfCode(entry.code);
    return { path, code: entry.code, kind, keeper: keeperOf(kind) };
  }

  private async describe(repoId: string, runner: GitCommandRunner, files: readonly ConflictedFile[]): Promise<ConflictFileInfo[]> {
    const prefix = `${repoId}\0`;
    const current = new Set(files.map((file) => `${prefix}${file.path}`));
    for (const key of [...this.binaryCache.keys()]) {
      if (key.startsWith(prefix) && !current.has(key)) this.binaryCache.delete(key);
    }

    // A few files at a time: each text file that both sides changed has to be looked at once to see whether it is text.
    const infos: ConflictFileInfo[] = [];
    for (let start = 0; start < files.length; start += DESCRIBE_AT_ONCE) {
      const part = files.slice(start, start + DESCRIBE_AT_ONCE);
      infos.push(
        ...(await Promise.all(
          part.map(async (file) => {
            let kind = kindOfCode(file.code);
            if ((kind === 'bothModified' || kind === 'bothAdded') && (await this.isBinary(runner, `${prefix}${file.path}`, file.path))) kind = 'binary';
            return { path: file.path, code: file.code, kind, keeper: keeperOf(kind) };
          }),
        )),
      );
    }
    return infos;
  }

  private async isBinary(runner: GitCommandRunner, key: string, path: string): Promise<boolean> {
    const known = this.binaryCache.get(key);
    if (known !== undefined) return known;
    let binary = false;
    try {
      for (const stage of [2, 3] as const) {
        const bytes = await this.readStage(runner, stage, path);
        if (looksBinary(bytes) || decodeUtf8(bytes) === null) {
          binary = true;
          break;
        }
      }
    } catch {
      binary = false;
    }
    this.binaryCache.set(key, binary);
    return binary;
  }

  /** The stages (1 original, 2 mine, 3 theirs) git holds for an unresolved file. */
  private async stagesOf(runner: GitCommandRunner, path: string): Promise<Set<number>> {
    let output: string;
    try {
      output = await runner.read([LITERAL, 'ls-files', '-u', '-z', '--', path]);
    } catch {
      return new Set();
    }
    const stages = new Set<number>();
    for (const entry of output.split('\0')) {
      const match = /^\d+ [0-9a-f]+ (\d)\t/.exec(entry);
      if (match?.[1]) stages.add(Number(match[1]));
    }
    return stages;
  }

  private async readStage(runner: GitCommandRunner, stage: 2 | 3, path: string): Promise<Uint8Array> {
    const object = `:${stage}:${path}`;
    if (runner.readBlob) return runner.readBlob(object);
    return new TextEncoder().encode(await runner.read(['show', object]));
  }

  /**
   * True when the file has no conflict sections although it is unresolved, and its text is exactly one of the two versions:
   * git picked a version without writing sections (a binary or "no merge" attribute). A text that is neither was written by
   * the user and only needs to be marked as resolved.
   */
  private async gitChoseAVersion(runner: GitCommandRunner, path: string, text: string): Promise<boolean> {
    const stages = await this.stagesOf(runner, path);
    if (!stages.has(2) || !stages.has(3)) return false;
    try {
      const [mine, theirs] = (await Promise.all([this.readStage(runner, 2, path), this.readStage(runner, 3, path)])).map((bytes) => decodeUtf8(bytes));
      if (mine === null || mine === undefined || theirs === null || theirs === undefined) return false;
      const wanted = normaliseLineBreaks(text);
      const [a, b] = [normaliseLineBreaks(mine), normaliseLineBreaks(theirs)];
      return a !== b && (a === wanted || b === wanted);
    } catch {
      return false;
    }
  }

  /** The name of the branch (or tag) a merge in progress brings in: the refs at `MERGE_HEAD`, then the merge message. */
  private async mergeHeadName(repo: RepoInfo, runner: GitCommandRunner): Promise<string | null> {
    const sha = await this.quiet(runner, ['rev-parse', '-q', '--verify', 'MERGE_HEAD']);
    if (sha !== '') {
      const refs = (await this.quiet(runner, ['for-each-ref', '--points-at', sha, '--format=%(refname)'])).split('\n').filter(Boolean);
      const local = refs.find((ref) => ref.startsWith('refs/heads/'));
      const remote = refs.find((ref) => ref.startsWith('refs/remotes/') && !ref.endsWith('/HEAD'));
      const tag = refs.find((ref) => ref.startsWith('refs/tags/'));
      if (local) return local.slice('refs/heads/'.length);
      if (remote) return remote.slice('refs/remotes/'.length);
      if (tag) return tag.slice('refs/tags/'.length);
    }
    const gitDir = await readGitDir(runner, repo.absPath);
    if (gitDir === null) return null;
    try {
      return mergeMessageBranch(await readFile(join(gitDir, 'MERGE_MSG'), 'utf8'));
    } catch {
      return null;
    }
  }

  private async listStashes(runner: GitCommandRunner): Promise<ReturnType<typeof parseStashList>> {
    try {
      return parseStashList(await runner.read(STASH_LIST_ARGS));
    } catch {
      return [];
    }
  }

  /**
   * Cancels the restore of parked changes. The working tree was clean before the restore, so `git reset --merge` brings it
   * back, and the new files the parked changes brought along (git leaves those behind) are removed again, but only the ones
   * git does not track. The parked changes themselves stay in the list. Returns the files that were removed.
   */
  private async takeBackRestore(runner: GitCommandRunner, repo: RepoInfo, stashSha: string): Promise<string[]> {
    const introduced = await stashUntrackedFiles(runner, stashSha);

    await runner.raw(['reset', '--merge']);

    // After the reset the index is HEAD again: what it holds is what the branch tracks.
    return removeUntrackedFiles(runner, repo, introduced);
  }

  private async quiet(runner: GitCommandRunner, args: readonly string[], trim = true): Promise<string> {
    try {
      const output = await runner.read(args);
      return trim ? output.trim() : output;
    } catch {
      return '';
    }
  }
}
