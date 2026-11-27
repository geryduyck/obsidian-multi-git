import { repoForVaultPath } from '../../core/paths';
import type { RepoStore } from '../../core/repo/RepoStore';
import { createColourDot } from '../../shared/ColourDot';
import { STRINGS } from '../strings';

export interface StatusBarDeps {
  store: RepoStore;
  /** The colour of a branch of a repository. Null is main's neutral colour. */
  colourOf: (repoId: string, branch: string | null) => string | null;
  /** Vault-relative path of the note that is open, or null. */
  getActivePath: () => string | null;
  /** Called when the item is clicked: opens the sidebar. */
  onOpen: () => void;
}

/**
 * The status bar item (functional plan 13): the name of the repository that contains the open note and its
 * coloured branch, or the selected repository when the note is outside every repository. A click opens the
 * sidebar. The plugin calls `update()` when the open note changes; store events are followed by itself.
 */
export class StatusBarItem {
  private readonly unsubscribe: (() => void)[] = [];

  constructor(
    private readonly el: HTMLElement,
    private readonly deps: StatusBarDeps,
  ) {
    el.addClass('mgit-status');
    el.setAttr('role', 'button');
    el.setAttr('tabindex', '0');
    el.setAttr('title', STRINGS.statusBar.hint);
    el.addEventListener('click', () => {
      deps.onOpen();
    });
    el.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      deps.onOpen();
    });

    const { store } = deps;
    this.unsubscribe.push(
      store.on('reposChanged', () => {
        this.update();
      }),
      store.on('selectionChanged', () => {
        this.update();
      }),
      store.on('statusChanged', () => {
        this.update();
      }),
      store.on('branchesChanged', () => {
        this.update();
      }),
    );
    this.update();
  }

  destroy(): void {
    for (const stop of this.unsubscribe.splice(0)) stop();
    this.el.empty();
  }

  /** The repository the item shows: the one of the open note, else the selected one. */
  currentRepoId(): string | null {
    const { store, getActivePath } = this.deps;
    const path = getActivePath();
    const repo = path === null ? null : repoForVaultPath(store.repos, path);
    return repo?.id ?? store.selectedRepoId;
  }

  update(): void {
    const { store, colourOf } = this.deps;
    const id = store.phase === 'ready' ? this.currentRepoId() : null;
    const repo = id === null ? undefined : store.getRepo(id);
    const state = id === null ? undefined : store.getState(id);
    this.el.empty();
    this.el.toggleClass('mgit-hidden', !repo);
    if (!repo || id === null) return;

    // The selected repository is read in full; the others only when the note that is open lives there.
    if (!state?.summary) void store.loadSummary(id);

    const summary = state?.summary ?? null;
    let branch: string;
    if (summary?.noCommits) branch = STRINGS.header.noCommits;
    else if (summary?.detached) branch = summary.detachedAt ? STRINGS.header.detachedAt(summary.detachedAt) : STRINGS.header.detached;
    else branch = summary?.branch ?? '';

    createColourDot(this.el, summary?.branch ? colourOf(id, summary.branch) : null);
    this.el.createSpan({ cls: 'mgit-status__repo', text: repo.name });
    if (branch !== '') this.el.createSpan({ cls: 'mgit-status__branch', text: branch });
    this.el.setAttr('aria-label', STRINGS.statusBar.label(repo.name, branch));
  }
}
