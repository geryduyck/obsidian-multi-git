import { GitError } from '../git/errors';
import type { GitCommandRunner } from '../git/GitRunner';
import { nameStatusArgs, parseNameStatus } from '../git/nameStatus';
import { parseReviewLog, type ReviewBranchStatus, reviewLogArgs, type ReviewNote, reviewNoteOf, summariseReview } from '../git/reviewLog';
import { reviewNoteMessageArgs, type ReviewPerson, type ReviewStatus } from '../git/reviewTrailers';
import type { RepoStore } from '../repo/RepoStore';
import type { FileChange } from '../repo/types';
import type { SyncService } from './SyncService';

export type { ReviewBranchStatus, ReviewNote } from '../git/reviewLog';
export type { ReviewPerson, ReviewStatus } from '../git/reviewTrailers';

/** Whose work a review branch is: made by someone else (incoming) or by the person who uses this computer (outgoing). */
export type ReviewDirection = 'incoming' | 'outgoing';

/** A branch on the shared copy that is waiting to be reviewed. */
export interface ReviewBranch {
  /** Name without the remote (`feature/x`). */
  name: string;
  /** Name with the remote (`origin/feature/x`). */
  ref: string;
  /** The commit the branch ends with, review notes included. */
  sha: string;
  direction: ReviewDirection;
  author: ReviewPerson;
  /** When the branch last changed (its newest commit, a note counts), in seconds since 1970. */
  updatedAt: number;
  /** Commits that are not in main, review notes not counted. */
  commits: number;
  /** Files the branch changed compared with where it left main. */
  files: number;
  status: ReviewBranchStatus;
  /** The newest review note, or null. */
  note: ReviewNote | null;
  /** What the reviewer asked for, while the status is "Changes requested" or "Updated". Otherwise null. */
  feedback: ReviewNote | null;
}

/**
 * What the Reviews tab shows:
 *
 *   noRemote  the repository has no remote of that name
 *   noMain    the main branch is not known
 *   ok        the branches that wait for a review, newest first. `me` is who git thinks you are (its email is empty when it is not set)
 */
export type ReviewList =
  | { status: 'noRemote' }
  | { status: 'noMain' }
  | { status: 'ok'; main: string; remote: string; me: ReviewPerson; branches: ReviewBranch[] };

/** One line of the story of a branch: a commit of the work, or a review note. Oldest first in `ReviewDetails.entries`. */
export interface ReviewEntry {
  sha: string;
  kind: 'commit' | 'note';
  subject: string;
  author: string;
  /** Seconds since 1970. */
  at: number;
  /** Set for a note. */
  note: ReviewNote | null;
}

/** What "View changes" shows. */
export interface ReviewDetails {
  /** Name without the remote. */
  branch: string;
  /** Full name of the branch on the remote, for a diff (`refs/remotes/origin/feature/x`). */
  ref: string;
  /** The commit where the branch left main. Null when the branch shares no history with main. */
  base: string | null;
  entries: ReviewEntry[];
  /** The files the branch changed compared with where it left main. */
  files: FileChange[];
}

/** Short names of the operations, shown while one runs, and the first line of each kind of note. They live in the strings file. */
export interface ReviewLabels {
  note: string;
  subjects: Record<ReviewStatus, string>;
}

export interface ReviewServiceOptions {
  store: RepoStore;
  sync: Pick<SyncService, 'fetch' | 'push' | 'pushOnto'>;
  labels: ReviewLabels;
  /** Name of the remote ("origin"), a setting. */
  getRemoteName: () => string;
}

/** Git does not know the name or the email address of the user, so it cannot sign a note. `missing` says which are not set. */
export class ReviewIdentityError extends Error {
  constructor(readonly missing: readonly ('name' | 'email')[]) {
    super('Git does not know who you are yet.');
    this.name = 'ReviewIdentityError';
  }
}

/** The branch is not on the shared copy any more (deleted or merged and removed). Nothing was sent. */
export class ReviewBranchGoneError extends Error {
  constructor(readonly branch: string) {
    super(`The branch "${branch}" is not on the shared copy any more.`);
    this.name = 'ReviewBranchGoneError';
  }
}

/** The branch changed on the shared copy twice while the note was sent. Nothing was sent. */
export class ReviewMovedError extends Error {
  constructor(readonly branch: string) {
    super(`The branch "${branch}" changed again while the note was sent.`);
    this.name = 'ReviewMovedError';
  }
}

