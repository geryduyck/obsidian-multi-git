import { normaliseLineBreaks } from '../../core/conflicts/parseConflicts';

/** A stretch of unchanged text between two conflicts, cut down to the lines next to the conflicts. */
export interface CollapsedText {
  /** Lines shown before the hidden part (empty for the text before the first conflict). */
  head: string;
  /** The lines that are hidden until the user asks for them. */
  hidden: string;
  hiddenLines: number;
  /** Lines shown after the hidden part (empty for the text after the last conflict). */
  tail: string;
}

/** How many lines next to a conflict stay visible. */
export const CONTEXT_LINES = 3;

/**
 * Cuts a stretch of unchanged text down to the lines next to the conflicts around it. `first` is true for the text before the
 * first conflict (only its end is shown) and `last` for the text after the last one (only its start is shown). Returns null
 * when the text is short enough to show as it is. The text comes back with `\n` line breaks.
 */
export function collapseText(text: string, place: { first: boolean; last: boolean }, keep = CONTEXT_LINES): CollapsedText | null {
  const lines = normaliseLineBreaks(text).split('\n');
  if (lines.at(-1) === '') lines.pop();
  const before = place.first ? 0 : keep;
  const after = place.last ? 0 : keep;
  // A single hidden line costs as much room as the line itself: only hide when it saves something.
  if (lines.length <= before + after + 1) return null;

  const join = (part: string[]): string => (part.length === 0 ? '' : `${part.join('\n')}\n`);
  const hiddenPart = lines.slice(before, lines.length - after);
  return {
    head: join(lines.slice(0, before)),
    hidden: join(hiddenPart),
    hiddenLines: hiddenPart.length,
    tail: join(lines.slice(lines.length - after)),
  };
}
