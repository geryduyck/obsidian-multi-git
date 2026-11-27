import type { MenuItem } from 'obsidian';

/**
 * Gives a menu entry a tooltip. Obsidian's `MenuItem` has no public way to do it, but every entry has a
 * `dom` element at run time. Where it is missing nothing happens: the entry still works, it only has no tooltip.
 */
export function setMenuItemTooltip(item: MenuItem, tooltip: string): void {
  const { dom } = item as unknown as { dom?: HTMLElement };
  dom?.setAttr('title', tooltip);
}
