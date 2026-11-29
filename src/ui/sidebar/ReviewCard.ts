import { setIcon } from 'obsidian';

import type { FileChange, RemoteBranch } from '../../core/repo/types';
import type { ReviewBranch, ReviewDetails, ReviewEntry } from '../../core/services/ReviewService';
import { createColourDot } from '../../shared/ColourDot';
import { absoluteTime, relativeTime } from '../../shared/relativeTime';
import { STRINGS } from '../strings';
import { splitPath } from './changeTree';
import { reviewDiffRequest } from './diffRequests';
import { KIND_LETTER, KIND_TONE, renderFileRow, type RowAction } from './FileRow';
import type { SidebarHost } from './SidebarHost';

/** What a card needs from the host. */
export type ReviewCardHost = Pick<SidebarHost, 'reviews' | 'branchActions' | 'openDiff' | 'openFile' | 'store' | 'notify'>;

export interface ReviewCardOptions {
  repoId: string;
  branch: ReviewBranch;
  main: string;
  remote: string;
  /** The colour of the branch, or null for the neutral one. */
  colour: string | null;
  /** The card starts with its details open. */
  expanded: boolean;
  /** What was read for "View changes" before, by branch and end of branch. Filled by the card. */
  cache: Map<string, ReviewDetails>;
  onToggle: (expanded: boolean) => void;
}

const text = STRINGS.reviews;

let cardSequence = 0;

/** The key a branch is remembered by: its name and where it ends, so a changed branch is read again. */
export function reviewKey(repoId: string, branch: ReviewBranch): string {
  return `${repoId}\n${branch.name}\n${branch.sha}`;
}

/**
 * One review branch in the Reviews tab (functional plan 11.2): colour dot, name and status, who made it and when, how much work it
 * is, the feedback or note that matters, and the actions. "View changes" opens the branch inline: its commits and notes in order, and
 * the files compared with main, each of which opens the side-by-side comparison. The reviewer's actions (check out to test, request
 * changes, approve) only show for work of colleagues.
 */
export class ReviewCard {
  readonly el: HTMLElement;
  private readonly detailsEl: HTMLElement;
  private readonly toggleEl: HTMLButtonElement;
  private open: boolean;
  private loading = 0;

  constructor(
    parent: HTMLElement,
    private readonly host: ReviewCardHost,
    private readonly options: ReviewCardOptions,
  ) {
    const { branch, repoId, main } = options;
    const id = `mgit-review-${++cardSequence}`;
    this.open = options.expanded;
    this.el = parent.createDiv({ cls: ['mgit-review', `mgit-review--${branch.direction}`], attr: { role: 'listitem', 'data-branch': branch.name } });

    const top = this.el.createDiv({ cls: 'mgit-review__top' });
    createColourDot(top, options.colour);
    top.createSpan({ cls: 'mgit-review__name', text: branch.name, attr: { title: branch.ref } });
    top.createSpan({
      cls: `mgit-review__status mgit-review__status--${branch.status}`,
      text: text.status[branch.status],
      attr: { title: text.statusHint[branch.status] },
    });

    const meta = this.el.createDiv({ cls: 'mgit-review__meta' });
    const who = meta.createDiv({ cls: 'mgit-review__line' });
    who.createSpan({ text: text.byAuthor(branch.author.name || branch.author.email) });
    who.createSpan({ cls: 'mgit-review__when', text: text.updatedWhen(relativeTime(branch.updatedAt)), attr: { title: absoluteTime(branch.updatedAt) } });
    meta.createDiv({ cls: 'mgit-review__line', text: `${text.commitsAhead(branch.commits, main)}, ${text.filesChanged(branch.files)}` });

    this.renderNote();
    this.el.createDiv({ cls: 'mgit-review__next', text: text.next[branch.direction][branch.status] });

    const actions = this.el.createDiv({ cls: 'mgit-review__actions', attr: { role: 'group', 'aria-label': text.cardActions(branch.name) } });
    this.toggleEl = this.button(actions, text.viewChanges, text.viewChangesHint);
    this.toggleEl.setAttr('aria-expanded', String(this.open));
    this.toggleEl.setAttr('aria-controls', `${id}-details`);
    this.toggleEl.addClass('mgit-review__toggle');
    this.toggleEl.addEventListener('click', () => {
      this.setOpen(!this.open);
      options.onToggle(this.open);
    });
    if (branch.direction === 'incoming') {
      this.button(actions, text.checkOut, text.checkOutHint, () => {
        const remoteBranch: RemoteBranch = { remote: options.remote, name: branch.name, sha: branch.sha, date: branch.updatedAt };
        void this.host.branchActions.checkoutRemote(repoId, remoteBranch);
      });
      this.button(actions, text.requestChanges, text.requestChangesHint, () => {
        void this.host.reviews.requestChanges(repoId, branch.name);
      });
      this.button(actions, text.approve, text.approveHint(main), () => {
        void this.host.reviews.approve(repoId, branch.name);
      }).addClass('mod-cta');
    }

    this.detailsEl = this.el.createDiv({ cls: 'mgit-review__details', attr: { id: `${id}-details` } });
    this.applyOpen();
    if (this.open) void this.loadDetails();
  }

