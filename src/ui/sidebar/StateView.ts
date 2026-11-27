import { STRINGS } from '../strings';
import type { SidebarHost } from './SidebarHost';

/**
 * The full-panel messages for everything that stops the sidebar from showing a repository
 * (functional plan 4.3): git missing, the vault itself being a repository, a single-mode folder
 * that is not a repository, and nothing found.
 */
export function renderStateView(parent: HTMLElement, host: SidebarHost): void {
  const { store } = host;
  // A scan that failed is an alert; the other messages (git missing, nothing found) are states the user can read at leisure.
  const view = parent.createDiv({ cls: 'mgit-state', attr: { role: store.phase === 'scanFailed' ? 'alert' : 'status' } });

  const title = (text: string): HTMLElement => view.createEl('h3', { cls: 'mgit-state__title', text });
  const body = (text: string): HTMLElement => view.createEl('p', { cls: 'mgit-state__body', text });
  const actions = view.createDiv({ cls: 'mgit-state__actions' });
  const button = (text: string, onClick: () => void, primary = false): void => {
    const el = actions.createEl('button', { cls: ['mgit-state__button', primary ? 'mod-cta' : ''].filter(Boolean), text, attr: { type: 'button' } });
    el.addEventListener('click', onClick);
  };
  const rescan = (): void => {
    host.rescan();
  };
  const openSettings = (): void => {
    host.openSettings();
  };

  switch (store.phase) {
    case 'idle':
      view.createEl('p', { cls: 'mgit-state__body mgit-state__body--muted', text: STRINGS.states.scanning });
      break;

    case 'gitMissing': {
      const text = STRINGS.states.gitMissing;
      title(text.title);
      body(text.body);
      const error = store.gitCheck?.error;
      if (error) view.createEl('p', { cls: 'mgit-state__detail', text: error });
      const hint = view.createEl('p', { cls: 'mgit-state__body' });
      hint.createEl('a', { cls: 'external-link', text: text.install, attr: { href: text.installUrl, rel: 'noopener', target: '_blank' } });
      view.createEl('p', { cls: 'mgit-state__body mgit-state__body--muted', text: text.hint });
      button(STRINGS.states.openSettings, openSettings, true);
      button(STRINGS.states.rescan, rescan);
      break;
    }

    case 'rootIsRepo': {
      const text = STRINGS.states.rootIsRepo;
      title(text.title);
      body(text.body);
      button(text.switchToSingle, () => {
        host.switchToSingleMode();
      }, true);
      break;
    }

    case 'singleNotRepo': {
      const text = STRINGS.states.singleNotRepo;
      title(text.title);
      body(text.body(store.singlePath === '' ? text.vaultRoot : store.singlePath));
      button(STRINGS.states.openSettings, openSettings, true);
      button(STRINGS.states.rescan, rescan);
      break;
    }

    case 'noRepos': {
      const text = STRINGS.states.noRepos;
      title(text.title);
      body(text.body(host.getScanSettings().maxDepth));
      button(STRINGS.states.rescan, rescan, true);
      button(STRINGS.states.openSettings, openSettings);
      break;
    }

    case 'scanFailed': {
      const text = STRINGS.states.scanFailed;
      title(text.title);
      body(text.body);
      if (store.errorMessage) view.createEl('p', { cls: 'mgit-state__detail', text: store.errorMessage });
      button(STRINGS.states.rescan, rescan, true);
      break;
    }

    case 'ready':
      // Not a state: the caller shows the sidebar instead.
      break;
  }
}
