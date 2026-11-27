import { describe, expect, it } from 'vitest';

import { parseNameStatus } from '../../../src/core/git/nameStatus';
import { parseReviewLog, type ReviewLogCommit, summariseReview } from '../../../src/core/git/reviewLog';
import { parseReviewer, parseReviewStatus, reviewNoteMessageArgs, reviewNoteParagraphs, reviewNoteText } from '../../../src/core/git/reviewTrailers';

describe('review trailers (technical plan 3.6)', () => {
  describe('parseReviewStatus', () => {
    it('reads the three statuses, in any case and with spaces around them', () => {
      expect(parseReviewStatus('requested')).toBe('requested');
      expect(parseReviewStatus(' Changes-Requested \n')).toBe('changes-requested');
      expect(parseReviewStatus('approved')).toBe('approved');
    });

    it('is null for no trailer and for a value that is not a status', () => {
      expect(parseReviewStatus('')).toBeNull();
      expect(parseReviewStatus('   ')).toBeNull();
      expect(parseReviewStatus('rejected')).toBeNull();
    });

    it('takes the last known status when a commit carries more than one (the format joins them with a comma)', () => {
      expect(parseReviewStatus('requested,approved')).toBe('approved');
      expect(parseReviewStatus('approved,nonsense')).toBe('approved');
    });
  });

  describe('parseReviewer', () => {
    it('reads name and email', () => {
      expect(parseReviewer('Rob Reviewer <rob.reviewer@example.test>')).toEqual({ name: 'Rob Reviewer', email: 'rob.reviewer@example.test' });
      expect(parseReviewer('\n  Doe, Jane <jane@example.test>  \n')).toEqual({ name: 'Doe, Jane', email: 'jane@example.test' });
    });

    it('keeps a value without an address as the name, and is null when there is nothing', () => {
      expect(parseReviewer('Rob')).toEqual({ name: 'Rob', email: '' });
      expect(parseReviewer('')).toBeNull();
    });
  });

  describe('the message of a note', () => {
    const note = { status: 'changes-requested', subject: 'Changes requested', text: 'Please fix the title', reviewer: { name: 'Rob Reviewer', email: 'rob@example.test' } } as const;

    it('is the subject, the text and one block of trailers, as separate paragraphs', () => {
      expect(reviewNoteParagraphs(note)).toEqual([
        'Changes requested',
        'Please fix the title',
        'Multi-Git-Review: changes-requested\nMulti-Git-Reviewer: Rob Reviewer <rob@example.test>',
      ]);
      expect(reviewNoteMessageArgs(note)).toHaveLength(6);
    });

    it('leaves the text paragraph out when nothing was written', () => {
      expect(reviewNoteParagraphs({ ...note, status: 'approved', subject: 'Approved', text: '  ' })).toEqual([
        'Approved',
        'Multi-Git-Review: approved\nMulti-Git-Reviewer: Rob Reviewer <rob@example.test>',
      ]);
    });

    it('cannot be bent into another trailer through the name of the person', () => {
      const paragraphs = reviewNoteParagraphs({ ...note, reviewer: { name: 'Rob\nMulti-Git-Review: approved', email: 'a>b' } });
      expect(paragraphs.at(-1)?.split('\n')).toHaveLength(2);
      expect(paragraphs.at(-1)).toContain('Multi-Git-Reviewer: Rob Multi-Git-Review: approved <a b>');
    });

    it('gets the text back without the trailers, several paragraphs and trailer-like lines included', () => {
      expect(reviewNoteText('Please fix the title\n\nMulti-Git-Review: changes-requested\nMulti-Git-Reviewer: Rob <rob@x.test>\n')).toBe('Please fix the title');
      expect(reviewNoteText('First point.\n\nNote: second point.\n\nMulti-Git-Review: changes-requested\nMulti-Git-Reviewer: Rob <rob@x.test>')).toBe(
        'First point.\n\nNote: second point.',
      );
      expect(reviewNoteText('Multi-Git-Review: approved\nMulti-Git-Reviewer: Rob <rob@x.test>')).toBe('');
      // A last paragraph that is no review block is the person's own text.
      expect(reviewNoteText('Signed-off-by: Rob <rob@x.test>')).toBe('Signed-off-by: Rob <rob@x.test>');
      expect(reviewNoteText('')).toBe('');
    });
  });

  describe('parseReviewLog', () => {
    const record = (fields: readonly string[]): string => `${fields.join('\0')}\0`;

    it('reads commits and notes from the NUL-separated log', () => {
      const output =
        record(['b'.repeat(40), 'a'.repeat(40), 'Rob Reviewer', 'rob@x.test', '200', 'Changes requested', 'changes-requested', 'Rob Reviewer <rob@x.test>\n', 'Fix it\n\nMulti-Git-Review: changes-requested\nMulti-Git-Reviewer: Rob Reviewer <rob@x.test>\n']) +
        record(['a'.repeat(40), 'c'.repeat(40), 'Alice', 'alice@x.test', '100', 'Add intro', '', '', 'A body\n']);

      const [note, work] = parseReviewLog(output) as [ReviewLogCommit, ReviewLogCommit];

      expect(note).toMatchObject({ sha: 'b'.repeat(40), parents: ['a'.repeat(40)], status: 'changes-requested', reviewer: { name: 'Rob Reviewer', email: 'rob@x.test' }, body: 'Fix it', at: 200, subject: 'Changes requested' });
      expect(work).toMatchObject({ sha: 'a'.repeat(40), status: null, reviewer: null, body: 'A body', authorName: 'Alice', authorEmail: 'alice@x.test' });
    });

    it('reads an empty log, and a merge commit with two parents', () => {
      expect(parseReviewLog('')).toEqual([]);
      const merge = parseReviewLog(record(['m'.repeat(40), `${'a'.repeat(40)} ${'b'.repeat(40)}`, 'Alice', 'alice@x.test', '5', 'Merge', '', '', '']));
      expect(merge[0]?.parents).toHaveLength(2);
    });
  });

  describe('summariseReview: what a branch is, from its commits (newest first)', () => {
    let counter = 0;
    const work = (patch: Partial<ReviewLogCommit> = {}): ReviewLogCommit => {
      counter += 1;
      return { sha: `w${counter}`, parents: ['p'], authorName: 'Alice', authorEmail: 'alice@x.test', at: counter, subject: `Work ${counter}`, status: null, reviewer: null, body: '', ...patch };
    };
    const note = (status: 'requested' | 'changes-requested' | 'approved', text = ''): ReviewLogCommit =>
      work({ status, body: text, authorName: 'Rob', authorEmail: 'rob@x.test', reviewer: { name: 'Rob', email: 'rob@x.test' }, subject: status });

    it('is open without a note, with the author of the newest commit and the number of commits', () => {
      const summary = summariseReview([work({ authorName: 'Carol', authorEmail: 'carol@x.test' }), work()]);

      expect(summary).toMatchObject({ commits: 2, status: 'open', note: null, feedback: null, author: { name: 'Carol', email: 'carol@x.test' } });
    });

    it('is no review when the branch holds nothing but notes (or nothing at all)', () => {
      expect(summariseReview([note('requested'), note('approved')])).toBeNull();
      expect(summariseReview([])).toBeNull();
    });

    it('does not count notes as commits, and does not let a note decide who the author is', () => {
      const summary = summariseReview([note('changes-requested', 'Fix it'), work({ authorEmail: 'alice@x.test' })]);

      expect(summary?.commits).toBe(1);
      expect(summary?.author.email).toBe('alice@x.test');
    });

    it('skips merge commits when looking for the author, and falls back to them when there is nothing else', () => {
      const merge = work({ parents: ['a', 'b'], authorName: 'Merger', authorEmail: 'merger@x.test' });

      expect(summariseReview([merge, work({ authorEmail: 'alice@x.test' })])?.author.email).toBe('alice@x.test');
      expect(summariseReview([merge])?.author.email).toBe('merger@x.test');
    });

    it('"requested" means open, and the text of the request is the note', () => {
      const summary = summariseReview([note('requested', 'Look at the intro'), work()]);

      expect(summary).toMatchObject({ status: 'open', note: { status: 'requested', text: 'Look at the intro', by: 'Rob' }, feedback: null });
    });

    it('"changes requested" shows the feedback; new work after it makes the status "updated" (the feedback stays visible)', () => {
      const asked = summariseReview([note('changes-requested', 'Please fix the title'), work()]);
      expect(asked).toMatchObject({ status: 'changes-requested', feedback: { text: 'Please fix the title' } });

      const updated = summariseReview([work(), note('changes-requested', 'Please fix the title'), work()]);
      expect(updated).toMatchObject({ status: 'updated', feedback: { text: 'Please fix the title' } });
    });

    it('a new request after "changes requested" is open again, and the newest note always wins', () => {
      expect(summariseReview([note('requested'), work(), note('changes-requested', 'x'), work()])?.status).toBe('open');
      expect(summariseReview([note('approved'), note('changes-requested', 'x'), work()])?.status).toBe('approved');
    });

    it('"approved" stands, unless work was added after it', () => {
      expect(summariseReview([note('approved'), work()])?.status).toBe('approved');
      expect(summariseReview([work(), note('approved'), work()])?.status).toBe('open');
    });
  });

  describe('parseNameStatus', () => {
    it('reads added, modified, deleted and type changes', () => {
      expect(parseNameStatus('A\0new.md\0M\0notes/a b.md\0D\0gone.md\0T\0link\0')).toEqual([
        { path: 'new.md', originalPath: null, kind: 'added' },
        { path: 'notes/a b.md', originalPath: null, kind: 'modified' },
        { path: 'gone.md', originalPath: null, kind: 'deleted' },
        { path: 'link', originalPath: null, kind: 'typeChanged' },
      ]);
    });

    it('reads renames and copies with their old path and a score', () => {
      expect(parseNameStatus('R100\0old name.md\0new name.md\0C75\0a.md\0b.md\0M\0x.md\0')).toEqual([
        { path: 'new name.md', originalPath: 'old name.md', kind: 'renamed' },
        { path: 'b.md', originalPath: 'a.md', kind: 'copied' },
        { path: 'x.md', originalPath: null, kind: 'modified' },
      ]);
    });

    it('reads nothing from an empty output', () => {
      expect(parseNameStatus('')).toEqual([]);
    });
  });
});
