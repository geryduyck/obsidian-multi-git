import type { ChangeKind } from '../../core/repo/types';
import { IconButton } from '../../shared/IconButton';

/** The status letter and its colour class, by what happened to the file (functional plan 6.1). */
export type RowTone = 'added' | 'modified' | 'deleted' | 'renamed' | 'conflict';

export interface RowAction {
  /** Lucide icon id. */
  icon: string;
  label: string;
  hint: string;
  /** Names the action for the focus restore after the list is drawn again. */
  id: string;
  /** Switched off while another operation runs. */
  disabled: boolean;
  onClick: () => void;
}

export interface RowModel {
  /** Unique within the list, to keep the keyboard focus on the same row after a refresh. */
  key: string;
  path: string;
  name: string;
  /** Muted folder path after the name (flat list). Empty in the tree. */
  dir: string;
  letter: string;
  tone: RowTone;
  /** What happened, in words ("Modified"): the letter alone says nothing to a screen reader. */
  toneLabel: string;
  tooltip: string;
  /** Tree level: indents the row. */
  depth: number;
  /** Label of the main button, which opens the diff or the file. */
  openLabel: string;
  actions: readonly RowAction[];
  onOpen: () => void;
}

export const KIND_LETTER: Readonly<Record<ChangeKind, string>> = {
  added: 'A',
  modified: 'M',
  deleted: 'D',
  renamed: 'R',
  copied: 'A',
  typeChanged: 'M',
  untracked: 'A',
};

export const KIND_TONE: Readonly<Record<ChangeKind, RowTone>> = {
  added: 'added',
  modified: 'modified',
  deleted: 'deleted',
  renamed: 'renamed',
  copied: 'added',
  typeChanged: 'modified',
  untracked: 'added',
};

/**
 * Draws one file row: a main button (status letter, file name, muted folder) and, next to it, the
 * action buttons that show on hover and on keyboard focus. Every control is a native button.
 */
export function renderFileRow(parent: HTMLElement, model: RowModel): HTMLElement {
  const row = parent.createDiv({ cls: 'mgit-file', attr: { role: 'listitem' } });
  row.setCssProps({ '--mgit-depth': String(model.depth) });

  const main = row.createEl('button', {
    cls: 'mgit-file__main',
    attr: { type: 'button', title: model.tooltip, 'aria-label': `${model.openLabel} (${model.toneLabel})`, 'data-mgit-focus': `${model.key}|open` },
  });
  main.createSpan({
    cls: `mgit-file__status mgit-file__status--${model.tone}`,
    text: model.letter,
    attr: { role: 'img', 'aria-label': model.toneLabel, title: model.toneLabel },
  });
  main.createSpan({ cls: 'mgit-file__name', text: model.name });
  if (model.dir !== '') main.createSpan({ cls: 'mgit-file__dir', text: model.dir });
  main.addEventListener('click', model.onOpen);

  const actions = row.createDiv({ cls: 'mgit-file__actions' });
  for (const action of model.actions) {
    const button = new IconButton(actions, { icon: action.icon, label: action.label, hint: action.hint, onClick: action.onClick });
    button.setDisabled(action.disabled);
    button.el.setAttr('data-mgit-focus', `${model.key}|${action.id}`);
    button.el.setAttr('aria-label', `${action.label}: ${model.path}`);
    button.el.setAttr('title', action.hint);
  }
  return row;
}
