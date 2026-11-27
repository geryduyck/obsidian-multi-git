import { type Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';

/**
 * The look of the diff editors: Obsidian's own colours and fonts (CSS variables only), so the view
 * follows the user's theme in light and dark. The classes are the ones `@codemirror/merge` puts on
 * changed lines and text: `cm-merge-a` is the left side (old), `cm-merge-b` the right side (new).
 */
export const diffTheme: Extension = EditorView.theme({
  '&': {
    backgroundColor: 'var(--background-primary)',
    color: 'var(--text-normal)',
    fontSize: 'var(--font-text-size)',
  },
  '.cm-scroller': {
    fontFamily: 'var(--font-monospace)',
    lineHeight: 'var(--line-height-normal)',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--background-secondary)',
    color: 'var(--text-faint)',
    border: 'none',
  },
  '.cm-content': {
    caretColor: 'transparent',
  },
  '&.cm-merge-a .cm-changedLine, .cm-deletedChunk': {
    backgroundColor: 'color-mix(in srgb, var(--color-red) 14%, transparent)',
  },
  '&.cm-merge-b .cm-changedLine, .cm-inlineChangedLine': {
    backgroundColor: 'color-mix(in srgb, var(--color-green) 14%, transparent)',
  },
  '&.cm-merge-a .cm-changedText, .cm-deletedChunk .cm-deletedText': {
    background: 'color-mix(in srgb, var(--color-red) 32%, transparent)',
  },
  '&.cm-merge-b .cm-changedText': {
    background: 'color-mix(in srgb, var(--color-green) 32%, transparent)',
  },
  '&.cm-merge-a .cm-changedLineGutter, .cm-deletedLineGutter': {
    background: 'var(--color-red)',
  },
  '&.cm-merge-b .cm-changedLineGutter': {
    background: 'var(--color-green)',
  },
  '.cm-collapsedLines': {
    backgroundColor: 'var(--background-secondary)',
    color: 'var(--text-muted)',
    cursor: 'pointer',
  },
});
