/**
 * Time audit T12: cross-tab live-tick leader lease.
 *
 * Simulates several tabs on an in-memory broadcast bus with an injected
 * monotonic clock and per-tab visibility.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  startTickLeaderLease,
  type LeaseChannel,
  type TickLeaderLease,
} from "@/lib/hooks/page/liveTick/tickLeaderLease";

class Bus {
  private members = new Set<FakeChannel>();
  join(ch: FakeChannel): void {
    this.members.add(ch);
  }
  leave(ch: FakeChannel): void {
    this.members.delete(ch);
  }
  send(from: FakeChannel, data: unknown): void {
    // BroadcastChannel delivers asynchronously and never to the sender.
    for (const m of [...this.members]) {
      if (m === from) continue;
      queueMicrotask(() => m.onmessage?.({ data }));
    }
  }
}

class FakeChannel implements LeaseChannel {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(private bus: Bus) {
    bus.join(this);
  }
  postMessage(message: unknown): void {
    this.bus.send(this, message);
  }
  close(): void {
    this.bus.leave(this);
  }
}

class FakeTarget {
  private handlers = new Map<string, Set<() => void>>();
  addEventListener(type: string, fn: () => void): void {
    if (!this.handlers.has(type)) this.handlers.set(type, new Set());
    this.handlers.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: () => void): void {
    this.handlers.get(type)?.delete(fn);
  }
  fire(type: string): void {
    for (const fn of this.handlers.get(type) ?? []) fn();
  }
}

interface Tab {
  lease: TickLeaderLease;
  target: FakeTarget;
  visible: boolean;
  channel: FakeChannel;
}

let bus: Bus;
let clock: number;
const tabs: Tab[] = [];

function openTab(id: string, visible = true): Tab {
  const target = new FakeTarget();
  const tab = { target, visible } as Tab;
  tab.lease = startTickLeaderLease({
    id,
    now: () => clock,
    createChannel: () => {
      tab.channel = new FakeChannel(bus);
      return tab.channel;
    },
    isVisible: () => tab.visible,
    target,
  });
  tabs.push(tab);
  return tab;
}

async function advance(ms: number): Promise<void> {
  clock += ms;
  await vi.advanceTimersByTimeAsync(ms);
}

function leaders(): Tab[] {
  return tabs.filter((t) => t.lease.isLeader());
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  bus = new Bus();
  clock = 0;
  tabs.length = 0;
});

afterEach(() => {
  for (const t of tabs) t.lease.stop();
  vi.useRealTimers();
});

describe("tickLeaderLease", () => {
  it("a single tab becomes leader after the probe window", async () => {
    const a = openTab("a");
    expect(a.lease.isLeader()).toBe(false);
    await advance(400);
    expect(a.lease.isLeader()).toBe(true);
  });

  it("a second tab follows the incumbent instead of stealing leadership", async () => {
    const a = openTab("b-incumbent");
    await advance(400);
    const b = openTab("a-newcomer"); // lower id, but incumbent answers the hello
    await advance(30_000);
    expect(a.lease.isLeader()).toBe(true);
    expect(b.lease.isLeader()).toBe(false);
  });

  it("takes over when the leader disappears without releasing (lease expiry)", async () => {
    const a = openTab("a");
    await advance(400);
    const b = openTab("b");
    await advance(1_000);
    expect(leaders()).toEqual([a]);
    // Leader tab crashes / is frozen: no release, no more heartbeats.
    bus.leave(a.channel);
    a.channel.postMessage = () => {};
    await advance(10_000);
    expect(b.lease.isLeader()).toBe(false); // lease (15 s) not yet lapsed
    await advance(15_000);
    expect(b.lease.isLeader()).toBe(true);
  });

  it("takes over immediately when the leader releases on pagehide", async () => {
    const a = openTab("a");
    await advance(400);
    const b = openTab("b");
    await advance(1_000);
    a.target.fire("pagehide");
    await advance(1);
    expect(a.lease.isLeader()).toBe(false);
    expect(b.lease.isLeader()).toBe(true);
  });

  it("a visible tab takes over from a hidden leader", async () => {
    const a = openTab("a");
    await advance(400);
    const b = openTab("b", false);
    await advance(1_000);
    expect(leaders()).toEqual([a]);
    // User switches tabs: a becomes hidden, b visible.
    a.visible = false;
    b.visible = true;
    b.target.fire("visibilitychange");
    a.target.fire("visibilitychange");
    await advance(10);
    expect(leaders()).toEqual([b]);
  });

  it("two simultaneous claims resolve to exactly one leader", async () => {
    openTab("a");
    openTab("b");
    openTab("c");
    await advance(400);
    await advance(10_000);
    expect(leaders()).toHaveLength(1);
  });

  it("is always leader without BroadcastChannel", () => {
    const lease = startTickLeaderLease({ createChannel: () => null, target: null });
    expect(lease.isLeader()).toBe(true);
    lease.stop();
  });
});
