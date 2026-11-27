import { setIcon } from 'obsidian';

import { Badge } from './Badge';

export interface CollapsibleOptions {
  title: string;
  /** Longer explanation, shown as a tooltip on the header. */
  hint?: string;
  count?: number | null;
  expanded?: boolean;
  /** Extra classes for the root element. */
  cls?: string;
  /** Called after the group was opened or closed by the user. */
  onToggle?: (expanded: boolean) => void;
}

let collapsibleSequence = 0;

/**
 * A group with a header that opens and closes its body (technical plan 4.2): a native button with
 * `aria-expanded` and `aria-controls`, so Enter and Space work and screen readers know the state.
 * The header can hold action buttons next to the toggle (`actionsEl`).
 */
export class Collapsible {
  readonly el: HTMLElement;
  readonly headerEl: HTMLElement;
  readonly toggleEl: HTMLButtonElement;
  readonly actionsEl: HTMLElement;
  readonly bodyEl: HTMLElement;
  private readonly chevronEl: HTMLElement;
  private readonly badge: Badge;
  private open: boolean;

  constructor(parent: HTMLElement, private readonly options: CollapsibleOptions) {
    const bodyId = `mgit-collapsible-${++collapsibleSequence}`;
    this.open = options.expanded ?? true;
    this.el = parent.createDiv({ cls: ['mgit-collapsible', options.cls ?? ''].filter(Boolean).join(' ') });
    this.headerEl = this.el.createDiv({ cls: 'mgit-collapsible__header' });

    this.toggleEl = this.headerEl.createEl('button', {
      cls: 'mgit-collapsible__toggle',
      attr: { type: 'button', 'aria-expanded': String(this.open), 'aria-controls': bodyId, ...(options.hint ? { title: options.hint } : {}) },
    });
    this.chevronEl = this.toggleEl.createSpan({ cls: 'mgit-collapsible__chevron', attr: { 'aria-hidden': 'true' } });
    this.toggleEl.createSpan({ cls: 'mgit-collapsible__title', text: options.title });
    this.badge = new Badge(this.toggleEl, options.count ?? null);
    this.actionsEl = this.headerEl.createDiv({ cls: 'mgit-collapsible__actions' });

    this.bodyEl = this.el.createDiv({ cls: 'mgit-collapsible__body', attr: { id: bodyId } });
    this.toggleEl.addEventListener('click', () => {
      this.setExpanded(!this.open);
      options.onToggle?.(this.open);
    });
    this.applyState();
  }

  get expanded(): boolean {
    return this.open;
  }

  setExpanded(expanded: boolean): void {
    this.open = expanded;
    this.applyState();
  }

  /** Shows a count next to the title. Null or 0 hides it. */
  setCount(count: number | null): void {
    this.badge.set(count);
  }

  private applyState(): void {
    this.toggleEl.setAttr('aria-expanded', String(this.open));
    this.bodyEl.hidden = !this.open;
    this.el.toggleClass('mgit-collapsible--collapsed', !this.open);
    setIcon(this.chevronEl, this.open ? 'chevron-down' : 'chevron-right');
  }
}