export type NoteOutcome = { status: 'written'; sha: string; /** True when the branch had moved and the note was built again on its new end. */ retried: boolean } | { status: 'cancelled' };

/**
 * How asking for a review ended:
 *
 *   requested  the branch is on the shared copy (`noteAdded`: with a note for the reviewer)
 *   cancelled  the user stopped the push
 *   blocked    nothing was done: `isMain` (the main branch cannot be reviewed), `missing` (no such local branch),
 *              `nothingToReview` (the branch has nothing that main does not have), `noRemote`
 */
export type RequestReviewOutcome =
  | { status: 'requested'; branch: string; remote: string; setUpstream: boolean; noteAdded: boolean }
  | { status: 'cancelled' }
  | { status: 'blocked'; reason: 'isMain' | 'missing' | 'nothingToReview' | 'noRemote'; main: string | null };

/** Details are read for this many branches at a time. */
const DETAIL_CONCURRENCY = 4;

interface RemoteRef {
  name: string;
  sha: string;
  date: number;
}

interface Summary {
  commits: number;
  files: number;
  author: ReviewPerson;
  status: ReviewBranchStatus;
  note: ReviewNote | null;
  feedback: ReviewNote | null;
}

async function mapPool<T, R>(items: readonly T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let index = next++; index < items.length; index = next++) results[index] = await work(items[index] as T);
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return results;
}

/**
 * Reviews that work with any remote (functional plan 11, technical plan 3.6). A review is a branch on the shared copy that is not
 * merged into main. A note (a request, "changes requested", "approved") is an empty commit on that branch with a `Multi-Git-Review`
 * trailer, so it travels with fetch and push. Notes are written without a checkout: `git commit-tree` builds the commit on the tree
 * the branch already has, and the commit is pushed as the new end of the branch. Nothing is ever forced, the working tree and the
 * index are never touched.
 *
 * Reading is cached until the branches on the remote change (a fetch, a push, a note), and the work per branch is done a few at a
 * time. Everything that changes a repository runs through its operation queue.
 */
export class ReviewService {
  private readonly lists = new Map<string, { signature: string; value: ReviewList }>();
  /** Per repository and branch: what was read for one end of the branch and one end of main. */
  private readonly summaries = new Map<string, Map<string, { key: string; value: Summary | null }>>();

  constructor(private readonly options: ReviewServiceOptions) {}

  // -- reading ---------------------------------------------------------------------------------

  /**
   * The review branches of the remote as the last fetch left them: every branch that is not merged into main and has work of its
   * own (a branch that holds nothing but review notes is no review). Served from a cache while the remote branches did not change.
   */
  async list(repoId: string): Promise<ReviewList> {
    const { runner } = this.requireContext(repoId);
    const remote = this.options.getRemoteName();
    const remotes = (await runner.read(['remote'])).split('\n').map((line) => line.trim());
    if (!remotes.includes(remote)) return { status: 'noRemote' };

    const main = await this.mainBranch(repoId);
    if (main === null) return { status: 'noMain' };
    const me = await this.identity(runner);
    const mainRef = `refs/remotes/${remote}/${main}`;
    const mainSha = await this.quiet(runner, ['rev-parse', '-q', '--verify', `${mainRef}^{commit}`]);
    // The shared copy has no main yet (nothing was pushed): there is nothing to compare with.
    if (mainSha === '') return { status: 'ok', main, remote, me, branches: [] };

    const refs = this.parseRefs(
      await runner.read(['for-each-ref', `--no-merged=${mainRef}`, '--format=%(refname)%00%(objectname)%00%(committerdate:unix)', `refs/remotes/${remote}`]),
      remote,
    ).filter((ref) => ref.name !== main && ref.name !== 'HEAD');

    const signature = JSON.stringify([remote, main, mainSha, me.email, refs.map((ref) => [ref.name, ref.sha])]);
    const cached = this.lists.get(repoId);
    if (cached?.signature === signature) return cached.value;

    const known = this.summaries.get(repoId) ?? new Map<string, { key: string; value: Summary | null }>();
    const fresh = new Map<string, { key: string; value: Summary | null }>();
    this.summaries.set(repoId, fresh);
    const summaries = await mapPool(refs, DETAIL_CONCURRENCY, async (ref) => {
      const key = `${ref.sha}|${mainSha}`;
      const before = known.get(ref.name);
      const entry = before?.key === key ? before : { key, value: await this.summarise(runner, mainRef, `refs/remotes/${remote}/${ref.name}`) };
      fresh.set(ref.name, entry);
      return entry.value;
    });

    const mine = me.email.trim().toLowerCase();
    const branches: ReviewBranch[] = [];
    refs.forEach((ref, index) => {
      const summary = summaries[index];
      if (!summary) return;
      branches.push({
        name: ref.name,
        ref: `${remote}/${ref.name}`,
        sha: ref.sha,
        direction: mine !== '' && summary.author.email.trim().toLowerCase() === mine ? 'outgoing' : 'incoming',
        author: summary.author,
        updatedAt: ref.date,
        commits: summary.commits,
        files: summary.files,
        status: summary.status,
        note: summary.note,
        feedback: summary.feedback,
      });
    });
    branches.sort((a, b) => b.updatedAt - a.updatedAt || a.name.localeCompare(b.name));

    const value: ReviewList = { status: 'ok', main, remote, me, branches };
    this.lists.set(repoId, { signature, value });
    return value;
  }

