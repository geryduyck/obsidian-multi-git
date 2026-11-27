import type { CommitDetails, CommitFiles, GraphCommit } from '../../core/services/GraphService';
import { IconButton } from '../../shared/IconButton';
import { absoluteTime, relativeTime } from '../../shared/relativeTime';
import { STRINGS } from '../strings';
import { splitPath } from './changeTree';
import { commitDiffRequest } from './diffRequests';
import { KIND_LETTER, KIND_TONE, renderFileRow } from './FileRow';
import type { SidebarHost } from './SidebarHost';

/** What the details panel needs from the host. */
export type CommitDetailsHost = Pick<SidebarHost, 'history' | 'openDiff'>;

export interface CommitDetailsHandlers {
  /** The close button was pressed. */
  onClose: () => void;
  /** The copy button was pressed. */
  onCopy: (sha: string) => void;
  /** "Create branch from here" was pressed. */
  onCreateBranch: (commit: GraphCommit) => void;
}

const text = STRINGS.history.details;

/**
 * The details of the selected commit (functional plan 12), at the bottom of the History tab: the full message, who made it and
 * when, the full hash with a copy button, and the files it changed. A file opens the comparison of that commit with its parent in
 * the main area. What the row knows is shown at once; the message and the files are read from git. A commit never changes, so
 * what was read is kept for the next time.
 */
export class CommitDetailsPanel {
  readonly el: HTMLElement;
  private readonly bodyEl: HTMLElement;
  private readonly detailsCache = new Map<string, CommitDetails>();
  private readonly filesCache = new Map<string, CommitFiles>();
  private ticket = 0;
  private shown: { repoId: string; commit: GraphCommit } | null = null;

  constructor(
    parent: HTMLElement,
    private readonly host: CommitDetailsHost,
    private readonly handlers: CommitDetailsHandlers,
  ) {
    this.el = parent.createDiv({ cls: 'mgit-commit-details', attr: { role: 'region', 'aria-label': text.region, tabindex: '-1' } });
    this.el.hidden = true;
    this.bodyEl = this.el.createDiv({ cls: 'mgit-commit-details__content' });
  }

  get visible(): boolean {
    return !this.el.hidden;
  }

  /** The commit that is shown, or null. */
  get current(): GraphCommit | null {
    return this.shown?.commit ?? null;
  }

  destroy(): void {
    this.ticket += 1;
    this.el.remove();
  }

  hide(): void {
    this.ticket += 1;
    this.shown = null;
    this.el.hidden = true;
    this.bodyEl.empty();
  }

  /** Forgets what was read (another repository was selected). */
  forget(): void {
    this.detailsCache.clear();
    this.filesCache.clear();
  }

  focus(): void {
    this.el.focus();
  }

  /** Shows a commit and reads what the row does not know. Showing the same commit again keeps what is on screen. */
  show(repoId: string, commit: GraphCommit): void {
    if (this.shown?.repoId === repoId && this.shown.commit.sha === commit.sha && this.visible) return;
    this.shown = { repoId, commit };
    this.el.hidden = false;
    const ticket = ++this.ticket;
    this.bodyEl.empty();

    const { review } = commit;
    const header = this.bodyEl.createDiv({ cls: 'mgit-commit-details__header' });
    header.createDiv({
      cls: 'mgit-commit-details__subject',
      text: review === null ? commit.subject : STRINGS.history.review[review],
      attr: { role: 'heading', 'aria-level': '3', title: STRINGS.history.details.commitHint },
    });
    new IconButton(header, { icon: 'x', label: text.close, hint: text.closeHint, onClick: () => this.handlers.onClose() });

    const meta = this.bodyEl.createDiv({ cls: 'mgit-commit-details__meta' });
    const author = commit.authorName || STRINGS.history.unknownAuthor;
    meta.createDiv({ cls: 'mgit-commit-details__line', text: text.byAuthor(author, commit.authorEmail) });
    meta.createDiv({ cls: 'mgit-commit-details__line mgit-commit-details__date', text: `${absoluteTime(commit.at)} (${relativeTime(commit.at)})` });
    const hashLine = meta.createDiv({ cls: 'mgit-commit-details__line mgit-commit-details__hashline' });
    hashLine.createSpan({ cls: 'mgit-commit-details__hash-label', text: text.hash });
    hashLine.createEl('code', { cls: 'mgit-commit-details__hash', text: commit.sha });
    new IconButton(hashLine, {
      icon: 'copy',
      label: text.copyHash,
      hint: text.copyHashHint,
      showLabel: true,
      cls: 'mgit-commit-details__copy',
      onClick: () => this.handlers.onCopy(commit.sha),
    });

    const messageEl = this.bodyEl.createDiv({ cls: 'mgit-commit-details__message' });
    const actions = this.bodyEl.createDiv({ cls: 'mgit-commit-details__actions' });
    const create = actions.createEl('button', { cls: 'mgit-commit-details__button', text: text.createBranch, attr: { type: 'button', title: text.createBranchHint } });
    create.addEventListener('click', () => this.handlers.onCreateBranch(commit));

    const filesEl = this.bodyEl.createDiv({ cls: 'mgit-commit-details__files' });
    void this.loadMessage(ticket, repoId, commit, messageEl);
    void this.loadFiles(ticket, repoId, commit, filesEl);
  }

