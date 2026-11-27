import type { Closable, PopoverGroup } from './PopoverGroup';

export interface PopoverOptions {
  /** The element the popover is added to. It must be positioned (`position: relative`). */
  anchor: HTMLElement;
  /** The button that opens it: gets `aria-expanded`, and focus when the popover closes. */
  trigger: HTMLElement;
  /** Accessible name of the popover. */
  label: string;
  /** What the panel is for assistive technology: a `dialog` when it holds a search field and actions, a plain `group` otherwise. */
  role?: 'dialog' | 'group';
  group?: PopoverGroup;
  /** Runs just before the popover shows, so the content can be refreshed. */
  onOpen?: () => void;
  onClose?: () => void;
}

/**
 * An opaque panel that opens below a button. It closes on Escape, on a click elsewhere and when
 * focus leaves it. Its content and its keyboard handling belong to the caller (technical plan 4.2).
 */
export class Popover implements Closable {
  readonly el: HTMLElement;
  private open_ = false;
  private keyTarget: Window | null = null;

  constructor(private readonly options: PopoverOptions) {
    this.el = options.anchor.createDiv({ cls: 'mgit-popover', attr: { role: options.role ?? 'group', 'aria-label': options.label, tabindex: '-1' } });
    this.el.hidden = true;
    options.anchor.addEventListener('focusout', this.onFocusOut);
  }

  get isOpen(): boolean {
    return this.open_;
  }

  show(): void {
    if (this.open_) return;
    this.options.group?.activate(this);
    this.options.onOpen?.();
    this.open_ = true;
    this.el.hidden = false;
    this.options.trigger.setAttribute('aria-expanded', 'true');

    const doc = this.el.ownerDocument;
    doc.addEventListener('pointerdown', this.onPointerDown, true);
    // Captured on the window so Escape closes the popover before Obsidian's own handlers see it.
    this.keyTarget = doc.defaultView;
    this.keyTarget?.addEventListener('keydown', this.onKeyDown, true);
  }

  close(restoreFocus = true): void {
    if (!this.open_) return;
    this.open_ = false;
    this.el.hidden = true;
    this.options.trigger.setAttribute('aria-expanded', 'false');
    this.el.ownerDocument.removeEventListener('pointerdown', this.onPointerDown, true);
    this.keyTarget?.removeEventListener('keydown', this.onKeyDown, true);
    this.keyTarget = null;
    this.options.group?.release(this);
    this.options.onClose?.();
    if (restoreFocus) this.options.trigger.focus();
  }

  toggle(): void {
    if (this.open_) this.close(true);
    else this.show();
  }

  destroy(): void {
    this.close(false);
    this.options.anchor.removeEventListener('focusout', this.onFocusOut);
    this.el.remove();
  }

  private contains(node: Node | null): boolean {
    return node !== null && (this.options.anchor.contains(node) || this.el.contains(node));
  }

  private readonly onPointerDown = (event: Event): void => {
    if (!this.contains(event.target as Node | null)) this.close(false);
  };

  private readonly onKeyDown = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    this.close(true);
  };

  private readonly onFocusOut = (event: FocusEvent): void => {
    const next = event.relatedTarget as Node | null;
    // `relatedTarget` is null when the window loses focus or the click lands on non-focusable content:
    // the pointer handler deals with those.
    if (this.open_ && next && !this.contains(next)) this.close(false);
  };
}
