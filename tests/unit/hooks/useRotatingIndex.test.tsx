// @vitest-environment happy-dom
/**
 * useRotatingIndex — rendered behaviour test.
 *
 * Renders the hook through react-dom/client + React's act() under
 * happy-dom (no @testing-library/react dependency required).
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useRotatingIndex } from "@/lib/hooks/page/useRotatingIndex";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
let visibility: DocumentVisibilityState = "visible";

function Probe({ length, ms }: { length: number; ms: number }) {
  const index = useRotatingIndex(length, ms);
  return <span data-testid="idx">{index}</span>;
}

function current(): number {
  return Number(container.querySelector("[data-testid=idx]")?.textContent);
}

function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("useRotatingIndex", () => {
  it("rotates through the list and wraps", () => {
    act(() => root.render(<Probe length={3} ms={1000} />));
    expect(current()).toBe(0);
    act(() => vi.advanceTimersByTime(1000));
    expect(current()).toBe(1);
    act(() => vi.advanceTimersByTime(2000));
    expect(current()).toBe(0);
  });

  it("runs no timer when there is nothing to rotate", () => {
    act(() => root.render(<Probe length={1} ms={1000} />));
    expect(vi.getTimerCount()).toBe(0);
    expect(current()).toBe(0);
  });

  it("clamps to the new length when the list shrinks", () => {
    act(() => root.render(<Probe length={3} ms={1000} />));
    act(() => vi.advanceTimersByTime(2000));
    expect(current()).toBe(2);
    act(() => root.render(<Probe length={2} ms={1000} />));
    expect(current()).toBe(1);
    act(() => root.render(<Probe length={0} ms={1000} />));
    expect(current()).toBe(0);
  });

  it("pauses while the tab is hidden and resumes when visible", () => {
    act(() => root.render(<Probe length={3} ms={1000} />));
    act(() => setVisibility("hidden"));
    expect(vi.getTimerCount()).toBe(0);
    act(() => vi.advanceTimersByTime(5000));
    expect(current()).toBe(0);
    act(() => setVisibility("visible"));
    act(() => vi.advanceTimersByTime(1000));
    expect(current()).toBe(1);
  });
});
