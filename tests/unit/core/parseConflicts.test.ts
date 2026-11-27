import { describe, expect, it } from 'vitest';

import {
  buildResolved,
  type ConflictSegment,
  conflictsOf,
  type Decision,
  detectLineBreak,
  normaliseLineBreaks,
  parseConflicts,
  type Segment,
  UndecidedConflictError,
  withLineBreak,
} from '../../../src/core/conflicts/parseConflicts';
import { ResolutionModel } from '../../../src/core/conflicts/ResolutionModel';

/** The text of a file with conflicts, built line by line. */
const lines = (...parts: string[]): string => parts.join('\n');

const ONE = lines('intro', '<<<<<<< HEAD', 'my line', '=======', 'their line', '>>>>>>> feature/x', 'outro', '');

function parsed(text: string): Segment[] {
  const segments = parseConflicts(text);
  if (segments === null) throw new Error('The text could not be parsed.');
  return segments;
}

const conflict = (segments: readonly Segment[], index = 0): ConflictSegment => {
  const found = conflictsOf(segments)[index];
  if (!found) throw new Error(`No conflict ${index}`);
  return found;
};

/** Joins the segments back into the text they came from. */
const rejoin = (segments: readonly Segment[]): string => segments.map((segment) => (segment.kind === 'text' ? segment.text : segment.raw)).join('');

