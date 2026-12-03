import { describe, expect, it } from 'vitest';

import {
  nextMarketPollDelay,
  normalizeServerMarketNews,
} from '@/lib/hooks/useServerMarket';

describe('nextMarketPollDelay', () => {
  it('uses the base 10s interval when healthy', () => {
    expect(nextMarketPollDelay(0)).toBe(10_000);
  });

  it('doubles per consecutive failure and caps at 2 minutes', () => {
    expect(nextMarketPollDelay(1)).toBe(20_000);
    expect(nextMarketPollDelay(2)).toBe(40_000);
    expect(nextMarketPollDelay(3)).toBe(80_000);
    expect(nextMarketPollDelay(4)).toBe(120_000);
    expect(nextMarketPollDelay(50)).toBe(120_000);
  });
});

describe('normalizeServerMarketNews', () => {
  it('maps persisted server market news into UI market news shape', () => {
    const news = normalizeServerMarketNews(
      [
        {
          id: 'market-42-0',
          title: 'Iron rallies',
          description: 'AI market report from server.',
          affectedResources: ['iron'],
          impactSummary: 'iron +12.0%',
          severity: 'high',
          category: 'price_move',
          textSource: 'llm',
          gameTick: 42,
        },
      ],
      42,
    );

    expect(news).toEqual([
      {
        id: 'market-42-0',
        title: 'Iron rallies',
        description: 'AI market report from server.',
        affectedResources: ['iron'],
        impactSummary: 'iron +12.0%',
        severity: 'high',
        category: 'price_move',
        textSource: 'llm',
        gameTick: 42,
      },
    ]);
  });
});
