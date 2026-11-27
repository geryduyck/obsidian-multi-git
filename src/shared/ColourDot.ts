/** The custom property that carries a branch colour (technical plan 4.6). Without it the dot shows main's neutral colour. */
export const BRANCH_COLOUR_PROPERTY = '--mgit-branch-colour';

/** A small round colour marker. Pass no colour for main's neutral colour. */
export function createColourDot(parent: HTMLElement, colour?: string | null): HTMLElement {
  const dot = parent.createSpan({ cls: 'mgit-dot', attr: { 'aria-hidden': 'true' } });
  setColourDot(dot, colour);
  return dot;
}

export function setColourDot(dot: HTMLElement, colour?: string | null): void {
  dot.setCssProps({ [BRANCH_COLOUR_PROPERTY]: colour ?? '' });
}