  /** What "View changes" shows for one branch: its commits and notes in order, and the files it changed compared with main. */
  async details(repoId: string, branch: string): Promise<ReviewDetails> {
    const { runner } = this.requireContext(repoId);
    const remote = this.options.getRemoteName();
    const main = await this.mainBranch(repoId);
    if (main === null) throw new Error('The main branch of this repository is not known.');
    this.assertUsable(branch);
    const mainRef = `refs/remotes/${remote}/${main}`;
    const ref = `refs/remotes/${remote}/${branch}`;
    if ((await this.quiet(runner, ['rev-parse', '-q', '--verify', `${ref}^{commit}`])) === '') throw new ReviewBranchGoneError(branch);

    const [log, names, base] = await Promise.all([
      runner.read(reviewLogArgs(`${mainRef}..${ref}`)),
      runner.read(nameStatusArgs(`${mainRef}...${ref}`)),
      this.quiet(runner, ['merge-base', mainRef, ref]),
    ]);
    const entries: ReviewEntry[] = parseReviewLog(log)
      .reverse()
      .map((commit) => ({
        sha: commit.sha,
        kind: commit.status === null ? 'commit' : 'note',
        subject: commit.subject,
        author: commit.authorName,
        at: commit.at,
        note: reviewNoteOf(commit),
      }));
    return { branch, ref, base: base === '' ? null : base, entries, files: parseNameStatus(names) };
  }

  /** True when the branch exists on the remote (as the last fetch left it). */
  async existsOnRemote(repoId: string, branch: string): Promise<boolean> {
    const { runner } = this.requireContext(repoId);
    this.assertUsable(branch);
    return (await this.quiet(runner, ['rev-parse', '-q', '--verify', `refs/remotes/${this.options.getRemoteName()}/${branch}^{commit}`])) !== '';
  }

  // -- notes by the reviewer -------------------------------------------------------------------

  /** Asks the author for changes: a note with the feedback is added to the branch on the shared copy. No checkout is needed. */
  async requestChanges(repoId: string, branch: string, feedback: string): Promise<NoteOutcome> {
    const text = feedback.trim();
    if (text === '') throw new Error('Write what should change first.');
    return this.writeRemoteNote(repoId, branch, 'changes-requested', text);
  }

  /** Records on the branch on the shared copy that the work is approved. Merging it is a separate step (`ReviewFlow`). */
  async markApproved(repoId: string, branch: string): Promise<NoteOutcome> {
    return this.writeRemoteNote(repoId, branch, 'approved', '');
  }

  /**
   * Adds a note to the branch on the shared copy and sends it: the commit is built on the end of the branch as the last fetch left
   * it. When the branch has moved since (someone pushed, which a stale list does not show), the remote is fetched and the note is
   * built again on the new end, once. A branch that was deleted is not brought back.
   */
  private async writeRemoteNote(repoId: string, branch: string, status: ReviewStatus, text: string): Promise<NoteOutcome> {
    this.assertUsable(branch);
    const { sync } = this.options;
    const author = await this.requireIdentity(repoId);

    for (let attempt = 0; attempt < 2; attempt++) {
      const tip = await this.remoteTip(repoId, branch);
      if (tip === null) throw new ReviewBranchGoneError(branch);
      const commit = await this.buildNote(repoId, tip, status, text, author);

      let pushed: Awaited<ReturnType<SyncService['pushOnto']>>;
      try {
        pushed = await sync.pushOnto(repoId, { branch, commit, expectedTip: tip });
      } catch (error) {
        // Rejected: the branch moved between the check and the push. Anything else is the user's to read.
        if (!(error instanceof GitError) || error.kind !== 'nonFastForward') throw error;
        pushed = { status: 'moved' };
      }
      if (pushed.status === 'pushed') return { status: 'written', sha: commit, retried: attempt > 0 };
      if (pushed.status === 'cancelled') return { status: 'cancelled' };
      if (pushed.status === 'gone') throw new ReviewBranchGoneError(branch);

      // `moved`: look at the shared copy again and try once more on the new end.
      if (attempt === 0 && (await sync.fetch(repoId)).status === 'cancelled') return { status: 'cancelled' };
    }
    throw new ReviewMovedError(branch);
  }

