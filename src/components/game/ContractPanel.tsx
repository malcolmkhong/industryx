'use client';

import React, { useMemo, useState } from 'react';
import { useGameStore, formatNumber } from '@/lib/game/state/store';
import type { GameStore } from '@/lib/game/state/store-types';
import { useShallow } from 'zustand/react/shallow';
import { CONTRACT_TEMPLATES } from '@/lib/game/config/configCache';
import { ALL_TIERS, getTierColor, getTierInfo } from '@/lib/game/progression/tiers';
import { RESOURCE_META } from '@/lib/game/catalog/ui/uiCatalog';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { formatRemaining, formatDuration } from '@/lib/utils/time';
import {
  ScrollText, Package, Clock, Check, X, AlertTriangle,
  Star, Trophy, Coins, FlaskConical, Globe, Lock, ChevronDown, ChevronRight
} from 'lucide-react';
import { type Contract } from "@/lib/game/shared/types/types";
import { GameItemTooltip } from '@/components/game/GameItemTooltip';
import { LoadingSpinner } from '@/components/game/shared/LoadingSpinner';
import { PanelStatCard } from '@/components/game/shared/PanelStatCard';
import { GameCard } from '@/components/game/shared/GameCard';
import { GameIcon } from '@/components/icons';

function ContractCard({ contract, store, fulfillingId, onFulfill }: { contract: Contract; store: GameStore; fulfillingId: string | null; onFulfill: (id: string) => void }) {
  const timePct = (contract.timeRemaining / contract.timeLimit) * 100;
  const canFulfill = contract.requiredResources.every(r => (store.resources[r.resource] ?? 0) >= r.amount);
  const isUrgent = timePct < 25;
  const tier = contract.gameTier ?? 0;
  const tierColor = getTierColor(tier);
  const tierInfo = getTierInfo(tier);

  return (
    <GameItemTooltip
      name={contract.name}
      icon={contract.icon}
      description={contract.description}
      category={contract.type}
      tier={tier}
      details={[
        ...contract.requiredResources.filter(r => RESOURCE_META[r.resource]).map(r => ({
          label: `Required: ${RESOURCE_META[r.resource].name}`,
          value: `${formatNumber(r.amount)}`,
          color: store.resources[r.resource] >= r.amount ? 'text-success' : 'text-danger',
        })),
        { label: 'Tier', value: `${tierInfo?.name ?? 'Unknown'}`, color: `text-[${tierColor}]` },
        { label: 'Time Limit', value: formatDuration(contract.timeLimit) },
        { label: 'Difficulty', value: `${'★'.repeat(contract.difficulty)}`, color: contract.difficulty >= 4 ? 'text-danger' : contract.difficulty >= 3 ? 'text-domain' : 'text-subtle' },
        { label: 'Money Reward', value: `$${formatNumber(contract.reward.money)}`, color: 'text-success' },
        ...(contract.reward.researchPoints ? [{ label: 'RP Reward', value: `${contract.reward.researchPoints} RP`, color: 'text-research' as string }] : []),
        ...(contract.reward.corporationPoints && contract.reward.corporationPoints > 0 ? [{ label: 'CP Reward', value: `${contract.reward.corporationPoints} CP`, color: 'text-premium' as string }] : []),
      ]}
      side="right"
    >
      <div className={`bg-background rounded-lg p-4 border-l-2 ${
        isUrgent ? 'border-l-danger border border-danger/40/50' :
        canFulfill ? 'border-l-success border border-success/30' :
        `border border-muted-label`
      }`} style={{ borderLeftColor: tierColor }}>
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <GameIcon icon={contract.icon} size={20} className="inline-flex" />
            <div>
              <div className="text-xs font-medium text-subtle">{contract.name}</div>
              <div className="text-[10px] text-subtle">{contract.description}</div>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            {/* Tier Badge */}
            <Badge
              variant="outline"
              className="text-[9px] border-0 px-1.5"
              style={{ backgroundColor: tierInfo?.bgColor, color: tierColor, borderColor: tierInfo?.borderColor }}
            >
              {tierInfo?.icon && <GameIcon icon={tierInfo.icon} size={12} className="inline-flex" />} T{tier}
            </Badge>
            <Badge variant="outline" className={`text-[9px] ${
              contract.difficulty >= 4 ? 'border-danger text-danger' :
              contract.difficulty >= 3 ? 'border-domain text-domain' :
              'border-muted-label text-subtle'
            }`}>
              <span
                className="inline-flex items-center"
                role="img"
                aria-label={`Difficulty ${contract.difficulty} of 5`}
              >
                {Array.from({ length: contract.difficulty }, (_, i) => (
                  <Star key={i} className="w-2.5 h-2.5 fill-current" aria-hidden="true" />
                ))}
              </span>
            </Badge>
            <Badge variant="outline" className="text-[9px] border-muted-label text-muted-label hidden sm:inline-flex">
              {contract.type}
            </Badge>
          </div>
        </div>

        {/* Required Resources */}
        <div className="flex flex-wrap gap-2 mb-3">
          {contract.requiredResources.filter(r => RESOURCE_META[r.resource]).map((r) => {
            const meta = RESOURCE_META[r.resource];
            const have = store.resources[r.resource] ?? 0;
            const enough = have >= r.amount;
            return (
              <div key={r.resource} className={`flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs transition-colors duration-300 ${
                enough ? 'bg-success/10 text-success' : 'bg-danger/10 text-danger'
              }`}>
                <GameIcon icon={meta.icon} size={14} className="inline-flex" />
                <span className="font-mono">{formatNumber(have)}/{formatNumber(r.amount)}</span>
              </div>
            );
          })}
        </div>

        {/* Time remaining */}
        <div className="mb-3">
          <div className="flex items-center justify-between text-[10px] mb-1">
            <span className="text-muted-label">
              <Clock className="w-2.5 h-2.5 inline mr-0.5" />
              Time Remaining
            </span>
            <span className={`font-mono ${isUrgent ? 'text-danger' : 'text-subtle'}`}>
              {formatRemaining(contract.timeRemaining)} / {formatDuration(contract.timeLimit)}
            </span>
          </div>
          <div
            className="h-2 bg-muted-label rounded-full overflow-hidden"
            role="progressbar"
            aria-valuenow={Math.round(timePct)}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`${contract.name} time remaining`}
          >
            <div
              className={`h-full rounded-full transition-all ${
                isUrgent ? 'bg-danger neon-pulse' : timePct < 50 ? 'bg-warning' : 'bg-brand'
              }`}
              style={{ width: `${timePct}%` }}
            />
          </div>
        </div>

        {/* Rewards */}
        <div className="flex items-center gap-3 mb-3 text-[10px]">
          <div className="flex items-center gap-1 text-success">
            <Coins className="w-3 h-3" />
            <span className="font-mono">${formatNumber(contract.reward.money)}</span>
          </div>
          {contract.reward.researchPoints && (
            <div className="flex items-center gap-1 text-research">
              <FlaskConical className="w-3 h-3" />
              <span className="font-mono">{contract.reward.researchPoints} RP</span>
            </div>
          )}
          {contract.reward.corporationPoints && contract.reward.corporationPoints > 0 && (
            <div className="flex items-center gap-1 text-premium">
              <Globe className="w-3 h-3" />
              <span className="font-mono">{contract.reward.corporationPoints} CP</span>
            </div>
          )}
        </div>

        {/* Fulfill button */}
        <Button
          onClick={() => onFulfill(contract.id)}
          disabled={!canFulfill || fulfillingId === contract.id}
          className={`w-full text-xs h-8 min-h-9 ${canFulfill ? 'bg-success hover:bg-success text-white' : 'bg-muted-label text-muted-label'}`}
          size="sm"
        >
          {fulfillingId === contract.id ? (
            <LoadingSpinner />
          ) : canFulfill ? (
            <><Check className="w-3.5 h-3.5 mr-1" /> Fulfill Contract</>
          ) : (
            <><Package className="w-3.5 h-3.5 mr-1" /> Need More Resources</>
          )}
        </Button>
      </div>
    </GameItemTooltip>
  );
}

