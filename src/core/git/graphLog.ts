import { parseReviewStatus, REVIEW_TRAILER, type ReviewStatus } from './reviewTrailers';

/**
 * Reading the history for the graph (technical plan 3.7). Everything here is pure: it builds the arguments of `git log` and
 * reads what it printed, and never runs git.
 */

/**
 * Which commits the History tab lists: all branches (the default), the ones that lead to HEAD, or the branch map: only the commits
 * that a branch or tag points at, with the lines between them joined up, so the places where branches split off and join stay.
 */
export type GraphScope = 'all' | 'current' | 'map';

/** The refs that point at a commit, as `%D` prints them with `--decorate=full`. */
export interface GraphRefs {
  /** True when HEAD is on this commit (on a branch or detached). */
  head: boolean;
  /** The branch HEAD is on when it is on this commit, otherwise null (also for a detached HEAD). */
  headBranch: string | null;
  /** Local branches, in the order git printed them. */
  local: string[];
  /** Branches of a remote (`origin/feature/x` is `{ remote: 'origin', name: 'feature/x' }`). */
  remote: { remote: string; name: string }[];
  tags: string[];
}

/** One commit of the history, as `GRAPH_LOG_FORMAT` prints it. */
export interface GraphCommit {
  sha: string;
  /** Full ids of the parents, first parent first. Empty for a root commit. */
  parents: string[];
  authorName: string;
  authorEmail: string;
  /** Seconds since 1970. */
  at: number;
  refs: GraphRefs;
  subject: string;
  /** Set when the commit is a review note (it has the `Multi-Git-Review` trailer). */
  review: ReviewStatus | null;
}

/**
 * The fields of one commit, separated by NUL: id, parents, author name, author email, author date, ref names, subject and the
 * value of the review trailer. The trailer may print several lines, so the fields are counted, not searched for.
 */
export const GRAPH_LOG_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%D', '%s', `%(trailers:key=${REVIEW_TRAILER},valueonly)`].join('%x00');

/** Fields per commit. With `-z` git ends every commit with a NUL too, so a commit takes exactly this many NUL-separated tokens. */
const FIELDS = 8;

export interface GraphLogOptions {
  scope: GraphScope;
  /** Commits to leave out at the top (the ones the earlier pages showed). */
  skip: number;
  /** Commits to read. */
  limit: number;
}

/**
 * The arguments of `git log` for one page, newest first and never before the commits they build on (`--topo-order`: commits made
 * in the same second would otherwise come in any order). `--all` lists every branch, remote branch and tag, without the stash
 * (parked changes are stored there and are no history). `--decorate=full` makes the ref names unambiguous.
 */
export function graphLogArgs(options: GraphLogOptions): string[] {
  const start = options.scope === 'current' ? ['HEAD'] : ['--exclude=refs/stash', '--all'];
  // `--parents` makes git print the parents as they are after the simplification, so the lines of the map join up.
  const simplify = options.scope === 'map' ? ['--simplify-by-decoration', '--parents'] : [];
  return ['log', '-z', '--topo-order', '--no-show-signature', '--decorate=full', `--format=${GRAPH_LOG_FORMAT}`, `--skip=${options.skip}`, '-n', String(options.limit), ...simplify, ...start, '--'];
}

const FULL_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

const HEADS = 'refs/heads/';
const REMOTES = 'refs/remotes/';
const TAGS = 'refs/tags/';

/**
 * Reads what `%D` printed: `HEAD -> refs/heads/main, refs/remotes/origin/main, tag: refs/tags/v1`. A detached HEAD is a lone
 * `HEAD`. The symbolic `refs/remotes/<remote>/HEAD` is no branch and is left out, like every ref that is neither a branch nor a
 * tag. Names without a prefix (a git that ignores `--decorate=full`) count as local branches, as well as can be told.
 */
export function parseRefNames(decoration: string): GraphRefs {
  const refs: GraphRefs = { head: false, headBranch: null, local: [], remote: [], tags: [] };
  for (const raw of decoration.split(', ')) {
    const token = raw.trim();
    if (token === '') continue;
    if (token === 'HEAD') {
      refs.head = true;
    } else if (token.startsWith('HEAD -> ')) {
      refs.head = true;
      const branch = shortName(token.slice('HEAD -> '.length));
      if (branch !== '') {
        refs.headBranch = branch;
        if (!refs.local.includes(branch)) refs.local.push(branch);
      }
    } else if (token.startsWith('tag: ')) {
      const tag = token.slice('tag: '.length);
      refs.tags.push(tag.startsWith(TAGS) ? tag.slice(TAGS.length) : tag);
    } else if (token.startsWith(HEADS)) {
      refs.local.push(token.slice(HEADS.length));
    } else if (token.startsWith(REMOTES)) {
      const rest = token.slice(REMOTES.length);
      const slash = rest.indexOf('/');
      const name = slash > 0 ? rest.slice(slash + 1) : '';
      if (name !== '' && name !== 'HEAD') refs.remote.push({ remote: rest.slice(0, slash), name });
    } else if (!token.startsWith('refs/')) {
      refs.local.push(token);
    }
  }
  return refs;
}

function shortName(ref: string): string {
  return ref.startsWith(HEADS) ? ref.slice(HEADS.length) : ref;
}

/** Reads the output of `graphLogArgs`. A record that is cut short or has no valid commit id is skipped. */
export function parseGraphLog(output: string): GraphCommit[] {
  const tokens = output.split('\0');
  const commits: GraphCommit[] = [];
  for (let index = 0; index + FIELDS <= tokens.length; index += FIELDS) {
    const [sha = '', parents = '', authorName = '', authorEmail = '', at = '', decoration = '', subject = '', trailer = ''] = tokens.slice(index, index + FIELDS);
    const id = sha.trim();
    if (!FULL_ID.test(id)) continue;
    commits.push({
      sha: id,
      parents: parents.split(' ').filter((parent) => parent !== ''),
      authorName,
      authorEmail,
      at: Number.parseInt(at, 10) || 0,
      refs: parseRefNames(decoration),
      subject,
      // Several trailers print one value per line; the last one counts, as everywhere else.
      review: parseReviewStatus(trailer.replace(/\s*\n\s*/g, ',')),
    });
  }
  return commits;
}