describe('parseConflicts (technical plan 3.5, conflict marker parser)', () => {
  it('reads one conflict between plain text, with the two labels', () => {
    const segments = parsed(ONE);

    expect(segments).toHaveLength(3);
    expect(segments[0]).toEqual({ kind: 'text', text: 'intro\n' });
    expect(segments[1]).toMatchObject({ kind: 'conflict', mine: 'my line\n', theirs: 'their line\n', mineLabel: 'HEAD', theirsLabel: 'feature/x' });
    expect(segments[2]).toEqual({ kind: 'text', text: 'outro\n' });
    expect(conflict(segments).base).toBeUndefined();
  });

  it('reads several conflicts in one file, in order, and keeps the text between them', () => {
    const text = lines('a', '<<<<<<< HEAD', 'm1', '=======', 't1', '>>>>>>> other', 'b', 'c', '<<<<<<< HEAD', 'm2a', 'm2b', '=======', '>>>>>>> other', 'd', '');

    const segments = parsed(text);

    expect(conflictsOf(segments).map((c) => [c.mine, c.theirs])).toEqual([
      ['m1\n', 't1\n'],
      ['m2a\nm2b\n', ''],
    ]);
    expect(segments.filter((segment) => segment.kind === 'text').map((segment) => (segment as { text: string }).text)).toEqual(['a\n', 'b\nc\n', 'd\n']);
  });

  it('reads the original text of the diff3 style', () => {
    const text = lines('<<<<<<< HEAD', 'mine', '||||||| merged common ancestors', 'original', '=======', 'theirs', '>>>>>>> other', '');

    const found = conflict(parsed(text));

    expect(found).toMatchObject({ mine: 'mine\n', base: 'original\n', theirs: 'theirs\n', mineLabel: 'HEAD', theirsLabel: 'other' });
  });

  it('keeps CRLF line endings exactly and reads the labels without the carriage return', () => {
    const text = '<<<<<<< HEAD\r\nmine\r\n=======\r\ntheirs\r\n>>>>>>> other\r\nrest\r\n';

    const segments = parsed(text);

    expect(conflict(segments)).toMatchObject({ mine: 'mine\r\n', theirs: 'theirs\r\n', mineLabel: 'HEAD', theirsLabel: 'other' });
    expect(segments[1]).toEqual({ kind: 'text', text: 'rest\r\n' });
    expect(detectLineBreak(segments)).toBe('\r\n');
    expect(rejoin(segments)).toBe(text);
  });

  it('reads a conflict that starts the file and one that ends it, also without a final line break', () => {
    const text = '<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> other';

    const segments = parsed(text);

    expect(segments).toHaveLength(1);
    expect(conflict(segments)).toMatchObject({ mine: 'mine\n', theirs: 'theirs\n', theirsLabel: 'other' });
    expect(rejoin(segments)).toBe(text);
  });

  it('does not take text that only looks like a marker for one', () => {
    const text = lines(
      'Title',
      '=======',
      '<<<<<<<< eight characters',
      '>>>>>> six characters',
      '<<<<<<<no space',
      '  <<<<<<< indented',
      'a line with ======= inside',
      '',
    );

    const segments = parsed(text);

    expect(segments).toEqual([{ kind: 'text', text }]);
  });

  it('treats a separator line outside a conflict as plain text (a heading underline in Markdown)', () => {
    const text = lines('Heading', '=======', '<<<<<<< HEAD', 'mine', '=======', 'theirs', '>>>>>>> x', '');

    const segments = parsed(text);

    expect(segments[0]).toEqual({ kind: 'text', text: 'Heading\n=======\n' });
    expect(conflictsOf(segments)).toHaveLength(1);
  });

  it('keeps a second separator inside the theirs side as text of that side', () => {
    const text = lines('<<<<<<< HEAD', 'mine', '=======', 'Heading', '=======', 'more', '>>>>>>> x', '');

    expect(conflict(parsed(text)).theirs).toBe('Heading\n=======\nmore\n');
  });

  it('cannot read a conflict that never ends: it gives null so the whole file is chosen instead', () => {
    expect(parseConflicts(lines('a', '<<<<<<< HEAD', 'mine', '=======', 'theirs', ''))).toBeNull();
    expect(parseConflicts(lines('a', '<<<<<<< HEAD', 'mine', ''))).toBeNull();
  });

  it('cannot read a conflict without a separator, or one that starts again inside itself', () => {
    expect(parseConflicts(lines('<<<<<<< HEAD', 'mine', '>>>>>>> x', ''))).toBeNull();
    expect(parseConflicts(lines('<<<<<<< HEAD', 'mine', '<<<<<<< again', 'x', '=======', 'y', '>>>>>>> x', ''))).toBeNull();
  });

  it('gives a single text segment for a file without markers, and no segments for an empty file', () => {
    expect(parseConflicts('just text\nno markers\n')).toEqual([{ kind: 'text', text: 'just text\nno markers\n' }]);
    expect(parseConflicts('')).toEqual([]);
  });

  it('gives every character back: joining the segments gives the file (round trip)', () => {
    const texts = [
      ONE,
      '<<<<<<< HEAD\r\nmine\r\n=======\r\ntheirs\r\n>>>>>>> other\r\nrest\r\n',
      lines('x', '<<<<<<< HEAD', 'm', '||||||| base', 'b', '=======', 't', '>>>>>>> o', 'y', '<<<<<<< HEAD', '=======', 't2', '>>>>>>> o', ''),
      '<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> other',
      'unicode: é ü 日本語\n<<<<<<< HEAD\nä\n=======\nö\n>>>>>>> branch/ü\n',
    ];
    for (const text of texts) expect(rejoin(parsed(text))).toBe(text);
  });
});

