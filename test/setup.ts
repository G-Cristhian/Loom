import { beforeEach, vi } from "vitest";

export const resizeObservers = new Map<Element, () => void>();
class TestResizeObserver implements ResizeObserver {
  private targets = new Set<Element>();
  constructor(private callback: ResizeObserverCallback) {}
  observe(target: Element) {
    this.targets.add(target);
    resizeObservers.set(target, () => this.callback([], this));
  }
  unobserve(target: Element) {
    this.targets.delete(target);
    resizeObservers.delete(target);
  }
  disconnect() {
    this.targets.forEach((target) => this.unobserve(target));
  }
}

beforeEach(() => {
  resizeObservers.clear();
  vi.stubGlobal("ResizeObserver", TestResizeObserver);
  if (typeof Element !== "undefined") Element.prototype.scrollIntoView = vi.fn();
});