  // -- the message -----------------------------------------------------------------------------

  private async loadMessage(ticket: number, repoId: string, commit: GraphCommit, target: HTMLElement): Promise<void> {
    let details = this.detailsCache.get(commit.sha);
    if (!details) {
      target.createDiv({ cls: 'mgit-commit-details__status', text: text.loading, attr: { role: 'status' } });
      try {
        details = await this.host.history.details(repoId, commit.sha);
      } catch {
        if (ticket !== this.ticket) return;
        target.empty();
        target.createDiv({ cls: 'mgit-commit-details__status', text: text.failed, attr: { role: 'status' } });
        return;
      }
      this.detailsCache.set(commit.sha, details);
    }
    if (ticket !== this.ticket) return;
    target.empty();
    if (details.review) {
      target.createDiv({ cls: 'mgit-commit-details__review', text: text.reviewBy(STRINGS.history.review[details.review.status], details.review.by) });
    }
    if (details.body !== '') target.createDiv({ cls: 'mgit-commit-details__body', text: details.body });
  }

  // -- the files -------------------------------------------------------------------------------

  private async loadFiles(ticket: number, repoId: string, commit: GraphCommit, target: HTMLElement): Promise<void> {
    let found = this.filesCache.get(commit.sha);
    if (!found) {
      target.createDiv({ cls: 'mgit-commit-details__status', text: text.filesLoading, attr: { role: 'status' } });
      try {
        found = await this.host.history.files(repoId, commit);
      } catch {
        if (ticket !== this.ticket) return;
        target.empty();
        target.createDiv({ cls: 'mgit-commit-details__status', text: text.filesFailed, attr: { role: 'status' } });
        return;
      }
      this.filesCache.set(commit.sha, found);
    }
    if (ticket !== this.ticket) return;
    this.renderFiles(target, repoId, commit, found);
  }

  private renderFiles(target: HTMLElement, repoId: string, commit: GraphCommit, found: CommitFiles): void {
    target.empty();
    const heading = target.createDiv({
      cls: 'mgit-commit-details__heading',
      text: found.files.length === 0 ? text.noFiles : text.filesHeading(found.files.length),
      attr: { role: 'heading', 'aria-level': '4' },
    });
    if (found.merge) target.createDiv({ cls: 'mgit-commit-details__hint', text: text.mergeHint });
    else if (found.base === null && found.files.length > 0) target.createDiv({ cls: 'mgit-commit-details__hint', text: text.rootHint });
    if (found.files.length === 0) {
      heading.addClass('mgit-commit-details__heading--empty');
      return;
    }

    const list = target.createDiv({ cls: 'mgit-file-list', attr: { role: 'list', 'aria-label': text.filesHeading(found.files.length) } });
    found.files.forEach((file, index) => {
      const { dir, name } = splitPath(file.path);
      renderFileRow(list, {
        key: `commit:${index}`,
        path: file.path,
        name,
        dir,
        letter: KIND_LETTER[file.kind],
        tone: KIND_TONE[file.kind],
        toneLabel: STRINGS.changes.kinds[file.kind],
        tooltip: file.originalPath !== null ? STRINGS.changes.renamedFrom(file.originalPath) : text.openFile(file.path),
        depth: 0,
        openLabel: text.openFile(file.path),
        actions: [],
        onOpen: () => {
          this.host.openDiff(commitDiffRequest(repoId, { sha: commit.sha, base: found.base }, file));
        },
      });
    });
  }
}
