import { type ConflictSegment, type Decision, normaliseLineBreaks, type Segment } from '../../core/conflicts/parseConflicts';
import { type CarriedDecision, ResolutionModel } from '../../core/conflicts/ResolutionModel';
import type { MergeLabels } from '../conflicts/mergeLabels';
import { STRINGS } from '../strings';
import { collapseText } from './textBlocks';
import { diffSides, type WordPart } from './wordDiff';

const text = STRINGS.conflicts.resolver;

export interface ResolverSectionsOptions {
  segments: readonly Segment[];
  labels: MergeLabels;
  /** Decisions of an earlier reading of the same file that still apply (the file was read again after it changed). */
  inherit?: readonly CarriedDecision[];
  /** Called after every change of a decision, so the header can show the progress. */
  onChange: () => void;
}

interface Card {
  el: HTMLElement;
  statusEl: HTMLElement;
  sides: { mine: HTMLElement; theirs: HTMLElement };
  buttons: Record<'mine' | 'theirs' | 'both' | 'custom', HTMLButtonElement>;
  edit: HTMLTextAreaElement;
}

/** Draws the words of one side: the stretches that differ from the other side are marked. */
function drawWords(parent: HTMLElement, parts: readonly WordPart[]): void {
  if (parts.length === 0) {
    parent.createSpan({ cls: 'mgit-conflict-card__empty', text: text.emptySide });
    return;
  }
  for (const part of parts) {
    if (part.changed) parent.createSpan({ cls: 'mgit-word mgit-word--changed', text: part.text });
    else parent.append(part.text);
  }
}

/**
 * The body of the resolver for a file with conflict sections (functional plan 10.2): the unchanged text as muted read-only
 * blocks, and a card per conflict with Mine and Theirs side by side, word-level highlights, and the buttons Keep mine,
 * Use theirs, Keep both and Edit. The decisions live in a `ResolutionModel`.
 */
export class ResolverSections {
  readonly el: HTMLElement;
  readonly model: ResolutionModel;
  private readonly cards: Card[] = [];

  constructor(
    parent: HTMLElement,
    private readonly options: ResolverSectionsOptions,
  ) {
    this.model = new ResolutionModel(options.segments);
    if (options.inherit) this.model.inherit(options.inherit);
    this.el = parent.createDiv({ cls: 'mgit-resolver__sections' });

    const lastIndex = options.segments.length - 1;
    let conflictIndex = 0;
    options.segments.forEach((segment, position) => {
      if (segment.kind === 'text') this.drawText(segment.text, { first: position === 0, last: position === lastIndex });
      else this.drawCard(segment, conflictIndex++);
    });
    for (let index = 0; index < this.cards.length; index += 1) this.update(index);
  }

  /** Settles every section the same way ("Keep mine for all", "Use theirs for all"). */
  decideAll(kind: 'mine' | 'theirs'): void {
    this.model.decideAll(kind);
    for (let index = 0; index < this.cards.length; index += 1) this.update(index);
    this.options.onChange();
  }

  // -- unchanged text --------------------------------------------------------------------------

  private drawText(content: string, place: { first: boolean; last: boolean }): void {
    const block = this.el.createDiv({ cls: 'mgit-resolver__text' });
    const collapsed = collapseText(content, place);
    if (!collapsed) {
      block.createDiv({ cls: 'mgit-resolver__lines', text: normaliseLineBreaks(content) });
      return;
    }
    if (collapsed.head !== '') block.createDiv({ cls: 'mgit-resolver__lines', text: collapsed.head });
    const hidden = block.createDiv({ cls: 'mgit-resolver__lines', text: collapsed.hidden });
    hidden.hidden = true;
    const toggle = block.createEl('button', {
      cls: 'mgit-resolver__unchanged',
      text: text.unchanged(collapsed.hiddenLines),
      attr: { type: 'button', title: text.unchangedHint, 'aria-expanded': 'false' },
    });
    toggle.addEventListener('click', () => {
      hidden.hidden = false;
      toggle.hidden = true;
    });
    if (collapsed.tail !== '') block.createDiv({ cls: 'mgit-resolver__lines', text: collapsed.tail });
  }

  // -- a conflict ------------------------------------------------------------------------------

