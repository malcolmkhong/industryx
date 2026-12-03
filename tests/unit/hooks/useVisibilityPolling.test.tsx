// @vitest-environment happy-dom
/**
 * useVisibilityPolling — backoff math + rendered scheduling behaviour.
 * Rendered via react-dom/client + act() under happy-dom.
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  nextPollDelay,
  useVisibilityPolling,
} from "@/lib/hooks/page/useVisibilityPolling";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("nextPollDelay", () => {
  it("uses the base interval when healthy", () => {
    expect(nextPollDelay(0, 30_000, 240_000)).toBe(30_000);
  });
  it("doubles per failure and caps", () => {
    expect(nextPollDelay(1, 30_000, 240_000)).toBe(60_000);
    expect(nextPollDelay(2, 30_000, 240_000)).toBe(120_000);
    expect(nextPollDelay(3, 30_000, 240_000)).toBe(240_000);
    expect(nextPollDelay(99, 30_000, 240_000)).toBe(240_000);
  });
});

describe("useVisibilityPolling", () => {
  let container: HTMLDivElement;
  let root: Root;
  let visibility: DocumentVisibilityState = "visible";

  function Probe({ poll }: { poll: () => Promise<boolean> }) {
    useVisibilityPolling(poll, { intervalMs: 1000, maxBackoffMs: 4000 });
    return null;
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

  it("polls immediately, then every interval", async () => {
    const poll = vi.fn().mockResolvedValue(true);
    await act(async () => root.render(<Probe poll={poll} />));
    expect(poll).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(poll).toHaveBeenCalledTimes(2);
  });

  it("backs off after a failure", async () => {
    const poll = vi.fn().mockResolvedValue(false);
    await act(async () => root.render(<Probe poll={poll} />));
    expect(poll).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(poll).toHaveBeenCalledTimes(1); // waiting 2000ms now
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(poll).toHaveBeenCalledTimes(2);
  });

  it("stops while hidden and resumes when visible", async () => {
    const poll = vi.fn().mockResolvedValue(true);
    await act(async () => root.render(<Probe poll={poll} />));
    visibility = "hidden";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(poll).toHaveBeenCalledTimes(1);
    visibility = "visible";
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await act(async () => vi.advanceTimersByTimeAsync(0));
    expect(poll).toHaveBeenCalledTimes(2);
  });
});
