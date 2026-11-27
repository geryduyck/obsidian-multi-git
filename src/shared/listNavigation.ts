/**
 * Where the keyboard moves in a list of `length` items. Returns the new index, or null when the key
 * is not a navigation key. Up, Down, Left and Right wrap around; Home and End jump to the ends.
 */
export function navigateIndex(key: string, current: number, length: number, orientation: 'vertical' | 'horizontal' = 'vertical'): number | null {
  if (length <= 0) return null;
  const forward = orientation === 'vertical' ? 'ArrowDown' : 'ArrowRight';
  const backward = orientation === 'vertical' ? 'ArrowUp' : 'ArrowLeft';
  switch (key) {
    case forward:
      return current < 0 ? 0 : (current + 1) % length;
    case backward:
      return current < 0 ? length - 1 : (current - 1 + length) % length;
    case 'Home':
      return 0;
    case 'End':
      return length - 1;
    default:
      return null;
  }
}
