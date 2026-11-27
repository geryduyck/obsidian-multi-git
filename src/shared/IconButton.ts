import { setIcon } from 'obsidian';

export interface IconButtonOptions {
  /** Lucide icon id. */
  icon: string;
  /** Accessible name. Shown as text when `showLabel` is set. */
  label: string;
  /** Longer explanation, shown as a tooltip. */
  hint?: string;
  showLabel?: boolean;
  cls?: string;
  onClick?: (event: MouseEvent) => void;
}

/**
 * A native `<button type="button">` with an icon and an accessible name. A disabled button stays
 * focusable and keeps its tooltip (`aria-disabled`), so the user can still read why it is unavailable.
 */
export class IconButton {
  readonly el: HTMLButtonElement;
  private disabled = false;
  private baseHint: string;

  constructor(parent: HTMLElement, private readonly options: IconButtonOptions) {
    this.baseHint = options.hint ?? options.label;
    this.el = parent.createEl('button', {
      cls: ['mgit-icon-button', options.showLabel ? 'mgit-icon-button--labelled' : '', options.cls ?? ''].filter(Boolean).join(' '),
      attr: { type: 'button' },
    });
    setIcon(this.el.createSpan({ cls: 'mgit-icon-button__icon', attr: { 'aria-hidden': 'true' } }), options.icon);
    if (options.showLabel) this.el.createSpan({ cls: 'mgit-icon-button__label', text: options.label });
    this.applyNames();

    this.el.addEventListener('click', (event) => {
      if (this.disabled) {
        event.preventDefault();
        return;
      }
      options.onClick?.(event);
    });
  }

  /** Disables or enables the button. `reason` replaces the tooltip while it is disabled. */
  setDisabled(disabled: boolean, reason?: string): void {
    this.disabled = disabled;
    this.el.toggleClass('mgit-icon-button--disabled', disabled);
    this.el.setAttr('aria-disabled', disabled ? 'true' : null);
    this.applyNames(disabled ? reason : undefined);
  }

  private applyNames(hintOverride?: string): void {
    const hint = hintOverride ?? this.baseHint;
    if (this.options.showLabel) {
      this.el.setAttr('title', hint);
    } else {
      this.el.setAttr('aria-label', hint);
    }
  }
}
