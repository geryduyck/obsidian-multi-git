/**
 * Review notes as the plugin writes and reads them, for the test vault. A note is an empty commit whose message is a subject,
 * the text the person typed (optional) and a block of two trailers. The format lives in src/core/git/reviewTrailers.ts
 * (`reviewNoteParagraphs`), the subjects in src/ui/strings.ts (`reviews.noteSubjects`): keep this file in step with them.
 *
 *   Changes requested
 *
 *   Please move the date.
 *
 *   Multi-Git-Review: changes-requested
 *   Multi-Git-Reviewer: Colin Colleague <colin.colleague@example.test>
 */

/** The first line of each kind of note. */
export const NOTE_SUBJECTS = {
  requested: 'Review requested',
  'changes-requested': 'Changes requested',
  approved: 'Approved',
};

/**
 * The `-m <paragraph>` arguments that `git commit` and `git commit-tree` take for the message of a note.
 *
 * @param {'requested' | 'changes-requested' | 'approved'} status
 * @param {string} text what the person typed, may be empty
 * @param {{ name: string, email: string }} reviewer who writes the note
 * @returns {string[]}
 */
export function reviewNoteMessageArgs(status, text, reviewer) {
  const trailers = `Multi-Git-Review: ${status}\nMulti-Git-Reviewer: ${reviewer.name} <${reviewer.email}>`;
  const paragraphs = [NOTE_SUBJECTS[status], ...(text.trim() === '' ? [] : [text.trim()]), trailers];
  return paragraphs.flatMap((paragraph) => ['-m', paragraph]);
}