  private drawCard(conflict: ConflictSegment, index: number): void {
    const { labels } = this.options;
    const el = this.el.createDiv({ cls: 'mgit-conflict-card', attr: { role: 'group', 'aria-label': text.section(index + 1, this.model.total) } });

    const head = el.createDiv({ cls: 'mgit-conflict-card__head' });
    head.createSpan({ cls: 'mgit-conflict-card__title', text: text.section(index + 1, this.model.total) });
    const statusEl = head.createSpan({ cls: 'mgit-conflict-card__status' });

    const columns = el.createDiv({ cls: 'mgit-conflict-card__columns' });
    const words = diffSides(conflict.mine, conflict.theirs);
    const side = (kind: 'mine' | 'theirs', heading: string, caption: string, hint: string, parts: readonly WordPart[]): HTMLElement => {
      const column = columns.createDiv({ cls: `mgit-conflict-card__side mgit-conflict-card__side--${kind}`, attr: { title: hint } });
      const title = column.createDiv({ cls: 'mgit-conflict-card__heading' });
      title.createSpan({ cls: 'mgit-conflict-card__name', text: heading });
      title.createSpan({ cls: 'mgit-conflict-card__caption', text: caption });
      drawWords(column.createDiv({ cls: 'mgit-conflict-card__text' }), parts);
      return column;
    };
    const mine = side('mine', text.mine, labels.mineName, labels.mineSide, words.mine);
    const theirs = side('theirs', text.theirs, labels.theirsName, labels.theirsSide, words.theirs);

    if (conflict.base !== undefined) {
      const details = el.createEl('details', { cls: 'mgit-conflict-card__original' });
      details.createEl('summary', { text: text.original });
      details.createDiv({ cls: 'mgit-conflict-card__text', text: normaliseLineBreaks(conflict.base), attr: { 'aria-label': text.originalLabel } });
    }

    const edit = el.createEl('textarea', {
      cls: 'mgit-conflict-card__edit',
      attr: { 'aria-label': text.editLabel, rows: '4', spellcheck: 'false' },
    });
    edit.hidden = true;
    edit.addEventListener('input', () => {
      this.model.decide(index, { kind: 'custom', text: edit.value });
      this.update(index);
      this.options.onChange();
    });

    const actions = el.createDiv({ cls: 'mgit-conflict-card__actions' });
    const button = (label: string, hint: string): HTMLButtonElement => actions.createEl('button', { text: label, attr: { type: 'button', title: hint, 'aria-pressed': 'false' } });
    const buttons = {
      mine: button(text.keepMine, labels.keepMineHint),
      theirs: button(text.useTheirs, labels.useTheirsHint),
      both: button(text.keepBoth, text.keepBothHint),
      custom: button(text.edit, text.editHint),
    };
    const decide = (decision: Decision): void => {
      this.model.decide(index, decision);
      this.update(index);
      this.options.onChange();
    };
    buttons.mine.addEventListener('click', () => {
      decide({ kind: 'mine' });
    });
    buttons.theirs.addEventListener('click', () => {
      decide({ kind: 'theirs' });
    });
    buttons.both.addEventListener('click', () => {
      decide({ kind: 'both' });
    });
    buttons.custom.addEventListener('click', () => {
      if (this.model.decisionFor(index)?.kind === 'custom') {
        edit.focus();
        return;
      }
      // The text area starts with what the user has now: the result of an earlier choice, or mine.
      edit.value = normaliseLineBreaks(this.model.resultOf(index) ?? conflict.mine);
      decide({ kind: 'custom', text: edit.value });
      edit.focus();
    });

    this.cards.push({ el, statusEl, sides: { mine, theirs }, buttons, edit });
  }

  /** Shows the decision of one card: which buttons are pressed, which side is chosen, and the text area for an edit. */
  private update(index: number): void {
    const card = this.cards[index];
    if (!card) return;
    const decision = this.model.decisionFor(index);
    const kind = decision?.kind ?? null;

    // A decision that was carried over from an earlier reading of the file brings its own text.
    if (decision?.kind === 'custom' && card.edit.value !== decision.text) card.edit.value = decision.text;
    card.statusEl.setText(kind === null ? text.undecided : text.decisions[kind]);
    card.el.toggleClass('mgit-conflict-card--decided', kind !== null);
    card.sides.mine.toggleClass('mgit-conflict-card__side--chosen', kind === 'mine' || kind === 'both');
    card.sides.theirs.toggleClass('mgit-conflict-card__side--chosen', kind === 'theirs' || kind === 'both');
    for (const [name, button] of Object.entries(card.buttons) as ['mine' | 'theirs' | 'both' | 'custom', HTMLButtonElement][]) {
      button.setAttr('aria-pressed', String(kind === name));
      button.toggleClass('mod-cta', kind === name);
    }
    card.edit.hidden = kind !== 'custom';
  }
}
