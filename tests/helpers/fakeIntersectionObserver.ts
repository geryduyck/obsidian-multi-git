/**
 * Test double for the browser's IntersectionObserver. The History panel watches a sentinel below its list with it; a test says when
 * the sentinel comes into view with `report()`.
 */
export class FakeIntersectionObserver {
  static instances: FakeIntersectionObserver[] = [];
  readonly observed = new Set<Element>();
  /** How many times an element was handed to `observe`: the panel looks again after every page. */
  observeCalls = 0;

  constructor(
    private readonly callback: (entries: Partial<IntersectionObserverEntry>[]) => void,
    readonly options?: IntersectionObserverInit,
  ) {
    FakeIntersectionObserver.instances.push(this);
  }

  observe(target: Element): void {
    this.observed.add(target);
    this.observeCalls += 1;
  }

  unobserve(target: Element): void {
    this.observed.delete(target);
  }

  disconnect(): void {
    this.observed.clear();
  }

  /** The sentinel came into view (or left it). */
  report(isIntersecting = true): void {
    this.callback([...this.observed].map((target) => ({ target, isIntersecting })));
  }
}
