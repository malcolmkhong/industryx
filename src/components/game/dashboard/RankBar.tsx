'use client';

/**
 * RankBar — dashboard rank summary. Owns its own store selectors and is
 * memoized (no props), so DashboardPanel re-renders do not re-render it.
 */
import { memo, useMemo } from 'react';
import { Package } from 'lucide-react';
import { useGameStore } from '@/lib/game/state/store';
import { RANK_THRESHOLDS } from '@/lib/game/config/configCache';
import { useConfigVersion } from '@/components/providers/GameConfigProvider';
import { computeRankProgress, computeRankScore } from '@/lib/game/progression/rank/rankProgress';
import { useNavigateToTab } from '@/lib/hooks/page/useNavigateToTab';
import { TierCard } from '@/components/game/shared/TierCard';
import { Button } from '@/components/ui/button';

function RankBarImpl() {
  const totalMoneyEarned = useGameStore((s) => s.totalMoneyEarned);
  const buildings = useGameStore((s) => s.buildings);
  const completedResearch = useGameStore((s) => s.completedResearch);
  const contractsCompleted = useGameStore((s) => s.stats.contractsCompleted);
  const totalPrestiges = useGameStore((s) => s.prestigeState.totalPrestiges);
  const navigateToTab = useNavigateToTab();

  // RANK_THRESHOLDS is a live module binding replaced when runtime config
  // loads. configVersion bumps on every load so the memo recomputes;
  // without it a first render before config load stays on the fallback
  // forever (memo() + no props).
  const configVersion = useConfigVersion();

  const rank = useMemo(
    () =>
      computeRankProgress(
        computeRankScore({
          totalMoneyEarned,
          buildingCount: buildings?.length,
          completedResearchCount: completedResearch?.length,
          contractsCompleted,
          totalPrestiges,
        }),
        RANK_THRESHOLDS,
      ),
    // configVersion is an intentional invalidation key (see above).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [buildings, completedResearch, contractsCompleted, totalMoneyEarned, totalPrestiges, configVersion],
  );

  const nextRankScore = rank.nextRankScore;
  const hasNextRank = nextRankScore !== null;

  return (
    <div
      className="game-card rounded-xl bg-card p-4 border border-border relative overflow-hidden"
      style={{ borderColor: `${rank.color}30` }}
    >
      {/* Background glow */}
      <div
        className="absolute inset-0 opacity-[0.03]"
        style={{ background: `radial-gradient(ellipse at 20% 50%, ${rank.color}, transparent 70%)` }}
      />

      <div className="relative z-10 flex items-center gap-4">
        <div className="flex-1 min-w-0">
          <TierCard
            label="Rank"
            name={rank.name}
            score={rank.score}
            color={rank.color}
            gameIcon={rank.icon}
            nextLabel={rank.nextRankName ?? undefined}
            nextScore={hasNextRank ? nextRankScore : undefined}
            progress={rank.progress}
            isMax={!hasNextRank}
          />
        </div>

        {/* Quick storage upgrade button */}
        <div className="hidden sm:flex flex-col items-center gap-1">
          <Button
            variant="outline"
            size="sm"
            className="h-8 text-[10px] border-premium/50/50 text-premium hover:bg-premium/20/20"
            onClick={() => navigateToTab('storage')}
          >
            <Package className="w-3 h-3 mr-1" />
            Upgrade Storage
          </Button>
        </div>
      </div>
    </div>
  );
}

export const RankBar = memo(RankBarImpl);
