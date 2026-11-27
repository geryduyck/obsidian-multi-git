import {
  type BranchInfo,
  type ChangeKind,
  CONFLICT_CODES,
  type ConflictCode,
  type ConflictedFile,
  type FileChange,
  type ParsedStatus,
} from '../repo/types';

/**
 * The command that produces the input of `parseStatusV2`. `-z` ends every entry with a NUL byte and
 * prints names as they are (no quoting), so spaces, quotes and non-ASCII characters are safe. The runner
 * also passes `core.quotePath=false` to every command.
 */
export const STATUS_ARGS = ['status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all'] as const;

/** Letters of the X (index) and Y (working copy) columns, and what they mean. */
const KIND_BY_LETTER: Readonly<Record<string, ChangeKind>> = {
  M: 'modified',
  T: 'typeChanged',
  A: 'added',
  D: 'deleted',
  R: 'renamed',
  C: 'copied',
};

const CONFLICT_SET: ReadonlySet<string> = new Set(CONFLICT_CODES);

/** Splits off the first `count` space-separated fields. The rest of the text (a path, which may hold spaces) is the last item. */
function splitFields(text: string, count: number): string[] {
  const fields: string[] = [];
  let start = 0;
  for (let i = 0; i < count; i += 1) {
    const space = text.indexOf(' ', start);
    if (space < 0) break;
    fields.push(text.slice(start, space));
    start = space + 1;
  }
  fields.push(text.slice(start));
  return fields;
}

function readBranchHeader(branch: BranchInfo, line: string): void {
  const space = line.indexOf(' ', 2);
  if (space < 0) return;
  const key = line.slice(2, space);
  const value = line.slice(space + 1);

  switch (key) {
    case 'branch.oid':
      branch.noCommits = value === '(initial)';
      branch.oid = branch.noCommits ? null : value;
      break;
    case 'branch.head':
      branch.detached = value === '(detached)';
      branch.head = branch.detached ? null : value;
      break;
    case 'branch.upstream':
      branch.upstream = value;
      break;
    case 'branch.ab': {
      const match = /^\+(\d+) -(\d+)$/.exec(value);
      if (match) {
        branch.ahead = Number(match[1]);
        branch.behind = Number(match[2]);
      }
      break;
    }
    default:
      break;
  }
}

function change(path: string, kind: ChangeKind, originalPath: string | null): FileChange {
  return { path, originalPath, kind };
}

/**
 * Reads the output of `git status --porcelain=v2 -z --branch --untracked-files=all` (technical plan 3.5).
 * Every entry ends with a NUL byte:
 *
 *   # branch.oid <sha>|(initial)    # branch.head <name>|(detached)    # branch.upstream <name>    # branch.ab +<ahead> -<behind>
 *   1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>                       changed file
 *   2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path> NUL <old>  renamed or copied file
 *   u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>             file with a conflict
 *   ? <path>                                                           untracked file (a folder with a trailing slash is a repository of its own)
 *
 * X is the state in the index (staged), Y the state in the working copy (not staged); `.` means unchanged.
 */
export function parseStatusV2(output: string): ParsedStatus {
  const branch: BranchInfo = { head: null, oid: null, detached: false, noCommits: false, upstream: null, ahead: null, behind: null };
  const staged: FileChange[] = [];
  const unstaged: FileChange[] = [];
  const conflicted: ConflictedFile[] = [];
  const embeddedRepos: string[] = [];

  const tokens = output.split('\0');
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] ?? '';
    if (token === '') continue;

    if (token.startsWith('# ')) {
      readBranchHeader(branch, token);
      continue;
    }

    switch (token.charAt(0)) {
      case '1':
      case '2': {
        const isRename = token.charAt(0) === '2';
        const fields = splitFields(token, isRename ? 9 : 8);
        const xy = fields[1] ?? '..';
        const path = fields[fields.length - 1] ?? '';
        // The old path of a renamed or copied file is the next NUL-separated item.
        let originalPath: string | null = null;
        if (isRename) {
          i += 1;
          originalPath = tokens[i] ?? null;
        }

        const stagedKind = KIND_BY_LETTER[xy.charAt(0)];
        if (stagedKind) staged.push(change(path, stagedKind, stagedKind === 'renamed' || stagedKind === 'copied' ? originalPath : null));
        const unstagedKind = KIND_BY_LETTER[xy.charAt(1)];
        if (unstagedKind) unstaged.push(change(path, unstagedKind, unstagedKind === 'renamed' || unstagedKind === 'copied' ? originalPath : null));
        break;
      }
      case 'u': {
        const fields = splitFields(token, 10);
        const xy = fields[1] ?? 'UU';
        conflicted.push({ path: fields[fields.length - 1] ?? '', code: CONFLICT_SET.has(xy) ? (xy as ConflictCode) : 'UU' });
        break;
      }
      case '?': {
        const path = token.slice(2);
        // With every untracked file listed, a name that ends in a slash is a folder git does not enter: a repository of its own.
        if (path.endsWith('/')) embeddedRepos.push(path);
        else unstaged.push(change(path, 'untracked', null));
        break;
      }
      default:
        // Ignored files (`!`) are not requested, and anything else is not a status entry.
        break;
    }
  }

  return { branch, staged, unstaged, conflicted, embeddedRepos };
}
