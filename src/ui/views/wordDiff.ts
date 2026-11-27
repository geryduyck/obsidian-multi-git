import { diffWordsWithSpace } from 'diff';

import { normaliseLineBreaks } from '../../core/conflicts/parseConflicts';

/** A stretch of text, and whether it differs from the other side. */
export interface WordPart {
  text: string;
  changed: boolean;
}

/** Longer texts than this are shown without word highlighting: finding the differences would take noticeably long. */
const MAX_DIFF_LENGTH = 20_000;

/** The word diff is given up after this long, and the texts are shown plain. */
const DIFF_TIMEOUT_MS = 300;

/**
 * The two sides of a conflict as stretches of words, with what differs marked (technical plan 4.3). The comparison is made
 * on text whose line breaks are all `\n`, so a file that only differs in `\r\n` against `\n` shows no false differences,
 * and the texts that come back have `\n` line breaks.
 */
export function diffSides(mine: string, theirs: string): { mine: WordPart[]; theirs: WordPart[] } {
  const a = normaliseLineBreaks(mine);
  const b = normaliseLineBreaks(theirs);
  // Without a word diff a side is plain, except when the other side is empty: then everything on this side is new (or gone).
  const plain = {
    mine: a === '' ? [] : [{ text: a, changed: a !== b && b === '' }],
    theirs: b === '' ? [] : [{ text: b, changed: a !== b && a === '' }],
  };
  if (a === b || a === '' || b === '' || a.length + b.length > MAX_DIFF_LENGTH) return plain;

  const changes = diffWordsWithSpace(a, b, { timeout: DIFF_TIMEOUT_MS });
  if (!changes) return plain;

  const result: { mine: WordPart[]; theirs: WordPart[] } = { mine: [], theirs: [] };
  for (const change of changes) {
    if (!change.added) result.mine.push({ text: change.value, changed: change.removed });
    if (!change.removed) result.theirs.push({ text: change.value, changed: change.added });
  }
  return result;
}
