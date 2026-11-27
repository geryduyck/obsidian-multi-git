import type { FileChange } from '../repo/types';

/** The files a comparison changed, as `git diff --name-status -z -M <main>...<branch>` prints them. */
export function nameStatusArgs(range: string): string[] {
  return ['diff', '--name-status', '-z', '-M', range];
}

/**
 * The files one commit changed. A merge has no diff of its own, so it is compared with its first parent (`firstParent`); a root
 * commit (`firstParent` is null) is compared with nothing, so all its files are new.
 */
export function commitFilesArgs(sha: string, firstParent: string | null): string[] {
  return ['diff-tree', '--no-commit-id', '--name-status', '-z', '-r', '-M', '--root', ...(firstParent === null ? [sha] : [firstParent, sha])];
}

/** What a status letter of `git diff --name-status` means. Letters git adds in the future count as a modification. */
function kindOf(letter: string): FileChange['kind'] {
  switch (letter) {
    case 'A':
      return 'added';
    case 'D':
      return 'deleted';
    case 'R':
      return 'renamed';
    case 'C':
      return 'copied';
    case 'T':
      return 'typeChanged';
    default:
      return 'modified';
  }
}

/**
 * Reads the output of `git diff --name-status -z`: `M\0path\0`, and `R100\0old\0new\0` for a rename or copy (a score follows the
 * letter). Paths come back as git printed them, with `/` separators.
 */
export function parseNameStatus(output: string): FileChange[] {
  const tokens = output.split('\0');
  const files: FileChange[] = [];
  for (let index = 0; index < tokens.length; ) {
    const status = tokens[index++] ?? '';
    if (status === '') continue;
    const kind = kindOf(status.charAt(0));
    if (kind === 'renamed' || kind === 'copied') {
      const from = tokens[index++] ?? '';
      const to = tokens[index++] ?? '';
      if (to !== '') files.push({ path: to, originalPath: from, kind });
    } else {
      const path = tokens[index++] ?? '';
      if (path !== '') files.push({ path, originalPath: null, kind });
    }
  }
  return files;
}
