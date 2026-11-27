/**
 * Parsers for the machine-readable output of the branch commands (technical plan 3.5). All of them are
 * pure functions: they never run git.
 */

/** One `git for-each-ref` call lists local and remote branches with everything the Branches tab needs. */
export const BRANCH_LIST_ARGS: readonly string[] = [
  'for-each-ref',
  '--format=%(refname)%00%(refname:short)%00%(objectname)%00%(upstream:short)%00%(upstream:track,nobracket)%00%(committerdate:unix)%00%(HEAD)',
  'refs/heads',
  'refs/remotes',
];

/** Last entries of the HEAD reflog, to find the branches the user was on recently. */
export const RECENT_BRANCH_ARGS: readonly string[] = ['reflog', 'show', 'HEAD', '--format=%gs', '-n', '200'];

const LOCAL_PREFIX = 'refs/heads/';
const REMOTE_PREFIX = 'refs/remotes/';

/** What `%(upstream:track,nobracket)` says. `gone` means the upstream branch no longer exists. */
export interface TrackInfo {
  ahead: number;
  behind: number;
  gone: boolean;
}

export interface ParsedLocalRef {
  kind: 'local';
  name: string;
  sha: string;
  upstream: string | null;
  /** Null when the branch has no upstream. */
  track: TrackInfo | null;
  date: number;
  current: boolean;
}

export interface ParsedRemoteRef {
  kind: 'remote';
  remote: string;
  name: string;
  sha: string;
  date: number;
}

export type ParsedRef = ParsedLocalRef | ParsedRemoteRef;

/**
 * Reads the `track` field: empty (in sync), `ahead 2`, `behind 1`, `ahead 2, behind 1` or `gone`.
 * Only meaningful when the branch has an upstream.
 */
export function parseTrack(track: string): TrackInfo {
  const text = track.trim();
  if (text === 'gone') return { ahead: 0, behind: 0, gone: true };
  const ahead = /ahead (\d+)/.exec(text);
  const behind = /behind (\d+)/.exec(text);
  return { ahead: ahead ? Number(ahead[1]) : 0, behind: behind ? Number(behind[1]) : 0, gone: false };
}

/**
 * Parses the output of `BRANCH_LIST_ARGS`. The short name comes from the full ref name, not from
 * `%(refname:short)`: git shortens a name that is ambiguous (`heads/main`), which would show up as a
 * different branch. The symbolic ref `refs/remotes/<remote>/HEAD` is not a branch and is skipped.
 */
export function parseBranchRefs(output: string): ParsedRef[] {
  const refs: ParsedRef[] = [];
  for (const line of output.split('\n')) {
    if (line === '') continue;
    const [refname = '', , sha = '', upstream = '', track = '', date = '', head = ''] = line.split('\0');
    const when = Number(date) || 0;

    if (refname.startsWith(LOCAL_PREFIX)) {
      const name = refname.slice(LOCAL_PREFIX.length);
      if (name === '') continue;
      refs.push({
        kind: 'local',
        name,
        sha,
        upstream: upstream === '' ? null : upstream,
        track: upstream === '' ? null : parseTrack(track),
        date: when,
        current: head.trim() === '*',
      });
    } else if (refname.startsWith(REMOTE_PREFIX)) {
      const rest = refname.slice(REMOTE_PREFIX.length);
      const slash = rest.indexOf('/');
      if (slash <= 0) continue;
      const name = rest.slice(slash + 1);
      if (name === '' || name === 'HEAD') continue;
      refs.push({ kind: 'remote', remote: rest.slice(0, slash), name, sha, date: when });
    }
  }
  return refs;
}

/**
 * Finds the branches the user switched between recently in the lines of the HEAD reflog
 * (`checkout: moving from main to feature/x`), newest first, without duplicates. A line that names a
 * commit (a detached HEAD) is skipped: only the caller knows which names are still branches.
 */
export function parseRecentBranches(reflog: string): string[] {
  const seen = new Set<string>();
  const names: string[] = [];
  const add = (name: string): void => {
    if (name === '' || seen.has(name)) return;
    seen.add(name);
    names.push(name);
  };
  for (const line of reflog.split('\n')) {
    const match = /^checkout: moving from (.+) to (.+)$/.exec(line.trim());
    if (!match) continue;
    add(match[2] ?? '');
    add(match[1] ?? '');
  }
  return names;
}

/** Reads the `ahead<TAB>behind` pair that `git rev-list --left-right --count a...b` prints. `left` is only on `a`, `right` only on `b`. */
export function parseLeftRight(output: string): { left: number; right: number } | null {
  const match = /^(\d+)\s+(\d+)$/.exec(output.trim());
  if (!match) return null;
  return { left: Number(match[1]), right: Number(match[2]) };
}
