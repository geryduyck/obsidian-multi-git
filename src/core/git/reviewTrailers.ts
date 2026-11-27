/**
 * Review notes (functional plan 11.1, technical plan 3.6): an empty commit on the review branch whose message ends with a small
 * block of trailers. Everything here is pure, so the history graph (M8) can recognise the same commits:
 *
 *   Changes requested            <- subject
 *
 *   Please fix the title         <- what the person wrote (optional)
 *
 *   Multi-Git-Review: changes-requested
 *   Multi-Git-Reviewer: Rob Reviewer <rob@example.test>
 */

/** What a review note says: a review was asked for, changes were asked for, or the work was approved. */
export const REVIEW_STATUSES = ['requested', 'changes-requested', 'approved'] as const;

export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

/** The trailer that makes a commit a review note. Its value is the status. */
export const REVIEW_TRAILER = 'Multi-Git-Review';

/** The trailer with the person who wrote the note: `Name <email>`. */
export const REVIEWER_TRAILER = 'Multi-Git-Reviewer';

/**
 * `git log --format` placeholders that print the two trailers. The first one joins several values with a comma (a commit with
 * more than one trailer is unusual, and the last one wins), the second one prints the first line only.
 */
export const REVIEW_TRAILER_FORMAT = `%(trailers:key=${REVIEW_TRAILER},valueonly,separator=%x2C)`;
export const REVIEWER_TRAILER_FORMAT = `%(trailers:key=${REVIEWER_TRAILER},valueonly)`;

/** A person as git knows them. */
export interface ReviewPerson {
  name: string;
  email: string;
}

/** Reads what `REVIEW_TRAILER_FORMAT` printed. Null when the commit is no review note (or the value is not a known status). */
export function parseReviewStatus(value: string): ReviewStatus | null {
  const parts = value
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part !== '');
  for (let index = parts.length - 1; index >= 0; index--) {
    const part = parts[index];
    const status = REVIEW_STATUSES.find((known) => known === part);
    if (status) return status;
  }
  return null;
}

/** Reads what `REVIEWER_TRAILER_FORMAT` printed (`Rob Reviewer <rob@example.test>`). Null when there is none. */
export function parseReviewer(value: string): ReviewPerson | null {
  const line = value.split(/\r?\n/).find((entry) => entry.trim() !== '')?.trim() ?? '';
  if (line === '') return null;
  const match = /^(.*?)\s*<([^<>]*)>$/.exec(line);
  if (!match) return { name: line, email: '' };
  return { name: (match[1] ?? '').trim(), email: (match[2] ?? '').trim() };
}

/** A name or an email for a trailer: no line breaks and no angle brackets, which would break the block. */
function cleanTrailerValue(value: string): string {
  return value.replace(/[\r\n<>]+/g, ' ').trim();
}

/** What to write in a review note. */
export interface ReviewNoteContent {
  status: ReviewStatus;
  /** The first line of the commit ("Changes requested"). Comes from the strings file, so the core stays free of wording. */
  subject: string;
  /** What the person typed. Empty when they wrote nothing. */
  text: string;
  reviewer: ReviewPerson;
}

/** The paragraphs of the commit message of a note, one per `-m` of `git commit-tree`: subject, text (when there is one), trailers. */
export function reviewNoteParagraphs(note: ReviewNoteContent): string[] {
  const subject = note.subject.replace(/[\r\n]+/g, ' ').trim();
  const text = note.text.replace(/\r\n?/g, '\n').trim();
  const reviewer = `${cleanTrailerValue(note.reviewer.name)} <${cleanTrailerValue(note.reviewer.email)}>`;
  const trailers = `${REVIEW_TRAILER}: ${note.status}\n${REVIEWER_TRAILER}: ${reviewer}`;
  return [subject, ...(text === '' ? [] : [text]), trailers];
}

/** The arguments `git commit-tree` takes for the message of a note. */
export function reviewNoteMessageArgs(note: ReviewNoteContent): string[] {
  return reviewNoteParagraphs(note).flatMap((paragraph) => ['-m', paragraph]);
}

const TRAILER_LINE = /^[A-Za-z][A-Za-z0-9-]*:(?:\s|$)/;

/**
 * What the person wrote in a note: the body of the commit without the block of trailers at its end. Anything else in the body
 * (several paragraphs of feedback, lines that look like trailers) stays as it was typed.
 */
export function reviewNoteText(body: string): string {
  const paragraphs = body
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n[ \t]*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph !== '');
  const last = paragraphs.at(-1);
  if (last !== undefined) {
    const lines = last.split('\n');
    if (lines.every((line) => TRAILER_LINE.test(line)) && lines.some((line) => line.startsWith(`${REVIEW_TRAILER}:`))) paragraphs.pop();
  }
  return paragraphs.join('\n\n');
}
