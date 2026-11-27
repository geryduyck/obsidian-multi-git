import { setIcon } from 'obsidian';

import type { GraphRefs, GraphRow } from '../../core/services/GraphService';
import { setColourDot } from '../../shared/ColourDot';
import { absoluteTime, relativeTime } from '../../shared/relativeTime';
import { STRINGS } from '../strings';
import { type ColourOfKey, drawGraphCell } from './graphSvg';

const text = STRINGS.history;

/** More chips than this are folded into one "+2". */
const MAX_CHIPS = 3;

export interface HistoryRowModel {
  index: number;
  /** How many rows the list has, or -1 while more pages can still come (the size of a list that is read in pages is not known). */
  setSize: number;
  row: GraphRow;
  selected: boolean;
  /** The row is the one that takes the Tab key. */
  tabbable: boolean;
  /** Colour of a graph line, by branch name. */
  colourOf: ColourOfKey;
  /** Colour of the chip of a local branch (null: main's neutral colour). */
  chipColour: (name: string) => string | null;
}

/** One chip, before it is drawn. */
interface Chip {
  kind: 'head' | 'local' | 'remote' | 'tag';
  label: string;
  title: string;
  current?: boolean;
}

/**
 * The refs of a commit as chips: HEAD when it is detached, the branches (the one you are on first), the remote branches and the tags.
 * A remote branch next to its local branch is kept: it says that the two are the same.
 */
export function chipsOf(refs: GraphRefs): Chip[] {
  const chips: Chip[] = [];
  if (refs.head && refs.headBranch === null) chips.push({ kind: 'head', label: text.head, title: text.headHint, current: true });
  const local = [...refs.local].sort((a, b) => Number(b === refs.headBranch) - Number(a === refs.headBranch));
  for (const name of local) chips.push({ kind: 'local', label: name, title: name === refs.headBranch ? `${text.localBranch(name)}. ${text.headHint}` : text.localBranch(name), current: name === refs.headBranch });
  for (const { remote, name } of refs.remote) {
    chips.push({ kind: 'remote', label: `${remote}/${name}`, title: text.remoteBranch(`${remote}/${name}`) });
  }
  for (const tag of refs.tags) chips.push({ kind: 'tag', label: tag, title: text.tag(tag) });
  return chips;
}

function renderChips(parent: HTMLElement, refs: GraphRefs, chipColour: (name: string) => string | null): void {
  const chips = chipsOf(refs);
  if (chips.length === 0) return;
  const holder = parent.createSpan({ cls: 'mgit-history-row__refs' });
  for (const chip of chips.slice(0, MAX_CHIPS)) {
    const el = holder.createSpan({ cls: ['mgit-ref', `mgit-ref--${chip.kind}`, chip.current ? 'mgit-ref--head' : ''].filter(Boolean), attr: { title: chip.title } });
    if (chip.current) setIcon(el.createSpan({ cls: 'mgit-ref__icon', attr: { 'aria-hidden': 'true' } }), 'map-pin');
    if (chip.kind === 'local') {
      // The colour is set on the chip: its border and its dot both take it.
      setColourDot(el, chipColour(chip.label));
      el.createSpan({ cls: 'mgit-dot mgit-ref__dot', attr: { 'aria-hidden': 'true' } });
    }
    if (chip.kind === 'tag') setIcon(el.createSpan({ cls: 'mgit-ref__icon', attr: { 'aria-hidden': 'true' } }), 'tag');
    el.createSpan({ cls: 'mgit-ref__name', text: chip.label });
  }
  const hidden = chips.slice(MAX_CHIPS);
  if (hidden.length > 0) {
    holder.createSpan({ cls: 'mgit-ref mgit-ref--more', text: text.moreRefs(hidden.length), attr: { title: hidden.map((chip) => chip.label).join(', ') } });
  }
}

/** The spoken description of a row. */
export function rowLabel(row: GraphRow, now: number = Date.now()): string {
  const { commit } = row;
  const subject = commit.review === null ? commit.subject : text.review[commit.review];
  return text.rowLabel(subject, commit.authorName || text.unknownAuthor, relativeTime(commit.at, now));
}

/**
 * Draws one row of the history (functional plan 12): the graph cell, the ref chips, the subject, the author and the date. A review
 * note shows a review icon and a short label. The row is a list option: it can take the focus, and the panel handles the clicks and keys.
 */
export function renderHistoryRow(parent: HTMLElement, model: HistoryRowModel): HTMLElement {
  const { row, index } = model;
  const { commit } = row;
  const author = commit.authorName || text.unknownAuthor;
  const el = parent.createDiv({
    cls: ['mgit-history-row', model.selected ? 'mgit-history-row--selected' : '', commit.review !== null ? 'mgit-history-row--review' : ''].filter(Boolean),
    attr: {
      role: 'option',
      tabindex: model.tabbable ? '0' : '-1',
      'aria-selected': String(model.selected),
      'aria-posinset': index + 1,
      'aria-setsize': model.setSize,
      'aria-label': rowLabel(row),
      'data-index': index,
      'data-sha': commit.sha,
      title: `${commit.subject}\n${author}, ${absoluteTime(commit.at)}\n${commit.sha}`,
    },
  });
  el.setCssProps({ '--mgit-row-index': String(index) });

  // The cell is as wide as the widest row (the stylesheet knows how many lanes that is), so that the text of every row starts at the same place.
  drawGraphCell(el.createDiv({ cls: 'mgit-history-row__graph' }), row, model.colourOf);

  const body = el.createDiv({ cls: 'mgit-history-row__body' });
  renderChips(body, commit.refs, model.chipColour);
  if (commit.review !== null) {
    const pill = body.createSpan({ cls: ['mgit-history-row__review', `mgit-history-row__review--${commit.review}`], attr: { title: text.reviewHint } });
    setIcon(pill.createSpan({ cls: 'mgit-history-row__review-icon', attr: { 'aria-hidden': 'true' } }), 'message-square');
    pill.createSpan({ text: text.review[commit.review] });
  }
  // A note made by Multi Git has the status as its subject too, which the label says already.
  const generated = Object.values(STRINGS.reviews.noteSubjects).some((subject) => subject === commit.subject);
  if (commit.review === null || !generated) body.createSpan({ cls: 'mgit-history-row__subject', text: commit.subject });

  el.createSpan({ cls: 'mgit-history-row__author', text: author });
  el.createSpan({ cls: 'mgit-history-row__date', text: relativeTime(commit.at) });
  return el;
}