const MemoizedContractCard = React.memo(ContractCard);

export function ContractPanel() {
  const store = useGameStore(useShallow((s) => ({ completedContracts: s.completedContracts, contracts: s.contracts, fulfillContract: s.fulfillContract, getPlayerGameTier: s.getPlayerGameTier, resources: s.resources })));
  const [selectedTierFilter, setSelectedTierFilter] = useState<number | null>(null);
  const [expandedHistory, setExpandedHistory] = useState(false);
  const [fulfillingId, setFulfillingId] = useState<string | null>(null);

  const handleFulfill = (id: string) => {
    setFulfillingId(id);
    store.fulfillContract(id);
    setTimeout(() => setFulfillingId(null), 300);
  };

  const playerTier = store.getPlayerGameTier();
  const activeContracts = store.contracts.filter(c => !c.completed && !c.failed);
  const completedContracts = store.contracts.filter(c => c.completed);
  const failedContracts = store.contracts.filter(c => c.failed);

  // Group active contracts by tier
  const contractsByTier = useMemo(() => {
    const groups: Record<number, Contract[]> = Object.fromEntries(
      ALL_TIERS.map(t => [t, [] as Contract[]])
    ) as Record<number, Contract[]>;
    const filtered = selectedTierFilter !== null
      ? activeContracts.filter(c => (c.gameTier ?? 0) === selectedTierFilter)
      : activeContracts;
    filtered.forEach(c => {
      const tier = c.gameTier ?? 0;
      if (!groups[tier]) groups[tier] = [];
      groups[tier].push(c);
    });
    return groups;
  }, [activeContracts, selectedTierFilter]);

  // Count available contract templates per tier
  const templateCountByTier = useMemo(() => {
    const counts: Record<number, number> = Object.fromEntries(
      ALL_TIERS.map(t => [t, 0])
    ) as Record<number, number>;
    CONTRACT_TEMPLATES.forEach(t => {
      const tier = t.gameTier ?? 0;
      counts[tier] = (counts[tier] || 0) + 1;
    });
    return counts;
  }, []);

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div>
          <h2 className="text-xl font-bold text-danger neon-glow-cyan tracking-wide">Contracts & Missions</h2>
          <p className="text-xs text-muted-label mt-0.5">Complete deliveries for rewards — contracts scale with your tier</p>
        </div>
        <div className="flex items-center gap-2">
          <Badge variant="outline" className="border-danger/50 text-danger bg-danger/20 text-xs">
            <ScrollText className="w-3 h-3 mr-1" />
            {activeContracts.length} active
          </Badge>
          <Badge variant="outline" className="border-success/50 text-success bg-success/20 text-xs">
            <Trophy className="w-3 h-3 mr-1" />
            {store.completedContracts} done
          </Badge>
        </div>
      </div>

      {/* Player Tier Progress Bar */}
      <GameCard>
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-2">
            <span className="text-sm font-semibold" style={{ color: getTierColor(playerTier) }}>
              <GameIcon icon={getTierInfo(playerTier)?.icon} size={14} className="inline-flex" /> Tier {playerTier}: {getTierInfo(playerTier)?.name}
            </span>
          </div>
          <span className="text-[10px] text-muted-label">Contracts unlock as you advance</span>
        </div>
        <div className="flex gap-1 h-3">
          {ALL_TIERS.map(tier => {
            const isUnlocked = tier <= playerTier;
            const isCurrent = tier === playerTier;
            return (
              <div
                key={tier}
                className={`flex-1 rounded-sm flex items-center justify-center text-[11px] font-bold transition-all ${
                  isUnlocked ? 'opacity-100' : 'opacity-30'
                } ${isCurrent ? 'ring-1 ring-white/20' : ''}`}
                style={{ backgroundColor: isUnlocked ? getTierColor(tier) : '#1e293b', color: isUnlocked ? '#000' : '#555' }}
              >
                {isUnlocked ? `T${tier}` : <Lock className="w-2 h-2" />}
              </div>
            );
          })}
        </div>
        <div className="flex justify-between mt-1.5 text-[9px] text-muted-label">
          {ALL_TIERS.map(tier => (
            <span key={tier} style={{ color: tier <= playerTier ? getTierColor(tier) : undefined }}>
              {getTierInfo(tier)?.name}
            </span>
          ))}
        </div>
      </GameCard>

      {/* Stats */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <PanelStatCard
          icon={<ScrollText className="w-4 h-4" />}
          label="Active"
          value={activeContracts.length.toString()}
          subtext="In progress"
          color="rose"
          trend={activeContracts.length > 0 ? 'up' : 'neutral'}
        />
        <PanelStatCard
          icon={<Trophy className="w-4 h-4" />}
          label="Completed"
          value={completedContracts.length.toString()}
          subtext="Fulfilled"
          color="green"
          trend={completedContracts.length > 0 ? 'up' : 'neutral'}
        />
        <PanelStatCard
          icon={<AlertTriangle className="w-4 h-4" />}
          label="Failed"
          value={failedContracts.length.toString()}
          subtext="Expired"
          color="red"
          trend={failedContracts.length > 0 ? 'down' : 'neutral'}
        />
        <PanelStatCard
          icon={<Coins className="w-4 h-4" />}
          label="Total Earned"
          value={`$${formatNumber(completedContracts.reduce((s, c) => s + c.reward.money, 0))}`}
          subtext="From contracts"
          color="purple"
          trend={completedContracts.length > 0 ? 'up' : 'neutral'}
        />
      </div>

      {/* Tier Filter */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-[10px] text-muted-label">Filter:</span>
        <button
          onClick={() => setSelectedTierFilter(null)}
          aria-pressed={selectedTierFilter === null}
          className={`px-2 py-1 rounded-md text-[10px] font-medium ${
            selectedTierFilter === null
              ? 'bg-danger/30 text-danger border border-700-rose/50'
              : 'bg-muted-label/30 text-muted-label border border-muted-label hover:bg-muted-label/50'
          }`}
        >
          All Tiers
        </button>
        {ALL_TIERS.map(tier => {
          const isUnlocked = tier <= playerTier;
          const isActive = selectedTierFilter === tier;
          const count = contractsByTier[tier]?.length ?? 0;
          return (
            <button
              key={tier}
              onClick={() => setSelectedTierFilter(isActive ? null : tier)}
              disabled={!isUnlocked}
              aria-pressed={isActive}
              className={`px-2 py-1 rounded-md text-[10px] font-medium flex items-center gap-1 ${
                !isUnlocked
                  ? 'bg-muted-label/20 text-dim border border-muted-label/50 cursor-not-allowed'
                  : isActive
                    ? 'border'
                    : 'bg-muted-label/30 text-subtle border border-muted-label hover:bg-muted-label/50'
              }`}
              style={isActive && isUnlocked ? {
                backgroundColor: getTierInfo(tier)?.bgColor,
                color: getTierColor(tier),
                borderColor: getTierInfo(tier)?.borderColor,
              } : undefined}
            >
              {isUnlocked ? (
                <>
                  <GameIcon icon={getTierInfo(tier)?.icon} size={12} className="inline-flex" /> T{tier}
                  {count > 0 && <span className="bg-muted-label rounded-full w-3.5 h-3.5 flex items-center justify-center text-[11px]">{count}</span>}
                </>
              ) : (
                <>
                  <Lock className="w-2.5 h-2.5" /> T{tier}
                </>
              )}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Active Contracts - Grouped by Tier */}
        <div className="lg:col-span-2 space-y-4">
          {activeContracts.length === 0 ? (
            <GameCard className="p-8 text-center">
              <ScrollText className="w-10 h-10 text-dim mx-auto mb-2" />
              <p className="text-xs text-muted-label">No contracts available. Keep playing to unlock new contracts!</p>
            </GameCard>
          ) : (
            // Group by tier
            ALL_TIERS.filter(tier => (contractsByTier[tier]?.length ?? 0) > 0).map(tier => {
              const tierContracts = contractsByTier[tier];
              const info = getTierInfo(tier);
              return (
                <div key={tier} className="space-y-2">
                  <div className="flex items-center gap-2 px-1">
                    <div className="w-1.5 h-4 rounded-full" style={{ backgroundColor: getTierColor(tier) }} />
                    <span className="text-xs font-semibold" style={{ color: getTierColor(tier) }}>
                      <GameIcon icon={info?.icon} size={12} className="inline-flex" /> Tier {tier}: {info?.name}
                    </span>
                    <span className="text-[10px] text-muted-label">({tierContracts.length} contract{tierContracts.length !== 1 ? 's' : ''})</span>
                    <div className="flex-1 h-px" style={{ backgroundColor: getTierInfo(tier)?.borderColor }} />
                  </div>
                  <div className="space-y-3">
                    {tierContracts.map(contract => (
                      <MemoizedContractCard key={contract.id} contract={contract} store={store as GameStore} fulfillingId={fulfillingId} onFulfill={handleFulfill} />
                    ))}
                  </div>
                </div>
              );
            })
          )}

          {/* Completed & Failed */}
          {(completedContracts.length > 0 || failedContracts.length > 0) && (
            <GameCard className="p-0">
              <button
                onClick={() => setExpandedHistory(!expandedHistory)}
                className="w-full flex items-center gap-2 p-4 hover:bg-white/2 transition-colors"
                aria-label={expandedHistory ? 'Collapse contract history' : 'Expand contract history'}
                aria-expanded={expandedHistory}
              >
                <Trophy className="w-4 h-4 text-success" />
                <h3 className="text-sm font-semibold text-success">Contract History</h3>
                <span className="text-[10px] text-muted-label">({completedContracts.length} done, {failedContracts.length} failed)</span>
                <div className="ml-auto">
                  {expandedHistory ? <ChevronDown className="w-4 h-4 text-muted-label" /> : <ChevronRight className="w-4 h-4 text-muted-label" />}
                </div>
              </button>
              {expandedHistory && (
                <div className="px-4 pb-4 space-y-1.5 max-h-80 overflow-y-auto game-scrollbar">
                  {[...completedContracts.slice(-15).reverse(), ...failedContracts.slice(-5).reverse()].map(c => {
                    const tier = c.gameTier ?? 0;
                    return (
                      <div key={c.id} className={`flex items-center justify-between px-3 py-1.5 rounded-lg text-xs ${
                        c.completed ? 'bg-success/10' : 'bg-danger/10'
                      }`}>
                        <div className="flex items-center gap-2">
                          <div className="w-1 h-3 rounded-full" style={{ backgroundColor: getTierColor(tier) }} />
                          <GameIcon icon={c.icon} size={14} className="inline-flex" />
                          <span className={c.completed ? 'text-success' : 'text-danger'}>{c.name}</span>
                          <span className="text-[9px] text-muted-label">T{tier}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          {c.completed ? (
                            <Badge className="text-[11px] bg-success/20 text-success border-0">
                              <Check className="w-2.5 h-2.5 mr-0.5" /> Done
                            </Badge>
                          ) : (
                            <Badge className="text-[11px] bg-danger/20 text-danger border-0">
                              <X className="w-2.5 h-2.5 mr-0.5" /> Failed
                            </Badge>
                          )}
                          {c.completed && (
                            <span className="text-success font-mono">${formatNumber(c.reward.money)}</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </GameCard>
          )}
        </div>

        {/* Sidebar */}
        <div className="space-y-4">
          {/* Available Contract Pool by Tier */}
          <GameCard>
            <div className="flex items-center gap-2 mb-3">
              <Star className="w-4 h-4 text-danger" />
              <h3 className="text-sm font-semibold text-danger">Contract Pool</h3>
            </div>
            <div className="space-y-2">
              {ALL_TIERS.map(tier => {
                const isUnlocked = tier <= playerTier;
                const info = getTierInfo(tier);
                const templateCount = templateCountByTier[tier] ?? 0;
                return (
                  <div key={tier} className={`flex items-center gap-2 p-2 rounded-lg text-xs ${
                    isUnlocked ? '' : 'opacity-40'
                  }`} style={{ backgroundColor: info?.bgColor }}>
                    <div className="w-2 h-2 rounded-full" style={{ backgroundColor: getTierColor(tier) }} />
                    <span className="font-medium" style={{ color: isUnlocked ? getTierColor(tier) : '#555' }}>
                      {info?.icon && <GameIcon icon={info.icon} size={12} className="inline-flex" />} T{tier}: {info?.name}
                    </span>
                    <span className="text-muted-label ml-auto">{templateCount} types</span>
                    {!isUnlocked && <Lock className="w-3 h-3 text-muted-label" />}
                  </div>
                );
              })}
            </div>
          </GameCard>

          {/* Contract Stats */}
          <GameCard>
            <div className="flex items-center gap-2 mb-3">
              <Star className="w-4 h-4 text-danger" />
              <h3 className="text-sm font-semibold text-danger">Contract Stats</h3>
            </div>
            <div className="space-y-2 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-label">Success Rate</span>
                <span className="text-success font-mono">
                  {store.contracts.length > 0
                    ? ((completedContracts.length / store.contracts.length) * 100).toFixed(0)
                    : 0}%
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-label">Total Rewards</span>
                <span className="text-success font-mono">${formatNumber(completedContracts.reduce((s, c) => s + c.reward.money, 0))}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-label">RP Earned</span>
                <span className="text-research font-mono">{completedContracts.reduce((s, c) => s + (c.reward.researchPoints ?? 0), 0)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-label">CP Earned</span>
                <span className="text-premium font-mono">{completedContracts.reduce((s, c) => s + (c.reward.corporationPoints ?? 0), 0)}</span>
              </div>
            </div>
          </GameCard>

          {/* Tips */}
          <GameCard>
            <div className="flex items-center gap-2 mb-3">
              <AlertTriangle className="w-4 h-4 text-subtle" />
              <h3 className="text-sm font-semibold text-subtle">Contract Tips</h3>
            </div>
            <div className="space-y-2 text-[11px] text-muted-label">
              <p>• Contracts now match your factory tier!</p>
              <p>• Higher tier = better rewards & CP</p>
              <p>• Build higher-tier buildings to unlock T1-T3 contracts</p>
              <p>• ★★★★+ contracts give Corporation Points</p>
              <p>• Fulfill early to avoid running out of time</p>
              <p>• Auto-Trading automation can auto-fulfill</p>
            </div>
          </GameCard>
        </div>
      </div>
    </div>
  );
}