  // -- the card --------------------------------------------------------------------------------

  /** The reviewer's feedback (what the author needs to read), or the author's note to the reviewer. */
  private renderNote(): void {
    const { branch } = this.options;
    const feedback = branch.feedback;
    const request = branch.direction === 'incoming' && branch.note?.status === 'requested' && branch.note.text !== '' ? branch.note : null;
    const shown = feedback ?? request;
    if (!shown) return;
    const block = this.el.createDiv({ cls: 'mgit-review__feedback', attr: { role: 'note' } });
    block.createDiv({ cls: 'mgit-review__feedback-label', text: feedback ? text.feedbackFrom(shown.by) : text.noteFrom(shown.by) });
    block.createDiv({ cls: 'mgit-review__feedback-text', text: shown.text });
  }

  private button(parent: HTMLElement, label: string, hint: string, onClick?: () => void): HTMLButtonElement {
    const button = parent.createEl('button', { cls: 'mgit-review__button', text: label, attr: { type: 'button', title: hint } });
    if (onClick) button.addEventListener('click', onClick);
    return button;
  }

  // -- the details -----------------------------------------------------------------------------

  private setOpen(open: boolean): void {
    this.open = open;
    this.applyOpen();
    if (open) void this.loadDetails();
  }

  private applyOpen(): void {
    this.toggleEl.setText(this.open ? text.hideChanges : text.viewChanges);
    this.toggleEl.setAttr('aria-expanded', String(this.open));
    this.detailsEl.hidden = !this.open;
    this.el.toggleClass('mgit-review--open', this.open);
  }

  private async loadDetails(): Promise<void> {
    const { repoId, branch, cache } = this.options;
    const key = reviewKey(repoId, branch);
    const known = cache.get(key);
    if (known) {
      this.renderDetails(known);
      return;
    }
    const ticket = ++this.loading;
    this.detailsEl.empty();
    this.detailsEl.createDiv({ cls: 'mgit-review__message', text: text.details.loading, attr: { role: 'status' } });
    try {
      const details = await this.host.reviews.details(repoId, branch.name);
      cache.set(key, details);
      if (ticket === this.loading && this.open) this.renderDetails(details);
    } catch {
      if (ticket !== this.loading) return;
      this.detailsEl.empty();
      this.detailsEl.createDiv({ cls: 'mgit-review__message', text: text.details.failed, attr: { role: 'alert' } });
    }
  }

