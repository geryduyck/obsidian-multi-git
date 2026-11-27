import { parseReviewer, parseReviewStatus, REVIEW_TRAILER_FORMAT, REVIEWER_TRAILER_FORMAT, reviewNoteText,type ReviewPerson, type ReviewStatus } from './reviewTrailers';

/** One commit of a review branch, as `REVIEW_LOG_FORMAT` prints it. */
export interface ReviewLogCommit {
  sha: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  /** Seconds since 1970. */
  at: number;
  subject: string;
  /** Set when the commit is a review note. */
  status: ReviewStatus | null;
  /** The person who wrote the note (its `Multi-Git-Reviewer` trailer). Null for ordinary commits. */
  reviewer: ReviewPerson | null;
  body: string;
}

/** Fields per commit in the output of `reviewLogArgs`, separated by NUL (and `-z` ends each commit with a NUL too). */
const FIELDS = 9;

const REVIEW_LOG_FORMAT = ['%H', '%P', '%an', '%ae', '%at', '%s', REVIEW_TRAILER_FORMAT, REVIEWER_TRAILER_FORMAT, '%b'].join('%x00');

/**
 * The commits of a range, newest first and never before their parents (`--topo-order`, because commits made in the same second
 * would otherwise come in any order), with who made them and the review trailers.
 */
export function reviewLogArgs(range: string): string[] {
  return ['log', '-z', '--topo-order', `--format=${REVIEW_LOG_FORMAT}`, range];
}

/**
 * The arguments that read ONE commit with the same fields as `reviewLogArgs` (the History tab shows it in its details). `rev` is
 * a commit id; the trailing `--` makes sure that a name is never read as a file.
 */
export function commitLogArgs(rev: string): string[] {
  return ['log', '-1', '-z', '--no-show-signature', `--format=${REVIEW_LOG_FORMAT}`, rev, '--'];
}

/** Reads the output of `reviewLogArgs`. */
export function parseReviewLog(output: string): ReviewLogCommit[] {
  const tokens = output.split('\0');
  const commits: ReviewLogCommit[] = [];
  for (let index = 0; index + FIELDS <= tokens.length; index += FIELDS) {
    const [sha = '', parents = '', authorName = '', authorEmail = '', at = '', subject = '', trailer = '', reviewer = '', body = ''] = tokens.slice(index, index + FIELDS);
    const id = sha.trim();
    if (id === '') continue;
    const status = parseReviewStatus(trailer);
    commits.push({
      sha: id,
      parents: parents.split(' ').filter((parent) => parent !== ''),
      authorName,
      authorEmail,
      at: Number.parseInt(at, 10) || 0,
      subject,
      status,
      reviewer: status === null ? null : parseReviewer(reviewer),
      body: status === null ? body.trim() : reviewNoteText(body),
    });
  }
  return commits;
}

/** What the card of a review needs to know about a branch, worked out from its commits. */
export type ReviewBranchStatus = 'open' | 'changes-requested' | 'updated' | 'approved';

export interface ReviewNote {
  sha: string;
  status: ReviewStatus;
  /** What the person wrote (feedback, or what the reviewer should look at). Empty when nothing. */
  text: string;
  /** Who wrote it. */
  by: string;
  /** Seconds since 1970. */
  at: number;
}

export interface ReviewSummary {
  /** Commits on the branch that are not review notes. */
  commits: number;
  author: ReviewPerson;
  status: ReviewBranchStatus;
  /** The newest review note, or null. */
  note: ReviewNote | null;
  /** The feedback of the newest note when it asks for changes (the status is "Changes requested" or "Updated"), otherwise null. */
  feedback: ReviewNote | null;
}

export function reviewNoteOf(commit: ReviewLogCommit): ReviewNote | null {
  if (commit.status === null) return null;
  return { sha: commit.sha, status: commit.status, text: commit.body, by: commit.reviewer?.name || commit.authorName, at: commit.at };
}

/**
 * Works out what a review branch is from the commits that are on it and not in main (newest first):
 *
 *   - the work is every commit that is no review note; a branch with no work is no review (null)
 *   - the author is the newest work commit that is no merge (merging main into the branch does not make you its author)
 *   - the newest note wins: "requested" means open, "changes requested" turns into "updated" once newer work follows it, and
 *     "approved" stands (work that follows an approval is not covered by it, so the branch is open again)
 */
export function summariseReview(commits: readonly ReviewLogCommit[]): ReviewSummary | null {
  const work = commits.filter((commit) => commit.status === null);
  const authored = work.find((commit) => commit.parents.length <= 1) ?? work[0];
  if (!authored) return null;

  const newest = commits.find((commit) => commit.status !== null);
  const note = newest ? reviewNoteOf(newest) : null;
  let status: ReviewBranchStatus = 'open';
  if (newest && note) {
    const newerWork = commits.slice(0, commits.indexOf(newest)).some((commit) => commit.status === null);
    if (note.status === 'changes-requested') status = newerWork ? 'updated' : 'changes-requested';
    else if (note.status === 'approved') status = newerWork ? 'open' : 'approved';
  }

  return {
    commits: work.length,
    author: { name: authored.authorName, email: authored.authorEmail },
    status,
    note,
    feedback: note?.status === 'changes-requested' ? note : null,
  };
}
