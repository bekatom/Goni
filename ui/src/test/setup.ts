import { clearMocks } from "@tauri-apps/api/mocks";
import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// jsdom lacks these browser APIs that the virtual list and Radix use.
class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
globalThis.ResizeObserver ??= ResizeObserverStub as unknown as typeof ResizeObserver;
Element.prototype.scrollTo ??= () => {};
Element.prototype.scrollIntoView ??= () => {};
// CodeMirror measures text through ranges, which jsdom does not lay out either.
Range.prototype.getClientRects ??= () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect ??= () => DOMRect.fromRect({ x: 0, y: 0, width: 0, height: 0 });

// jsdom lays nothing out, so every element measures 0×0 and the virtual list would render no rows.
// Give elements a window-sized box so rows render as they would in the app.
Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
  return DOMRect.fromRect({ x: 0, y: 0, width: 800, height: 600 });
};
Object.defineProperty(HTMLElement.prototype, "offsetWidth", { configurable: true, get: () => 800 });
Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get: () => 600 });
Object.defineProperty(Element.prototype, "clientWidth", { configurable: true, get: () => 800 });
Object.defineProperty(Element.prototype, "clientHeight", { configurable: true, get: () => 600 });

afterEach(() => {
  cleanup();
  clearMocks();
  localStorage.clear();
});
