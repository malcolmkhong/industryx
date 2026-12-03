'use client';

import { useEffect, useRef } from 'react';
import { useGameStore } from '@/lib/game/state/store';
import type { MarketNews } from '@/lib/game/market/marketSimulator';
import type { ResourceType } from '@/lib/game/shared/types/types';
import {
  parseClientGlobalMarketEvent,
  setActiveGlobalMarketEvent,
} from '@/lib/game/market/globalEvents/clientGlobalMarketEvent';
import {
  recordServerDateHeaderSample,
  recordServerIsoSample,
} from '@/lib/hooks/page/worldClock/serverClockStore';

type ServerNewsCategory =
  | 'price_move'
  | 'volatility'
  | 'correlation'
  | 'sector'
  | 'trade';

interface ServerMarketNewsItem {
  id?: string;
  title: string;
  description: string;
  affectedResources: string[];
  impactSummary?: string;
  severity?: 'low' | 'medium' | 'high';
  category?: ServerNewsCategory;
  textSource?: 'llm' | 'fallback';
  gameTick?: number;
}

interface MarketState {
  tick: number;
  prices: Array<{
    resource: string;
    currentPrice: number;
    basePrice: number;
    trend: 'up' | 'down' | 'stable';
    volume: number;
  }>;
  news: ServerMarketNewsItem[];
  volatility: number;
  /** Display-only notice of the event already applied to `prices`. */
  activeGlobalEvent?: unknown;
  /** DB-clock ISO, present when the server evaluated an event. */
  serverTime?: unknown;
}

/**
 * Feed the header world clock from the market poll. This poll runs in
 * every tab for every player (guests included, no session needed), so the
 * clock has a server time source even in non-leader tabs without a
 * heartbeat. A millisecond `serverTime` body sample wins over the
 * whole-second HTTP `Date` header (serverClockStore enforces precedence).
 */
export function recordMarketStateClockSample(
  data: { serverTime?: unknown },
  res: { headers: { get(name: string): string | null } },
  sentAtPerfMs: number,
  receivedAtPerfMs: number,
): void {
  if (
    data.serverTime !== undefined &&
    recordServerIsoSample(data.serverTime, sentAtPerfMs, receivedAtPerfMs)
  ) {
    return;
  }
  recordServerDateHeaderSample(res.headers.get('date'), sentAtPerfMs, receivedAtPerfMs);
}

const POLL_INTERVAL = 10000; // 10 seconds
const MAX_BACKOFF_MS = 120_000; // 2 minutes

export function normalizeServerMarketNews(
  news: ServerMarketNewsItem[],
  tick: number,
): MarketNews[] {
  return news.map((item, index) => {
    const affectedResources = item.affectedResources.filter(
      Boolean,
    ) as ResourceType[];
    const firstResource = affectedResources[0] ?? 'market';

    return {
      id: item.id ?? `server-market-${tick}-${index}`,
      title: item.title,
      description: item.description,
      affectedResources,
      impactSummary: item.impactSummary ?? `${firstResource} market update`,
      severity: item.severity ?? 'medium',
      gameTick: item.gameTick ?? tick,
      category: item.category ?? 'price_move',
      textSource: item.textSource ?? 'llm',
    };
  });
}

/**
 * Next poll delay after `consecutiveFailures` failed polls: the base
 * interval on success, doubling per failure, capped at MAX_BACKOFF_MS.
 */
export function nextMarketPollDelay(consecutiveFailures: number): number {
  if (consecutiveFailures <= 0) return POLL_INTERVAL;
  const exp = Math.min(consecutiveFailures, 6);
  return Math.min(POLL_INTERVAL * 2 ** exp, MAX_BACKOFF_MS);
}

function isMarketState(value: unknown): value is MarketState {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<MarketState>;
  return (
    typeof v.tick === 'number' &&
    Number.isFinite(v.tick) &&
    Array.isArray(v.prices) &&
    Array.isArray(v.news) &&
    typeof v.volatility === 'number' &&
    Number.isFinite(v.volatility)
  );
}

/**
 * Polls the server-authoritative market snapshot.
 *
 * - Self-scheduling timeout (no overlapping requests).
 * - Paused while the tab is hidden; polls immediately on return when the
 *   last poll is stale.
 * - Exponential backoff on HTTP/network/shape failures, reset on success.
 * - Failures keep the last known snapshot (never fabricates market data).
 */
export function useServerMarket() {
  const lastTick = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;
    let failures = 0;
    let lastPollAt = 0;

    const clearTimer = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    };

    const schedule = (delay: number) => {
      clearTimer();
      if (cancelled || document.visibilityState !== 'visible') return;
      timer = setTimeout(() => void poll(), delay);
    };

    const poll = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      lastPollAt = Date.now();
      try {
        const sentAtPerfMs = performance.now();
        const res = await fetch('/api/market/state');
        const receivedAtPerfMs = performance.now();
        if (!res.ok) throw new Error(`market state HTTP ${res.status}`);
        const data: unknown = await res.json();
        if (!isMarketState(data)) throw new Error('invalid market state');
        failures = 0;
        if (cancelled) return;
        recordMarketStateClockSample(data, res, sentAtPerfMs, receivedAtPerfMs);
        // The event notice can change between market ticks; record it
        // before the tick dedupe below.
        setActiveGlobalMarketEvent(
          parseClientGlobalMarketEvent(data.activeGlobalEvent, receivedAtPerfMs),
        );
        if (data.tick <= lastTick.current) return;
        lastTick.current = data.tick;

        useGameStore.setState({
          serverMarket: {
            prices: data.prices,
            news: data.news,
            tick: data.tick,
            volatility: data.volatility,
          },
          marketNews: normalizeServerMarketNews(data.news, data.tick),
        });
      } catch {
        // Keep last known server market snapshot; back off.
        failures += 1;
      } finally {
        finishPoll();
      }
    };

    // Sync helper: JS is single-threaded, so resetting the guard here
    // cannot race with another poll() (they bail while inFlight is set).
    function finishPoll() {
      inFlight = false;
      schedule(nextMarketPollDelay(failures));
    }

    const onVisibilityChange = () => {
      if (document.visibilityState !== 'visible') {
        clearTimer();
        return;
      }
      const elapsed = Date.now() - lastPollAt;
      const due = nextMarketPollDelay(failures);
      schedule(Math.max(0, due - elapsed));
    };

    // Poll right away: the market snapshot, the global event notice and
    // the header clock sample are all wanted on first paint.
    schedule(0);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      cancelled = true;
      clearTimer();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  return null;
}