  // -- notes by the author ---------------------------------------------------------------------

  /**
   * Shares a local branch for review: it is pushed (it gets the shared copy as its upstream), and when the author wrote a description
   * a "review requested" note is added to the local branch and pushed too. The note is made without touching the files: the new
   * commit has the tree the branch already has, so staged and changed files are not part of it and nothing in the working tree moves.
   */
  async requestReview(repoId: string, branch: string, description: string): Promise<RequestReviewOutcome> {
    const { sync } = this.options;
    const { runner } = this.requireContext(repoId);
    const remote = this.options.getRemoteName();
    this.assertUsable(branch);

    const main = await this.mainBranch(repoId);
    if (main !== null && branch === main) return { status: 'blocked', reason: 'isMain', main };
    if ((await this.quiet(runner, ['rev-parse', '-q', '--verify', `refs/heads/${branch}^{commit}`])) === '') return { status: 'blocked', reason: 'missing', main };
    if (!(await runner.read(['remote'])).split('\n').some((line) => line.trim() === remote)) return { status: 'blocked', reason: 'noRemote', main };
    if (main !== null && (await this.workAhead(runner, remote, main, branch)) === 0) return { status: 'blocked', reason: 'nothingToReview', main };

    const text = description.trim();
    const author = text === '' ? null : await this.requireIdentity(repoId);

    const first = await sync.push(repoId, { branch });
    if (first.status === 'cancelled') return { status: 'cancelled' };
    if (author === null) return { status: 'requested', branch, remote, setUpstream: first.setUpstream, noteAdded: false };

    await this.addLocalNote(repoId, branch, 'requested', text, author);
    const second = await sync.push(repoId, { branch });
    if (second.status === 'cancelled') return { status: 'cancelled' };
    return { status: 'requested', branch, remote, setUpstream: first.setUpstream, noteAdded: true };
  }

  /** Adds a note to a local branch without a checkout: the commit is built on the branch's own tree and the branch is moved onto it. */
  private async addLocalNote(repoId: string, branch: string, status: ReviewStatus, text: string, author: ReviewPerson): Promise<string> {
    return this.run(repoId, async (runner) => {
      const ref = `refs/heads/${branch}`;
      const old = await this.quiet(runner, ['rev-parse', '-q', '--verify', `${ref}^{commit}`]);
      if (old === '') throw new Error(`The branch "${branch}" was not found.`);
      const commit = await this.commitNote(runner, old, status, text, author);
      // The old value makes this a compare-and-swap: when the branch moved in the meantime nothing is changed.
      await runner.raw(['update-ref', '-m', 'Multi Git: review note', ref, commit, old]);
      return commit;
    });
  }

  // -- internals -------------------------------------------------------------------------------

  /** Builds a note on `parent` (a commit of the remote branch) without moving any branch. Returns its id. */
  private async buildNote(repoId: string, parent: string, status: ReviewStatus, text: string, author: ReviewPerson): Promise<string> {
    return this.run(repoId, (runner) => this.commitNote(runner, parent, status, text, author));
  }

  /** `git commit-tree <parent>^{tree} -p <parent>`: an empty commit on top of `parent`. Writes an object, moves nothing. */
  private async commitNote(runner: GitCommandRunner, parent: string, status: ReviewStatus, text: string, author: ReviewPerson): Promise<string> {
    const message = reviewNoteMessageArgs({ status, subject: this.options.labels.subjects[status], text, reviewer: author });
    const sha = (await runner.raw(['commit-tree', `${parent}^{tree}`, '-p', parent, ...message])).trim();
    if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new GitError('unknown', `git did not create the note: ${sha}`, ['commit-tree']);
    return sha;
  }