  private renderDetails(details: ReviewDetails): void {
    const { repoId, main } = this.options;
    this.detailsEl.empty();

    this.detailsEl.createDiv({ cls: 'mgit-review__heading', text: text.details.historyHeading });
    const history = this.detailsEl.createEl('ol', { cls: 'mgit-review__history', attr: { 'aria-label': text.details.historyHeading } });
    for (const entry of details.entries) this.renderEntry(history, entry);

    const heading = this.detailsEl.createDiv({ cls: 'mgit-review__heading', text: text.details.filesHeading(details.files.length), attr: { title: text.details.filesHint } });
    heading.setAttr('role', 'heading');
    heading.setAttr('aria-level', '4');
    if (details.files.length === 0) {
      this.detailsEl.createDiv({ cls: 'mgit-review__message', text: text.details.noFiles });
      return;
    }
    const list = this.detailsEl.createDiv({ cls: 'mgit-file-list', attr: { role: 'list', 'aria-label': text.details.filesHeading(details.files.length) } });
    details.files.forEach((file, index) => {
      const { dir, name } = splitPath(file.path);
      renderFileRow(list, {
        key: `review:${index}`,
        path: file.path,
        name,
        dir,
        letter: KIND_LETTER[file.kind],
        tone: KIND_TONE[file.kind],
        toneLabel: STRINGS.changes.kinds[file.kind],
        tooltip: file.originalPath !== null ? STRINGS.changes.renamedFrom(file.originalPath) : text.details.openFile(file.path),
        depth: 0,
        openLabel: text.details.openFile(file.path),
        actions: this.fileActions(file),
        onOpen: () => {
          this.host.openDiff(reviewDiffRequest(repoId, main, details, file));
        },
      });
    });
  }

  /**
   * The row action "Open file": the file in the working copy, to change it. A branch that is not checked out is checked out first
   * (the switch asks what to do with unfinished changes itself). A deleted file has nothing to open.
   */
  private fileActions(file: FileChange): RowAction[] {
    if (file.kind === 'deleted') return [];
    const { repoId, branch } = this.options;
    return [
      {
        id: 'edit',
        icon: 'file-pen-line',
        label: text.details.editFile,
        hint: text.details.editFileHint(branch.name, this.isCheckedOut()),
        disabled: false,
        onClick: () => {
          void this.openForEditing(repoId, file);
        },
      },
    ];
  }

  private isCheckedOut(): boolean {
    return this.host.store.getState(this.options.repoId)?.status?.branch.head === this.options.branch.name;
  }

  private async openForEditing(repoId: string, file: FileChange): Promise<void> {
    const { branch, remote } = this.options;
    if (!this.isCheckedOut()) {
      const remoteBranch: RemoteBranch = { remote, name: branch.name, sha: branch.sha, date: branch.updatedAt };
      await this.host.branchActions.checkoutRemote(repoId, remoteBranch);
      if (!this.isCheckedOut()) {
        // The switch was cancelled or is waiting for a commit: say so instead of opening another branch's version of the file.
        this.host.notify(text.details.editFileNotOnBranch(branch.name));
        return;
      }
    }
    const repo = this.host.store.getRepo(repoId);
    if (repo) this.host.openFile(repo, file.path);
  }

  private renderEntry(list: HTMLElement, entry: ReviewEntry): void {
    const item = list.createEl('li', { cls: ['mgit-review__entry', `mgit-review__entry--${entry.kind}`], attr: { 'data-sha': entry.sha } });
    setIcon(item.createSpan({ cls: 'mgit-review__entry-icon', attr: { 'aria-hidden': 'true' } }), entry.kind === 'note' ? 'message-square' : 'git-commit-horizontal');
    const body = item.createDiv({ cls: 'mgit-review__entry-body' });
    const note = entry.note;
    body.createDiv({ cls: 'mgit-review__entry-title', text: note ? text.details.noteKinds[note.status] : entry.subject });
    body.createDiv({
      cls: 'mgit-review__entry-meta',
      text: `${note ? text.details.noteBy(note.by) : text.details.commitBy(entry.author)}, ${relativeTime(entry.at)}`,
      attr: { title: absoluteTime(entry.at) },
    });
    if (note && note.text !== '') body.createDiv({ cls: 'mgit-review__entry-text', text: note.text });
  }
}
