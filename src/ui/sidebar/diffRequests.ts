import type { FileChange } from '../../core/repo/types';
import type { DiffRequest, RevisionSpec } from '../../core/services/DiffService';
import { STRINGS } from '../strings';

export type ChangeArea = 'staged' | 'unstaged';

const labels = STRINGS.diff.labels;

/**
 * What a click on a row of the Changes tab compares (functional plan 6.1):
 *
 *   unstaged row   the last commit against the working copy
 *   staged row     the last commit against the staged version
 *
 * A new file has nothing on its left, a deleted file nothing on its right, and a renamed file is
 * compared with the file under its old name.
 */
export function diffRequestFor(repoId: string, file: FileChange, area: ChangeArea, options: { noCommits: boolean }): DiffRequest {
  const isNew = options.noCommits || file.kind === 'untracked' || file.kind === 'added';
  let left: RevisionSpec;
  if (isNew) {
    left = { kind: 'empty', label: options.noCommits ? labels.noCommits : labels.newFile };
  } else {
    left = { kind: 'revision', rev: 'HEAD', label: labels.lastCommit };
    if ((file.kind === 'renamed' || file.kind === 'copied') && file.originalPath !== null) left = { ...left, path: file.originalPath };
  }

  let right: RevisionSpec;
  if (file.kind === 'deleted') right = { kind: 'empty', label: labels.deletedFile };
  else right = area === 'staged' ? { kind: 'index', label: labels.staged } : { kind: 'worktree', label: labels.workingCopy };

  return { repoId, path: file.path, left, right };
}

/**
 * What a click on a file of a review compares (functional plan 11.2): the file where the branch left main, against the file on the
 * branch on the shared copy. A new file has nothing on its left, a deleted file nothing on its right, and a renamed file is
 * compared with the file under its old name.
 */
export function reviewDiffRequest(repoId: string, main: string, details: { branch: string; ref: string; base: string | null }, file: FileChange): DiffRequest {
  let left: RevisionSpec;
  if (file.kind === 'added' || file.kind === 'untracked' || details.base === null) {
    left = { kind: 'empty', label: labels.newFile };
  } else {
    left = { kind: 'revision', rev: details.base, label: labels.branchStart(main) };
    if ((file.kind === 'renamed' || file.kind === 'copied') && file.originalPath !== null) left = { ...left, path: file.originalPath };
  }
  const right: RevisionSpec = file.kind === 'deleted' ? { kind: 'empty', label: labels.deletedFile } : { kind: 'revision', rev: details.ref, label: details.branch };
  return { repoId, path: file.path, left, right };
}

/**
 * What a click on a file of a commit in the History tab compares (functional plan 12): the file in the commit's parent (the first
 * parent of a merge) against the file in the commit. A root commit has no parent, so its files are all new; a new file has nothing on
 * its left, a deleted file nothing on its right, and a renamed file is compared with the file under its old name.
 */
export function commitDiffRequest(repoId: string, commit: { sha: string; base: string | null }, file: FileChange): DiffRequest {
  const short = (id: string): string => id.slice(0, 7);
  let left: RevisionSpec;
  if (file.kind === 'added' || file.kind === 'untracked' || commit.base === null) {
    left = { kind: 'empty', label: commit.base === null ? labels.firstCommit : labels.newFile };
  } else {
    left = { kind: 'revision', rev: commit.base, label: labels.beforeCommit(short(commit.base)) };
    if ((file.kind === 'renamed' || file.kind === 'copied') && file.originalPath !== null) left = { ...left, path: file.originalPath };
  }
  const right: RevisionSpec =
    file.kind === 'deleted' ? { kind: 'empty', label: labels.deletedFile } : { kind: 'revision', rev: commit.sha, label: labels.thisCommit(short(commit.sha)) };
  return { repoId, path: file.path, left, right };
}