  private async run<T>(repoId: string, work: (runner: GitCommandRunner) => Promise<T>): Promise<T> {
    const context = this.requireContext(repoId);
    try {
      return await context.queue.run(this.options.labels.note, () => work(context.runner));
    } finally {
      // The branches changed (a note moves a local branch): the lists and the status read it again.
      await Promise.all([this.options.store.refreshStatus(repoId), this.options.store.refreshBranches(repoId)]);
    }
  }

  /** The commit the branch on the remote ends with, as the last fetch left it. Null when there is none. */
  private async remoteTip(repoId: string, branch: string): Promise<string | null> {
    const { runner } = this.requireContext(repoId);
    const tip = await this.quiet(runner, ['rev-parse', '-q', '--verify', `refs/remotes/${this.options.getRemoteName()}/${branch}^{commit}`]);
    return tip === '' ? null : tip;
  }

  /** Commits of the branch that are not in main and are no review notes. */
  private async workAhead(runner: GitCommandRunner, remote: string, main: string, branch: string): Promise<number> {
    const remoteMain = await this.quiet(runner, ['rev-parse', '-q', '--verify', `refs/remotes/${remote}/${main}^{commit}`]);
    const base = remoteMain === '' ? `refs/heads/${main}` : `refs/remotes/${remote}/${main}`;
    const log = await runner.read(reviewLogArgs(`${base}..refs/heads/${branch}`));
    return parseReviewLog(log).filter((commit) => commit.status === null).length;
  }

  /** What one branch is: its commits and notes, and the files it changed. Null when it holds no work of its own. */
  private async summarise(runner: GitCommandRunner, mainRef: string, ref: string): Promise<Summary | null> {
    const [log, names] = await Promise.all([runner.read(reviewLogArgs(`${mainRef}..${ref}`)), runner.read(['diff', '--name-only', '-z', `${mainRef}...${ref}`])]);
    const summary = summariseReview(parseReviewLog(log));
    if (!summary) return null;
    return { ...summary, files: names.split('\0').filter((path) => path !== '').length };
  }

  private parseRefs(output: string, remote: string): RemoteRef[] {
    const prefix = `refs/remotes/${remote}/`;
    const refs: RemoteRef[] = [];
    for (const line of output.split('\n')) {
      const [refname = '', sha = '', date = ''] = line.split('\0');
      if (!refname.startsWith(prefix) || sha === '') continue;
      refs.push({ name: refname.slice(prefix.length), sha, date: Number.parseInt(date, 10) || 0 });
    }
    return refs;
  }

  /** The main branch of the repository: what the branch service found, read again once when it is not known yet. */
  private async mainBranch(repoId: string): Promise<string | null> {
    const { store } = this.options;
    const known = store.getState(repoId)?.defaultBranch ?? null;
    if (known !== null) return known;
    await store.refreshBranches(repoId);
    return store.getState(repoId)?.defaultBranch ?? null;
  }

  /** Who git thinks the user is. Empty strings for what is not set. */
  private async identity(runner: GitCommandRunner): Promise<ReviewPerson> {
    const [name, email] = await Promise.all([this.quiet(runner, ['config', '--get', 'user.name']), this.quiet(runner, ['config', '--get', 'user.email'])]);
    return { name, email };
  }

  /** A note needs a name and an email address to sign it with: without them the user is told what to set. */
  private async requireIdentity(repoId: string): Promise<ReviewPerson> {
    const identity = await this.identity(this.requireContext(repoId).runner);
    const missing: ('name' | 'email')[] = [];
    if (identity.name === '') missing.push('name');
    if (identity.email === '') missing.push('email');
    if (missing.length > 0) throw new ReviewIdentityError(missing);
    return identity;
  }

  /** Branch names that start with a dash would be read as options by git. */
  private assertUsable(branch: string): void {
    if (branch === '' || branch.startsWith('-')) throw new Error(`"${branch}" cannot be used as a branch name here.`);
  }

  private requireContext(repoId: string): NonNullable<ReturnType<RepoStore['context']>> {
    const context = this.options.store.context(repoId);
    if (!context) throw new Error(`Unknown repository "${repoId}".`);
    return context;
  }

  private async quiet(runner: GitCommandRunner, args: readonly string[]): Promise<string> {
    try {
      return (await runner.read(args)).trim();
    } catch {
      return '';
    }
  }
}
