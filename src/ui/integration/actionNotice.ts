import { Notice } from 'obsidian';

import type { NoticeAction } from './SyncActions';

/** How long a notice with buttons stays: long enough to read the sentence and reach for a button. */
export const ACTION_NOTICE_MS = 15_000;

/**
 * A notice with buttons under the message ("Show details", "Pull"). Pressing a button closes the notice and runs its
 * action. Notices are the only place where the message and its next step can be offered together without a dialog.
 */
export function showNoticeWithActions(message: string, actions: readonly NoticeAction[]): Notice {
  const notice = new Notice(message, ACTION_NOTICE_MS);
  const row = notice.messageEl.createDiv({ cls: 'mgit-notice__actions' });
  for (const action of actions) {
    const button = row.createEl('button', { text: action.label, attr: { type: 'button' } });
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      notice.hide();
      action.onClick();
    });
  }
  return notice;
}
