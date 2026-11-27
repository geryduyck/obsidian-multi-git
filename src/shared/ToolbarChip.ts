import { setIcon } from 'obsidian';

import { createColourDot, setColourDot } from './ColourDot';

export interface ChipContent {
  /** Branch or repository colour. Null or undefined shows main's neutral colour. */
  colour?: string | null;
  /** Lucide icon shown instead of the colour dot. */
  icon?: string;
  label: string;
  /** Muted text after the label (for example a path). */
  detail?: string;
}

export interface ToolbarChipOptions {
  /** Accessible name of the button. */
  ariaLabel: string;
  cls?: string;
  /** What the button opens. Omit for a button that opens nothing. */
  popup?: { kind: 'listbox' | 'menu' | 'dialog'; controls: string };
}

/**
 * A full-width chip button: colour dot or icon, a label, muted detail text and a chevron.
 * Used for the repository selector now and for the branch chip later (technical plan 4.2).
 */
export class ToolbarChip {
  readonly el: HTMLButtonElement;
  private readonly dotEl: HTMLElement;
  private readonly iconEl: HTMLElement;
  private readonly labelEl: HTMLElement;
  private readonly detailEl: HTMLElement;

  constructor(parent: HTMLElement, options: ToolbarChipOptions) {
    const attr: Record<string, string> = { type: 'button', 'aria-label': options.ariaLabel };
    if (options.popup) {
      attr['aria-haspopup'] = options.popup.kind;
      attr['aria-expanded'] = 'false';
      attr['aria-controls'] = options.popup.controls;
    }
    this.el = parent.createEl('button', { cls: `mgit-chip ${options.cls ?? ''}`.trim(), attr });
    this.dotEl = createColourDot(this.el);
    this.iconEl = this.el.createSpan({ cls: 'mgit-chip__icon mgit-hidden', attr: { 'aria-hidden': 'true' } });
    this.labelEl = this.el.createSpan({ cls: 'mgit-chip__label' });
    this.detailEl = this.el.createSpan({ cls: 'mgit-chip__detail' });
    if (options.popup) setIcon(this.el.createSpan({ cls: 'mgit-chip__chevron', attr: { 'aria-hidden': 'true' } }), 'chevron-down');
  }

  setContent(content: ChipContent): void {
    const showIcon = content.icon !== undefined;
    this.dotEl.toggleClass('mgit-hidden', showIcon);
    this.iconEl.toggleClass('mgit-hidden', !showIcon);
    if (showIcon) setIcon(this.iconEl, content.icon ?? '');
    else setColourDot(this.dotEl, content.colour);
    this.labelEl.setText(content.label);
    this.detailEl.setText(content.detail ?? '');
    this.detailEl.toggleClass('mgit-hidden', !content.detail);
  }

  setDisabled(disabled: boolean): void {
    this.el.disabled = disabled;
  }
}
