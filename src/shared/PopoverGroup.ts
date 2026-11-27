/** Something that can be open and can be told to close. */
export interface Closable {
  close(restoreFocus: boolean): void;
}

/** Keeps at most one popover open at a time (technical plan 4.2). */
export class PopoverGroup {
  private open: Closable | null = null;

  /** Called by a popover when it opens: any other open popover closes. */
  activate(popover: Closable): void {
    if (this.open && this.open !== popover) this.open.close(false);
    this.open = popover;
  }

  /** Called by a popover when it closes. */
  release(popover: Closable): void {
    if (this.open === popover) this.open = null;
  }

  /** Closes the open popover, if any. Returns whether there was one. */
  closeOpen(restoreFocus = false): boolean {
    const popover = this.open;
    if (!popover) return false;
    popover.close(restoreFocus);
    return true;
  }

  destroy(): void {
    this.closeOpen(false);
  }
}
