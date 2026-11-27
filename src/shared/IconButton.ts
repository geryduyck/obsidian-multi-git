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

/** What `setContent` can change. Omitted parts stay as they are. */
export interface IconButtonContent {
  icon?: string;
  label?: string;
  hint?: string;
}

/**
 * A native `<button type="button">` with an icon and an accessible name. A disabled button stays
 * focusable and keeps its tooltip (`aria-disabled`), so the user can still read why it is unavailable.
 */
export class IconButton {
  readonly el: HTMLButtonElement;
  private readonly iconEl: HTMLElement;
  private readonly labelEl: HTMLElement | null;
  private disabled = false;
  private reason: string | undefined;
  private baseHint: string;
  private currentLabel: string;
  private currentIcon: string;

  constructor(parent: HTMLElement, private readonly options: IconButtonOptions) {
    this.baseHint = options.hint ?? options.label;
    this.currentLabel = options.label;
    this.currentIcon = options.icon;
    this.el = parent.createEl('button', {
      cls: ['mgit-icon-button', options.showLabel ? 'mgit-icon-button--labelled' : '', options.cls ?? ''].filter(Boolean).join(' '),
      attr: { type: 'button' },
    });
    this.iconEl = this.el.createSpan({ cls: 'mgit-icon-button__icon', attr: { 'aria-hidden': 'true' } });
    setIcon(this.iconEl, options.icon);
    this.labelEl = options.showLabel ? this.el.createSpan({ cls: 'mgit-icon-button__label', text: options.label }) : null;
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
    this.reason = reason;
    this.el.toggleClass('mgit-icon-button--disabled', disabled);
    this.el.setAttr('aria-disabled', disabled ? 'true' : null);
    this.applyNames();
  }

  /** Changes the icon, the name or the tooltip. Parts that are left out stay as they are. */
  setContent(content: IconButtonContent): void {
    if (content.icon !== undefined && content.icon !== this.currentIcon) {
      this.currentIcon = content.icon;
      setIcon(this.iconEl, content.icon);
    }
    if (content.label !== undefined) this.currentLabel = content.label;
    if (content.hint !== undefined) this.baseHint = content.hint;
    this.labelEl?.setText(this.currentLabel);
    this.applyNames();
  }

  /** Turns the icon round and marks the button as busy for screen readers. */
  setSpinning(spinning: boolean): void {
    this.el.toggleClass('mgit-icon-button--spinning', spinning);
    this.el.setAttr('aria-busy', spinning ? 'true' : null);
  }

  private applyNames(): void {
    const hint = (this.disabled ? this.reason : undefined) ?? this.baseHint;
    if (this.options.showLabel) {
      this.el.setAttr('title', hint);
    } else {
      this.el.setAttr('aria-label', hint);
    }
  }
}