describe('buildResolved (technical plan 3.5)', () => {
  const decide = (...kinds: Decision['kind'][]): Decision[] => kinds.map((kind) => (kind === 'custom' ? { kind, text: 'typed' } : ({ kind })));

  it('puts the chosen side in place of each conflict and keeps the plain text', () => {
    const segments = parsed(ONE);

    expect(buildResolved(segments, decide('mine'))).toBe('intro\nmy line\noutro\n');
    expect(buildResolved(segments, decide('theirs'))).toBe('intro\ntheir line\noutro\n');
  });

  it('"both" puts mine first and then theirs', () => {
    expect(buildResolved(parsed(ONE), decide('both'))).toBe('intro\nmy line\ntheir line\noutro\n');
  });

  it('uses the text the user typed, with the line breaks of the file and a line break at the end', () => {
    expect(buildResolved(parsed(ONE), [{ kind: 'custom', text: 'my own\nsecond line' }])).toBe('intro\nmy own\nsecond line\noutro\n');

    const crlf = parsed('a\r\n<<<<<<< HEAD\r\nm\r\n=======\r\nt\r\n>>>>>>> o\r\nz\r\n');
    expect(buildResolved(crlf, [{ kind: 'custom', text: 'one\ntwo' }])).toBe('a\r\none\r\ntwo\r\nz\r\n');
  });

  it('lets the user clear a section: an empty text removes it', () => {
    expect(buildResolved(parsed(ONE), [{ kind: 'custom', text: '' }])).toBe('intro\noutro\n');
  });

  it('settles several conflicts independently, in order', () => {
    const text = lines('<<<<<<< H', 'm1', '=======', 't1', '>>>>>>> o', 'mid', '<<<<<<< H', 'm2', '=======', 't2', '>>>>>>> o', '');

    expect(buildResolved(parsed(text), decide('theirs', 'both'))).toBe('t1\nmid\nm2\nt2\n');
  });

  it('keeps CRLF files in CRLF', () => {
    const text = '<<<<<<< HEAD\r\nm\r\n=======\r\nt\r\n>>>>>>> o\r\nz\r\n';

    expect(buildResolved(parsed(text), decide('both'))).toBe('m\r\nt\r\nz\r\n');
  });

  it('never leaves a marker behind, for any decision', () => {
    const text = lines('<<<<<<< H', 'm', '||||||| b', 'o', '=======', 't', '>>>>>>> o', '');

    for (const kind of ['mine', 'theirs', 'both', 'custom'] as const) {
      expect(buildResolved(parsed(text), decide(kind))).not.toMatch(/^(<{7}|={7}|>{7}|\|{7})/m);
    }
  });

  it('refuses to build while a conflict has no decision', () => {
    expect(() => buildResolved(parsed(ONE), [])).toThrow(UndecidedConflictError);
    expect(() => buildResolved(parsed(ONE), [null])).toThrow(UndecidedConflictError);
  });

  it('gives the plain text back for a file without conflicts', () => {
    expect(buildResolved(parsed('plain\n'), [])).toBe('plain\n');
  });
});

describe('line break helpers', () => {
  it('detects the line break of a file from its first one', () => {
    expect(detectLineBreak(parsed('a\r\nb\n'))).toBe('\r\n');
    expect(detectLineBreak(parsed('a\nb\r\n'))).toBe('\n');
    expect(detectLineBreak(parsed('no break'))).toBe('\n');
  });

  it('turns every line break of a text into one kind and closes the last line', () => {
    expect(withLineBreak('a\r\nb\nc', '\r\n')).toBe('a\r\nb\r\nc\r\n');
    expect(withLineBreak('', '\r\n')).toBe('');
  });

  it('compares texts without their line break style', () => {
    expect(normaliseLineBreaks('a\r\nb\rc\n')).toBe('a\nb\nc\n');
  });
});

describe('ResolutionModel (the decisions of the resolver)', () => {
  const text = lines('<<<<<<< H', 'm1', '=======', 't1', '>>>>>>> o', 'mid', '<<<<<<< H', 'm2', '=======', 't2', '>>>>>>> o', 'end', '');

  it('counts the decided sections and is complete once all are decided', () => {
    const model = new ResolutionModel(parsed(text));

    expect([model.total, model.decided, model.complete]).toEqual([2, 0, false]);
    model.decide(0, { kind: 'mine' });
    expect([model.decided, model.complete]).toEqual([1, false]);
    model.decide(1, { kind: 'both' });
    expect([model.decided, model.complete]).toEqual([2, true]);
    expect(model.build()).toBe('m1\nmid\nm2\nt2\nend\n');
  });

  it('decides all sections the same way, and a later choice changes one section only', () => {
    const model = new ResolutionModel(parsed(text));

    model.decideAll('theirs');
    expect(model.build()).toBe('t1\nmid\nt2\nend\n');
    model.decide(0, { kind: 'custom', text: 'edited' });
    expect(model.build()).toBe('edited\nmid\nt2\nend\n');
    expect(model.resultOf(1)).toBe('t2\n');
  });

  it('refuses to build before every section is decided', () => {
    const model = new ResolutionModel(parsed(text));
    model.decide(0, { kind: 'mine' });

    expect(() => model.build()).toThrow(UndecidedConflictError);
  });

  it('is complete at once for a file without sections', () => {
    const model = new ResolutionModel(parsed('nothing to decide\n'));

    expect([model.total, model.complete]).toEqual([0, true]);
    expect(model.build()).toBe('nothing to decide\n');
  });
});
