import { describe, expect, it } from 'vitest';

import { collapseText } from '../../../src/ui/views/textBlocks';
import { diffSides } from '../../../src/ui/views/wordDiff';

const changed = (parts: readonly { text: string; changed: boolean }[]): string[] => parts.filter((part) => part.changed).map((part) => part.text.trim());

describe('diffSides (word-level highlighting of a conflict card)', () => {
  it('marks the words that differ on each side and nothing else', () => {
    const { mine, theirs } = diffSides('The quick brown fox\n', 'The quick red fox\n');

    expect(changed(mine)).toEqual(['brown']);
    expect(changed(theirs)).toEqual(['red']);
    expect(mine.map((part) => part.text).join('')).toBe('The quick brown fox\n');
    expect(theirs.map((part) => part.text).join('')).toBe('The quick red fox\n');
  });

  it('shows no difference when two sides only differ in their line endings (CRLF against LF)', () => {
    const { mine, theirs } = diffSides('one\r\ntwo\r\nthree\r\n', 'one\ntwo\nthree\n');

    expect(changed(mine)).toEqual([]);
    expect(changed(theirs)).toEqual([]);
    expect(mine.map((part) => part.text).join('')).toBe('one\ntwo\nthree\n');
  });

  it('marks only the real change in a text with mixed line endings', () => {
    const { mine, theirs } = diffSides('a\r\nb\r\nc\r\n', 'a\nB\nc\n');

    expect(changed(mine)).toEqual(['b']);
    expect(changed(theirs)).toEqual(['B']);
  });

  it('marks the whole side that has text when the other side is empty', () => {
    const { mine, theirs } = diffSides('', 'new text\n');

    expect(mine).toEqual([]);
    expect(theirs).toEqual([{ text: 'new text\n', changed: true }]);
  });

  it('gives identical sides without any mark', () => {
    const { mine, theirs } = diffSides('same\n', 'same\n');

    expect([...mine, ...theirs].some((part) => part.changed)).toBe(false);
  });

  it('shows very long texts without word marks (the comparison would take too long)', () => {
    const long = 'word '.repeat(6_000);

    const { mine, theirs } = diffSides(`${long}A`, `${long}B`);

    expect([...mine, ...theirs].some((part) => part.changed)).toBe(false);
  });
});

describe('collapseText (the unchanged text between conflicts)', () => {
  const text = (count: number): string => `${Array.from({ length: count }, (_, i) => `line ${i + 1}`).join('\n')}\n`;

  it('shows a short text as it is', () => {
    expect(collapseText(text(5), { first: false, last: false })).toBeNull();
  });

  it('keeps the lines next to a conflict on both sides of a long text in the middle', () => {
    const collapsed = collapseText(text(20), { first: false, last: false });

    expect(collapsed?.head).toBe('line 1\nline 2\nline 3\n');
    expect(collapsed?.tail).toBe('line 18\nline 19\nline 20\n');
    expect(collapsed?.hiddenLines).toBe(14);
    expect(`${collapsed?.head}${collapsed?.hidden}${collapsed?.tail}`).toBe(text(20));
  });

  it('keeps only the end of the text before the first conflict and only the start of the text after the last one', () => {
    expect(collapseText(text(20), { first: true, last: false })?.head).toBe('');
    expect(collapseText(text(20), { first: true, last: false })?.tail).toBe('line 18\nline 19\nline 20\n');
    expect(collapseText(text(20), { first: false, last: true })?.tail).toBe('');
    expect(collapseText(text(20), { first: false, last: true })?.head).toBe('line 1\nline 2\nline 3\n');
  });
});
