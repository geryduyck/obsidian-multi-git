/** What Multi Git writes in front of the branch name when it parks changes. Git adds `On <branch>: ` before it. */
export const PARK_PREFIX = 'multi-git:park:';

/** The message of the stash for a branch (technical plan 3.5). */
export function parkMessage(branch: string): string {
  return `${PARK_PREFIX}${branch}`;
}

/** One entry of `git stash list`, newest first. `ref` is `stash@{n}` and shifts whenever the list changes; `sha` does not. */
export interface StashEntry {
  ref: string;
  sha: string;
  subject: string;
}

/**
 * `git stash list -z --format=%gd%x00%H%x00%gs` (technical plan 3.5, with the commit id added, and the
 * reflog subject `%gs` in place of the commit subject `%s`): the reference, the commit id and the message
 * of each entry, all separated by NUL bytes. The reflog message is the one `git stash store -m` can change,
 * which a rename of a branch needs; for a normal stash it is the same text as the commit subject.
 */
export const STASH_LIST_ARGS: readonly string[] = ['stash', 'list', '-z', '--format=%gd%x00%H%x00%gs'];

export function parseStashList(output: string): StashEntry[] {
  const words = output.split('\0');
  if (words.at(-1) === '') words.pop();
  const entries: StashEntry[] = [];
  for (let i = 0; i + 2 < words.length; i += 3) {
    entries.push({ ref: words[i] ?? '', sha: words[i + 1] ?? '', subject: words[i + 2] ?? '' });
  }
  return entries;
}

/**
 * The branch a stash belongs to when Multi Git parked it, or null for any other stash. Git writes the
 * subject as `On <branch>: <message>` (or `WIP on` without a message), so the marker is looked for after
 * the first colon and the rest of the line is the branch name.
 */
export function parkedBranchOf(subject: string): string | null {
  const marker = `: ${PARK_PREFIX}`;
  const index = subject.indexOf(marker);
  if (index < 0) return null;
  const branch = subject.slice(index + marker.length);
  return branch === '' ? null : branch;
}
