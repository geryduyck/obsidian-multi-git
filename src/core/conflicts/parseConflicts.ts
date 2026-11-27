/**
 * Reading and rebuilding the text of a conflicted file (technical plan 3.5, "Conflict marker parser").
 * Pure functions: no git, no files, no DOM.
 *
 * Git writes a conflict between two markers:
 *
 *   <<<<<<< label     (start: the label names the "mine" side)
 *   ...               (mine)
 *   ||||||| label     (optional, only with the diff3 style: the common original)
 *   ...               (original)
 *   =======
 *   ...               (theirs)
 *   >>>>>>> label     (end: the label names the "theirs" side)
 *
 * Line endings are never changed: every piece of text keeps the line breaks it had.
 */

/** Text outside the conflicts. */
export interface TextSegment {
  kind: 'text';
  text: string;
}

/** One conflict. `mine`, `base` and `theirs` hold whole lines, line breaks included. */
export interface ConflictSegment {
  kind: 'conflict';
  mine: string;
  /** The common original, only present when git wrote it (the diff3 style). */
  base?: string;
  theirs: string;
  /** The text after the start marker (`HEAD`, a branch name), without the line break. */
  mineLabel: string;
  /** The text after the end marker. */
  theirsLabel: string;
  /** The whole block exactly as it stood in the file, markers included. Joining all segments gives the file back. */
  raw: string;
}

export type Segment = TextSegment | ConflictSegment;

/** How the user settled one conflict. `custom` carries the text the user typed. */
export type Decision = { kind: 'mine' } | { kind: 'theirs' } | { kind: 'both' } | { kind: 'custom'; text: string };

/** A conflict has no decision yet, so the file cannot be built. */
export class UndecidedConflictError extends Error {
  constructor(readonly index: number) {
    super(`Conflict ${index + 1} has no decision yet.`);
    this.name = 'UndecidedConflictError';
  }
}

const START = /^<{7}(?: (.*))?$/;
const BASE = /^\|{7}(?: (.*))?$/;
const SEPARATOR = /^={7}$/;
const END = /^>{7}(?: (.*))?$/;

/** The line without its line break (`\n` or `\r\n`). */
function withoutBreak(line: string): string {
  if (line.endsWith('\r\n')) return line.slice(0, -2);
  return line.endsWith('\n') ? line.slice(0, -1) : line;
}

/**
 * Splits a file into plain text and conflicts. Returns null when the markers cannot be read: a conflict that never ends,
 * one without a separator, or a new start marker inside a conflict. The caller then offers whole-file choices instead.
 * A file without markers comes back as a single text segment (and an empty file as no segments).
 */
export function parseConflicts(text: string): Segment[] | null {
  const segments: Segment[] = [];
  let plain = '';
  let state: 'text' | 'mine' | 'base' | 'theirs' = 'text';
  let mine = '';
  let base: string | undefined;
  let theirs = '';
  let mineLabel = '';
  let raw = '';

  let position = 0;
  while (position < text.length) {
    const newline = text.indexOf('\n', position);
    const end = newline === -1 ? text.length : newline + 1;
    const line = text.slice(position, end);
    position = end;
    const content = withoutBreak(line);

    if (state === 'text') {
      const start = START.exec(content);
      if (!start) {
        plain += line;
        continue;
      }
      if (plain !== '') segments.push({ kind: 'text', text: plain });
      plain = '';
      state = 'mine';
      mine = '';
      base = undefined;
      theirs = '';
      mineLabel = start[1] ?? '';
      raw = line;
      continue;
    }

    raw += line;
    if (START.test(content)) return null;

    if (state === 'mine') {
      if (SEPARATOR.test(content)) state = 'theirs';
      else if (BASE.test(content)) {
        state = 'base';
        base = '';
      } else if (END.test(content)) return null;
      else mine += line;
    } else if (state === 'base') {
      if (SEPARATOR.test(content)) state = 'theirs';
      else if (END.test(content)) return null;
      else base = (base ?? '') + line;
    } else if (END.test(content)) {
      const conflict: ConflictSegment = { kind: 'conflict', mine, theirs, mineLabel, theirsLabel: END.exec(content)?.[1] ?? '', raw };
      if (base !== undefined) conflict.base = base;
      segments.push(conflict);
      state = 'text';
    } else {
      theirs += line;
    }
  }

  if (state !== 'text') return null;
  if (plain !== '') segments.push({ kind: 'text', text: plain });
  return segments;
}

/** The conflicts of a list of segments, in order. */
export function conflictsOf(segments: readonly Segment[]): ConflictSegment[] {
  return segments.filter((segment): segment is ConflictSegment => segment.kind === 'conflict');
}

/** The line break the file uses: `\r\n` when the first line break it has is one, otherwise `\n`. */
export function detectLineBreak(segments: readonly Segment[]): '\n' | '\r\n' {
  for (const segment of segments) {
    const parts = segment.kind === 'text' ? [segment.text] : [segment.mine, segment.theirs, segment.base ?? ''];
    for (const part of parts) {
      const index = part.indexOf('\n');
      if (index >= 0) return index > 0 && part[index - 1] === '\r' ? '\r\n' : '\n';
    }
  }
  return '\n';
}

/** Makes every line break of `text` the given one, and makes sure a non-empty text ends with one. */
export function withLineBreak(text: string, lineBreak: '\n' | '\r\n'): string {
  const unified = text.replace(/\r\n|\r|\n/g, lineBreak);
  return unified === '' || unified.endsWith(lineBreak) ? unified : unified + lineBreak;
}

/** `\r\n` and `\r` become `\n`, so two versions that only differ in their line breaks compare equal. */
export function normaliseLineBreaks(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}

/** Makes sure the lines of one side end with a line break, so the text that follows starts on a new line. */
function closed(text: string, lineBreak: '\n' | '\r\n'): string {
  return text === '' || text.endsWith('\n') ? text : text + lineBreak;
}

/** The text a decision gives for one conflict. */
export function resolveConflict(conflict: ConflictSegment, decision: Decision, lineBreak: '\n' | '\r\n' = '\n'): string {
  switch (decision.kind) {
    case 'mine':
      return conflict.mine;
    case 'theirs':
      return conflict.theirs;
    case 'both':
      return closed(conflict.mine, lineBreak) + conflict.theirs;
    case 'custom':
      return withLineBreak(decision.text, lineBreak);
  }
}

/**
 * The file as it reads once every conflict is settled: plain text stays, each conflict is replaced by what its decision says.
 * `decisions[i]` belongs to the i-th conflict. A missing decision throws `UndecidedConflictError`.
 */
export function buildResolved(segments: readonly Segment[], decisions: readonly (Decision | null | undefined)[]): string {
  const lineBreak = detectLineBreak(segments);
  let index = 0;
  let result = '';
  for (const segment of segments) {
    if (segment.kind === 'text') {
      result += segment.text;
      continue;
    }
    const decision = decisions[index];
    if (!decision) throw new UndecidedConflictError(index);
    result += resolveConflict(segment, decision, lineBreak);
    index += 1;
  }
  return result;
}
