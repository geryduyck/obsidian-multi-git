/** A small count bubble. Hidden while the count is null or 0. */
export class Badge {
  readonly el: HTMLElement;

  constructor(parent: HTMLElement, count: number | null = null) {
    this.el = parent.createSpan({ cls: 'mgit-badge' });
    this.set(count);
  }

  set(count: number | null): void {
    const visible = count !== null && count > 0;
    this.el.setText(visible ? String(count) : '');
    this.el.toggleClass('mgit-hidden', !visible);
  }
}
