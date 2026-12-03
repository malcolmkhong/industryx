// @vitest-environment happy-dom
// The daily login popup opens once when today's reward is claimable —
// including under React StrictMode, whose double effect run used to clear
// the open timer after the "checked" flag was already set.

import { StrictMode, act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const schedule = vi.hoisted(() => ({ status: "time_unavailable" as string }));

vi.mock("@/lib/hooks/page/useDailyRewardSchedule", () => ({
  useDailyRewardSchedule: () => ({ schedule: { status: schedule.status } }),
}));

import { useDailyLoginCheck } from "@/lib/hooks/page/useDailyLoginCheck";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let open = false;
function Probe() {
  open = useDailyLoginCheck().dailyRewardDialogOpen;
  return null;
}

let container: HTMLDivElement;
let root: Root;

function render() {
  act(() => {
    root.render(createElement(StrictMode, null, createElement(Probe)));
  });
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe("useDailyLoginCheck", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    schedule.status = "time_unavailable";
    open = false;
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });
  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.useRealTimers();
  });

  it("opens the popup under StrictMode once the reward is claimable", () => {
    schedule.status = "claimable";
    render();
    expect(open).toBe(false);
    advance(600);
    expect(open).toBe(true);
  });

  it("waits for the server date, then decides", () => {
    render();
    advance(600);
    expect(open).toBe(false);
    schedule.status = "claimable";
    render();
    advance(600);
    expect(open).toBe(true);
  });

  it("does not open when already claimed, and does not re-check later", () => {
    schedule.status = "claimed_today";
    render();
    advance(600);
    schedule.status = "claimable";
    render();
    advance(600);
    expect(open).toBe(false);
  });
});
