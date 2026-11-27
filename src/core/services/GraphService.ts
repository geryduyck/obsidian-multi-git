import { EMPTY_LAYOUT, type GraphRow, layoutPage, type LayoutState } from '../git/graphLayout';
import { type GraphCommit, graphLogArgs, type GraphScope, parseGraphLog } from '../git/graphLog';
import { commitFilesArgs,parseNameStatus } from '../git/nameStatus';
import { commitLogArgs, parseReviewLog, type ReviewLogCommit } from '../git/reviewLog';
import type { ReviewStatus } from '../git/reviewTrailers';
import type { RepoStore } from '../repo/RepoStore';
import type { FileChange } from '../repo/types';
import { UnknownRepoError } from './DiffService';

export type { GraphEdge, GraphRow } from '../git/graphLayout';
export type { GraphCommit, GraphRefs, GraphScope } from '../git/graphLog';
export type { ReviewStatus } from '../git/reviewTrailers';

/** Reads one page of the history: `limit` commits, after the first `skip`. */
export type PageReader = (skip: number, limit: number) => Promise<GraphCommit[]>;

export interface GraphSessionOptions {
  /** Commits per page (the `historyPageSize` setting). */
  pageSize: number;
  /** Name of the main branch, or null when it is not known. */
  main: string | null;
}

/**
 * The history of one repository as the History tab reads it, page by page. It keeps the lane state of the graph between pages
 * (technical plan 3.7), so a page continues where the last one stopped. A session is one reading of the history: when the
 * branches change, the screen drops it and opens a new one, which starts from the top again.
 */
export class GraphSession {
  private layout: LayoutState = EMPTY_LAYOUT;
  private readonly loaded: GraphRow[] = [];
  private done = false;
  private running: Promise<readonly GraphRow[]> | null = null;

  constructor(
    private readonly read: PageReader,
    private readonly options: GraphSessionOptions,
  ) {}

  /** Every row read so far, newest first. */
  get rows(): readonly GraphRow[] {
    return this.loaded;
  }

  /** True once the oldest commit was read. */
  get ended(): boolean {
    return this.done;
  }

  /**
   * Reads and lays out the next page. Resolves with the rows it added (none when the history ended). A call while a page is being
   * read shares that read. When reading fails nothing changes, so the same call can simply be made again.
   */
  loadNext(): Promise<readonly GraphRow[]> {
    if (this.done) return Promise.resolve([]);
    this.running ??= this.readNext().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async readNext(): Promise<readonly GraphRow[]> {
    const { pageSize, main } = this.options;
    // One commit more than the page: when it is there, the history goes on, so the end is known without another read.
    const commits = await this.read(this.loaded.length, pageSize + 1);
    const page = commits.slice(0, pageSize);
    const { state, rows } = layoutPage(this.layout, page, { main });
    this.layout = state;
    this.loaded.push(...rows);
    if (commits.length <= pageSize) this.done = true;
    return rows;
  }
}

/** What the details of a commit show: who made it and when, and its full message. */
export interface CommitDetails {
  sha: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  /** Seconds since 1970. */
  at: number;
  subject: string;
  /** The rest of the message after the subject. For a review note: what the reviewer wrote, without the trailers. */
  body: string;
  /** Set when the commit is a review note. */
  review: { status: ReviewStatus; by: string } | null;
}

/** The files of a commit, and what they are compared with. */
export interface CommitFiles {
  /** The commit the files are compared with: the parent (the first parent of a merge). Null for a root commit. */
  base: string | null;
  merge: boolean;
  files: FileChange[];
}

/** A commit id as a person copies it: the abbreviated form is fine, anything else (an option, a branch name) is not. */
const COMMIT_ID = /^[0-9a-f]{7,64}$/i;

function detailsOf(commit: ReviewLogCommit): CommitDetails {
  return {
    sha: commit.sha,
    parents: commit.parents,
    authorName: commit.authorName,
    authorEmail: commit.authorEmail,
    at: commit.at,
    subject: commit.subject,
    body: commit.body,
    review: commit.status === null ? null : { status: commit.status, by: commit.reviewer?.name || commit.authorName },
  };
}

/**
 * The history graph (technical plan 3.7): pages of the log, the details of one commit and the files it changed. Read-only: it
 * never waits for the repository's operation queue and takes no locks (the runner's read-only environment).
 */
export class GraphService {
  constructor(private readonly store: RepoStore) {}

  /** One page of the log. `limit` commits after the first `skip`, newest first. */
  async readPage(repoId: string, options: { scope: GraphScope; skip: number; limit: number }): Promise<GraphCommit[]> {
    const context = this.store.context(repoId);
    if (!context) throw new UnknownRepoError(repoId);
    return parseGraphLog(await context.runner.read(graphLogArgs(options)));
  }

  /** Starts reading the history of a repository from its newest commit. */
  open(repoId: string, options: GraphSessionOptions & { scope: GraphScope }): GraphSession {
    const { scope, ...rest } = options;
    return new GraphSession((skip, limit) => this.readPage(repoId, { scope, skip, limit }), rest);
  }

  /** The full message, author and date of one commit. */
  async details(repoId: string, sha: string): Promise<CommitDetails> {
    const context = this.store.context(repoId);
    if (!context) throw new UnknownRepoError(repoId);
    if (!COMMIT_ID.test(sha)) throw new Error(`"${sha}" is not a commit id.`);
    const [commit] = parseReviewLog(await context.runner.read(commitLogArgs(sha)));
    if (!commit) throw new Error(`The commit ${sha} was not found.`);
    return detailsOf(commit);
  }

  /** The files a commit changed, compared with its parent (the first parent for a merge, nothing for a root commit). */
  async files(repoId: string, commit: { sha: string; parents: readonly string[] }): Promise<CommitFiles> {
    const context = this.store.context(repoId);
    if (!context) throw new UnknownRepoError(repoId);
    if (!COMMIT_ID.test(commit.sha)) throw new Error(`"${commit.sha}" is not a commit id.`);
    const base = commit.parents[0] ?? null;
    if (base !== null && !COMMIT_ID.test(base)) throw new Error(`"${base}" is not a commit id.`);
    const output = await context.runner.read(commitFilesArgs(commit.sha, base));
    return { base, merge: commit.parents.length > 1, files: parseNameStatus(output) };
  }
}
