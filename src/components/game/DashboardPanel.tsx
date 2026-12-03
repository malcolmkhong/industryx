'use client';

import { useMemo, useState } from 'react';
import { useGameStore, formatNumber, getBuildingCost, isBuildingUnlocked, computeNetIncomePerMinute } from '@/lib/game/state/store';
import { BUILDING_DEFS, RESOURCE_META, RESEARCH_TREE } from '@/lib/game/config/configCache';
import { useConfigVersion } from '@/components/providers/GameConfigProvider';
import { useDailyRewardSchedule } from '@/lib/hooks/page/useDailyRewardSchedule';
import { PanelStatCard } from '@/components/game/shared/PanelStatCard';
import { TierCard } from '@/components/game/shared/TierCard';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { useTickFormat } from '@/lib/hooks/useTickFormat';
import { useNavigateToTab } from '@/lib/hooks/page/useNavigateToTab';
import { formatByMode, formatRemaining, formatDuration } from '@/lib/utils/time';
import {
  Factory, Users, Zap, TrendingUp, AlertTriangle, FlaskConical,
  Activity, Pickaxe, Cog, Shield, Clock, Bell,
  ArrowUpRight, ArrowDownRight, Timer,
  Database, Wrench, Globe, ArrowRight, Trophy,
  CheckCircle2, XCircle, Pin, X as XIcon,
  Gauge, Wallet, BarChart3, DollarSign, Gem, Crown, Star,
  GitBranch
} from 'lucide-react';
import type { BuildingType, ResourceType } from "@/lib/game/shared/types/types";
import { motion, AnimatePresence } from 'framer-motion';
import { GameIcon } from '@/components/icons';
import { DashboardSection, BuildingCategoryRow } from '@/components/game/dashboard/DashboardLayoutParts';
import { RankBar } from '@/components/game/dashboard/RankBar';
import { WeatherInfoCard } from '@/components/game/dashboard/WeatherInfoCard';
import { IncomeChart } from '@/components/game/dashboard/IncomeChart';
import { EfficiencyRing } from '@/components/game/dashboard/EfficiencyRing';

export function DashboardPanel() {
  useConfigVersion();
  // H1 FIX: Use specific selectors instead of full-store subscription.
  // Each useGameStore((s) => s.X) creates a subscription that only re-renders
  // when that specific slice changes. This eliminates the "10-100 rerenders/sec"
  // class of full-store subscription and is the highest-impact render fix.
  const buildings = useGameStore((s) => s.buildings);
  const resources = useGameStore((s) => s.resources);
  const resourceCapacity = useGameStore((s) => s.resourceCapacity);
  const [tickFormat] = useTickFormat();
  const money = useGameStore((s) => s.money);
  const totalMoneyEarned = useGameStore((s) => s.totalMoneyEarned);
  const powerGrid = useGameStore((s) => s.powerGrid);
  const researchPoints = useGameStore((s) => s.researchPoints);
  const completedResearch = useGameStore((s) => s.completedResearch);
  const prestigeState = useGameStore((s) => s.prestigeState);
  const workers = useGameStore((s) => s.workers);
  const productionSnapshot = useGameStore((s) => s.productionSnapshot);
  // C-007: shared income formula needs the configured payout interval
  // and the current game speed (including prestige gameSpeed bonus).
  const gameSpeed = useGameStore((s) => s.gameSpeed);
  const payoutConfig = useGameStore((s) => s.payoutConfig);
  const effectiveSpeed =
    gameSpeed *
    (1 +
      prestigeState.bonuses
        .filter((b) => b.purchased && b.effect.type === "gameSpeed")
        .reduce((sum, b) => sum + b.effect.value, 0));
  const activeResearch = useGameStore((s) => s.activeResearch);
  const researchProgress = useGameStore((s) => s.researchProgress);
  const notifications = useGameStore((s) => s.notifications);
  const quests = useGameStore((s) => s.quests);
  const trackedQuest = useGameStore((s) => s.trackedQuest);
  const activeEvents = useGameStore((s) => s.activeEvents);
  const stats = useGameStore((s) => s.stats);
  const buildBuilding = useGameStore((s) => s.buildBuilding);
  const clearNotifications = useGameStore((s) => s.clearNotifications);
  const setTrackedQuest = useGameStore((s) => s.setTrackedQuest);
  const navigateToTab = useNavigateToTab();
  const [operationsOpen, setOperationsOpen] = useState(true);
  const [productionOpen, setProductionOpen] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);

  // Computed values
  const totalBuildings = buildings.length;
  const activeBuildings = buildings.filter(b => b.active).length;
  const totalWorkers = workers.length;
  const assignedWorkers = workers.filter(w => w.assignedTo).length;
  const workerEfficiency = totalWorkers > 0
    ? workers.reduce((s, w) => s + w.efficiency, 0) / totalWorkers
    : 0;

  const powerPercent = powerGrid.totalConsumption > 0
    ? Math.min(100, (powerGrid.totalProduction / powerGrid.totalConsumption) * 100)
    : powerGrid.totalProduction > 0 ? 100 : 0;

  const powerSurplus = powerGrid.totalProduction - powerGrid.totalConsumption;

  // Top resources by value
  // L3 FIX: include all tiers (Tier 0-5) so finished/refined products are visible,
  // not just raw materials. Sort by amount to surface the most-stocked items.
  const topResources = useMemo(() => {
    return (Object.keys(resources) as ResourceType[])
      .map(r => ({
        resource: r,
        amount: resources[r],
        capacity: resourceCapacity[r],
        meta: RESOURCE_META[r],
      }))
      .filter(r => r.amount > 0)
      .sort((a, b) => b.amount - a.amount)
      .slice(0, 6);
  }, [resources, resourceCapacity]);

  // Production rates — use store's computed rates which include all bonuses
  // (mega project, prestige, research, worker, event, weather, etc.)
  const productionRates = productionSnapshot.production;

  // Production rate summary items
  const topProductionRates = useMemo(() => {
    return (Object.entries(productionRates) as [ResourceType, number][])
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);
  }, [productionRates]);

  // Category counts
  const extractorCount = buildings.filter(b => BUILDING_DEFS[b.type]?.category === 'extractor').length;
  const factoryCount = buildings.filter(b => BUILDING_DEFS[b.type]?.category === 'factory').length;
  const powerCount = buildings.filter(b => BUILDING_DEFS[b.type]?.category === 'power').length;

  // Active research info
  const activeResearchInfo = useMemo(() => {
    if (!activeResearch) return null;
    const node = RESEARCH_TREE.find(r => r.id === activeResearch);
    if (!node) return null;
    return {
      name: node.name,
      icon: node.icon,
      progress: Math.min(100, (researchProgress / node.timeRequired) * 100),
      timeRequired: node.timeRequired,
    };
  }, [activeResearch, researchProgress]);

  // Recent notifications (last 5)
  const recentNotifications = notifications.slice(0, 5);

  // Activity Feed - last 8 game events from notifications
  const activityFeed = useMemo(() => {
    return notifications.slice(0, 8).map(n => ({
      ...n,
      icon: n.type === 'success' ? 'lucide:check-circle-2' :
            n.type === 'warning' ? 'lucide:alert-triangle' :
            n.type === 'error' ? 'lucide:x-circle' :
            'lucide:bell',
    }));
  }, [notifications]);

  // RP accumulation rate
  // M4 FIX: use productionSnapshot.researchPointsPerTick (includes all bonuses:
  // prestige, research, weather, events, workers) instead of a hardcoded formula
  // that only counted aiLab buildings.
  const rpPerTick = useMemo(() => {
    return productionSnapshot.rpIncomeRate || 0;
  }, [productionSnapshot.rpIncomeRate]);

  // Quick build options
  const quickBuildTypes: BuildingType[] = ['ironMine', 'waterExtractor', 'coalGenerator', 'smelter'];

  const handleBuild = (type: BuildingType) => {
    buildBuilding(type);
  };

  // Daily reward badge: same rule as the server claim validator
  // (getClaimableDailyReward) — the NEW streak's slot, once per UTC day,
  // including first-time players (empty track, no lastLoginDate).
  const { schedule: dailyRewardSchedule } = useDailyRewardSchedule();
  const hasUnclaimedDailyReward = dailyRewardSchedule.status === 'claimable';
  const claimableDailyRewardDay =
    dailyRewardSchedule.status === 'claimable' ? dailyRewardSchedule.day : null;

  // Empire Score calculation
  const empireScore = useMemo(() => {
    return Math.floor(
      totalBuildings * 10 +
      activeBuildings * 20 +
      completedResearch.length * 50 +
      money / 1000 +
      totalMoneyEarned / 10000
    );
  }, [totalBuildings, activeBuildings, completedResearch.length, money, totalMoneyEarned]);

  // Empire tier info
  const empireTier = useMemo(() => {
    if (empireScore >= 50000) return { name: 'Diamond', color: '#b9f2ff', lucideIcon: <Gem className="w-4 h-4" />, nextThreshold: null, nextTierName: null, progress: 1 };
    if (empireScore >= 10000) return { name: 'Platinum', color: '#e5e4e2', lucideIcon: <Crown className="w-4 h-4" />, nextThreshold: 50000, nextTierName: 'Diamond', progress: (empireScore - 10000) / 40000 };
    if (empireScore >= 2000) return { name: 'Gold', color: '#ffd700', lucideIcon: <Trophy className="w-4 h-4" />, nextThreshold: 10000, nextTierName: 'Platinum', progress: (empireScore - 2000) / 8000 };
    if (empireScore >= 500) return { name: 'Silver', color: '#c0c0c0', lucideIcon: <Star className="w-4 h-4" />, nextThreshold: 2000, nextTierName: 'Gold', progress: (empireScore - 500) / 1500 };
    return { name: 'Bronze', color: '#cd7f32', lucideIcon: <Shield className="w-4 h-4" />, nextThreshold: 500, nextTierName: 'Silver', progress: empireScore / 500 };
  }, [empireScore]);

  // Economy summary values
  const economySummary = useMemo(() => {
    const payoutPerCycle = productionSnapshot.payoutPerCycle || 0;
    // C-007 (BUILDING_PRODUCTION_AUDIT §10.4, 2026-07-16):
    // Use the same formula as the headers — `payoutPerCycle * 6` was
    // correct only at 1x speed with a 10s payout interval and silently
    // diverged from the header income at any other game speed.
    const netIncomePerMin = computeNetIncomePerMinute(
      payoutPerCycle,
      effectiveSpeed,
      payoutConfig.basePayoutInterval,
    );
    
    // Total assets: sum of resources * estimated value (tier-based pricing)
    const resourceValues: Record<number, number> = { 0: 1, 1: 5, 2: 20, 3: 100 };
    let totalAssetsValue = money;
    for (const [res, amount] of Object.entries(resources)) {
      const meta = RESOURCE_META[res as ResourceType];
      if (meta && amount > 0) {
        const valuePerUnit = resourceValues[meta.tier] || 1;
        totalAssetsValue += amount * valuePerUnit;
      }
    }
    
    // Storage utilization - weighted by tier cap so high-tier resources
    // (which have larger storage upgrades) count proportionally more.
    // M5 FIX: weight by (tier + 1) so tier-3 resources count 4x more than tier-0.
    let totalStored = 0;
    let totalCapacity = 0;
    for (const res of Object.keys(resources) as ResourceType[]) {
      const meta = RESOURCE_META[res];
      const tierWeight = (meta?.tier ?? 0) + 1;
      totalStored += (resources[res] || 0) * tierWeight;
      totalCapacity += (resourceCapacity[res] || 0) * tierWeight;
    }
    const storageUtilization = totalCapacity > 0 ? (totalStored / totalCapacity) * 100 : 0;
    
    return { netIncomePerMin, totalAssetsValue, storageUtilization };
  }, [productionSnapshot.payoutPerCycle, money, resources, resourceCapacity, effectiveSpeed, payoutConfig.basePayoutInterval]);

  return (
    <div className="space-y-4">
      {/* DAILY REWARD AVAILABLE BANNER */}
      {hasUnclaimedDailyReward && (
        <motion.button
          initial={{ opacity: 0, y: -10 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.4, type: 'spring' }}
          onClick={() => navigateToTab('dailyRewards')}
          className="w-full bg-linear-to-r from-900-pink/25 via-research/20/20 to-premium/30/25 border border-premium/30 rounded-xl p-3 flex items-center justify-between gap-3 flex-wrap sm:flex-nowrap group hover:border-400-pink/50 cursor-pointer"
        >
          <div className="flex items-center gap-3 min-w-0">
            <GameIcon icon="game-icons:present" size={24} className="animate-bounce" />
            <div className="text-left min-w-0">
              <p className="text-sm font-bold text-premium group-hover:text-premium/40 transition-colors">Daily Reward Available!</p>
              <p className="text-[10px] text-subtle">Click to claim your daily login bonus</p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-[10px] text-premium/70 uppercase tracking-wider font-semibold">Day {claimableDailyRewardDay}</span>
            <ArrowRight className="w-4 h-4 text-premium/50 group-hover:text-premium group-hover:translate-x-0.5 transition-all" />
          </div>
        </motion.button>
      )}

      {/* RANK BAR */}
      <RankBar />

      {/* EMPIRE SCORE CARD */}
      <motion.div
        initial={{ opacity: 0, y: -5 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.5 }}
        className="game-card rounded-xl bg-card p-4 border border-border relative overflow-hidden"
        style={{ borderColor: `${empireTier.color}30` }}
      >
        <div className="absolute inset-0 opacity-[0.03]" style={{ background: `radial-gradient(ellipse at 30% 50%, ${empireTier.color}, transparent 70%)` }} />
        <div className="relative z-10 flex items-center gap-4">
          <div className="flex-1 min-w-0">
            <TierCard
              label="Empire Score"
              name={empireTier.name}
              score={empireScore}
              color={empireTier.color}
              lucideIcon={empireTier.lucideIcon}
              nextLabel={empireTier.nextTierName ?? undefined}
              nextScore={empireTier.nextThreshold ?? undefined}
              progress={empireTier.progress}
              isMax={empireTier.nextThreshold === null}
            />
          </div>
          {/* Score breakdown mini-stats */}
          <div className="hidden md:flex flex-col gap-1 text-[10px]">
            <div className="flex items-center gap-1.5 text-muted-label">
              <Factory className="w-3 h-3" />
              <span>{totalBuildings}×10</span>
              <span className="text-subtle font-mono">= {totalBuildings * 10}</span>
            </div>
            <div className="flex items-center gap-1.5 text-muted-label">
              <Activity className="w-3 h-3" />
              <span>{activeBuildings}×20</span>
              <span className="text-subtle font-mono">= {activeBuildings * 20}</span>
            </div>
            <div className="flex items-center gap-1.5 text-muted-label">
              <FlaskConical className="w-3 h-3" />
              <span>{completedResearch.length}×50</span>
              <span className="text-subtle font-mono">= {completedResearch.length * 50}</span>
            </div>
          </div>
        </div>
      </motion.div>

      {/* TRACKED QUEST INDICATOR */}
      {trackedQuest && (() => {
        const trackedQuestData = quests.find(q => q.id === trackedQuest);
        if (!trackedQuestData || trackedQuestData.claimed) return null;
        const tProgress = trackedQuestData.steps.length > 0 
          ? trackedQuestData.steps.reduce((sum, s) => sum + Math.min(1, s.current / Math.max(1, s.target)), 0) / trackedQuestData.steps.length 
          : 0;
        const currentStep = trackedQuestData.steps.find(s => !s.completed);
        return (
          <motion.div
            className="bg-linear-to-r from-brand/15 to-success/30/10 border border-brand/25 rounded-xl p-3"
          >
            <div className="flex items-center justify-between mb-1.5">
              <div className="flex items-center gap-1.5">
                <Pin className="w-3 h-3 text-brand" />
                <span className="text-[10px] text-brand uppercase tracking-wider font-semibold">Tracked Quest</span>
              </div>
              <button
                onClick={() => setTrackedQuest(null)}
                aria-label="Untrack Quest"
                className="text-muted-label hover:text-subtle p-0.5 rounded hover:bg-muted-label/50 transition-colors"
              >
                <XIcon className="w-3 h-3" />
              </button>
            </div>
            <div className="flex items-center gap-2.5">
              <GameIcon icon={trackedQuestData.icon} size={20} className="inline-flex" />
              <div className="flex-1 min-w-0">
                <p className="text-xs text-subtle font-medium truncate">{trackedQuestData.name}</p>
                {currentStep && (
                  <p className="text-[10px] text-muted-label truncate">{currentStep.description}: {Math.min(currentStep.current, currentStep.target)}/{currentStep.target}</p>
                )}
              </div>
              <div className="text-right shrink-0">
                <div className="text-[10px] text-brand font-mono">{Math.round(tProgress * 100)}%</div>
                <div className="w-16 h-1 bg-muted-label rounded-full overflow-hidden mt-0.5">
                  <div className="h-full bg-brand rounded-full" style={{ width: `${tProgress * 100}%` }} />
                </div>
              </div>
            </div>
            <div className="flex items-center gap-2 mt-1.5 text-[9px]">
              {trackedQuestData.reward.money > 0 && <span className="text-success"><GameIcon icon="game-icons:money-stack" size={14} className="inline" /> ${formatNumber(trackedQuestData.reward.money)}</span>}
              {trackedQuestData.reward.researchPoints && trackedQuestData.reward.researchPoints > 0 && <span className="text-research"><GameIcon icon="game-icons:magnifying-glass" size={14} className="inline" /> {trackedQuestData.reward.researchPoints}RP</span>}
              {trackedQuestData.reward.corporationPoints && trackedQuestData.reward.corporationPoints > 0 && <span className="text-premium"><GameIcon icon="game-icons:briefcase" size={14} className="inline" /> {trackedQuestData.reward.corporationPoints}CP</span>}
            </div>
          </motion.div>
        );
      })()}

      {/* GET STARTED CARD - only show when no buildings */}
      {totalBuildings === 0 && (
        <div className="relative rounded-xl p-8 text-center border border-brand/20 bg-linear-to-br from-brand/15 via-industrial-card to-success/30/10 overflow-hidden">
          {/* Radial gradient overlay for visual depth */}
          <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_center,rgba(0,255,242,0.06)_0%,transparent_70%)]" />
          {/* Animated diagonal line pattern background */}
          <div className="absolute inset-0 overflow-hidden opacity-[0.03]">
            <motion.div
              className="absolute inset-0"
              style={{
                backgroundImage: `repeating-linear-gradient(
                  -45deg,
                  transparent,
                  transparent 8px,
                  rgba(0,255,242,0.4) 8px,
                  rgba(0,255,242,0.4) 9px
                )`,
                backgroundSize: '20px 20px',
              }}
              animate={{ backgroundPositionX: ['0px', '28px'] }}
              transition={{ duration: 4, repeat: Infinity, ease: 'linear' }}
            />
          </div>
          {/* Decorative background elements */}
          <div className="absolute inset-0 opacity-5">
            <div className="absolute top-4 left-8"><GameIcon icon="game-icons:mining" size={48} /></div>
            <div className="absolute bottom-4 right-8"><GameIcon icon="game-icons:factory" size={48} /></div>
            <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"><GameIcon icon="game-icons:castle" size={64} /></div>
          </div>
          <div className="relative z-10">
            <motion.div
              animate={{ scale: [1, 1.05, 1] }}
              transition={{ duration: 2, repeat: Infinity, ease: 'easeInOut' }}
            >
              <div className="mb-4"><GameIcon icon="game-icons:castle" size={48} /></div>
            </motion.div>
            <h3 className="text-xl font-bold text-brand neon-glow-cyan mb-2">Build Your First Factory!</h3>
            <p className="text-sm text-subtle mb-6 max-w-md mx-auto">
              Start by building a Coal Generator to power your empire, then add Mining Drills to extract resources.
            </p>
            <div className="flex items-center justify-center gap-3 flex-wrap">
              <motion.div
                animate={{ boxShadow: ['0 0 0px rgba(234,179,8,0)', '0 0 16px rgba(234,179,8,0.4)', '0 0 0px rgba(234,179,8,0)'] }}
                transition={{ duration: 2, repeat: Infinity, ease: 'easeInOut' }}
                className="rounded-md"
              >
                <Button
                  className="bg-warning/70 hover:bg-warning text-white font-semibold px-5 py-2.5 text-xs"
                  onClick={() => navigateToTab('power', 'build-power')}
                >
                  <Zap className="w-4 h-4 mr-1.5" />
                  Build Power First
                </Button>
              </motion.div>
              <motion.div
                animate={{ boxShadow: ['0 0 0px rgba(6,182,212,0)', '0 0 16px rgba(6,182,212,0.4)', '0 0 0px rgba(6,182,212,0)'] }}
                transition={{ duration: 2, repeat: Infinity, ease: 'easeInOut', delay: 0.5 }}
                className="rounded-md"
              >
                <Button
                  className="bg-brand hover:bg-brand text-white font-semibold px-5 py-2.5 text-xs"
                  onClick={() => navigateToTab('resources', 'build-extractors')}
                >
                  <Pickaxe className="w-4 h-4 mr-1.5" />
                  Go to Extraction
                </Button>
              </motion.div>
            </div>
            <div className="mt-6 flex items-center justify-center gap-3 text-[10px] text-muted-label flex-wrap">
              <motion.div
                className="flex items-center gap-2 bg-warning/20 border border-warning/30 rounded-lg px-3 py-2"
                whileHover={{ scale: 1.05, borderColor: 'rgba(234,179,8,0.5)' }}
              >
                <span className="w-5 h-5 rounded-full bg-warning/70 text-white flex items-center justify-center text-[10px] font-bold">1</span>
                <span className="text-warning font-medium">Build Power</span>
              </motion.div>
              <ArrowRight className="w-3 h-3 text-dim" />
              <motion.div
                className="flex items-center gap-2 bg-brand/20 border border-brand/30 rounded-lg px-3 py-2"
                whileHover={{ scale: 1.05, borderColor: 'rgba(6,182,212,0.5)' }}
              >
                <span className="w-5 h-5 rounded-full bg-brand text-white flex items-center justify-center text-[10px] font-bold">2</span>
                <span className="text-brand font-medium">Build Drills</span>
              </motion.div>
              <ArrowRight className="w-3 h-3 text-dim" />
              <motion.div
                className="flex items-center gap-2 bg-domain/20 border border-domain/30 rounded-lg px-3 py-2"
                whileHover={{ scale: 1.05, borderColor: 'rgba(249,115,22,0.5)' }}
              >
                <span className="w-5 h-5 rounded-full bg-domain text-white flex items-center justify-center text-[10px] font-bold">3</span>
                <span className="text-domain font-medium">Build Factories</span>
              </motion.div>
            </div>
          </div>
        </div>
      )}

      {/* HEADER */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <div>
            <h2 className="text-xl font-bold text-brand neon-glow-cyan tracking-wide flex items-center gap-2">Factory Overview
              {activeBuildings > 0 && (
                <motion.span
                  className="inline-flex items-center gap-1"
                >
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-success opacity-75" />
                    <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-success" />
                  </span>
                  <span className="text-[9px] text-success/70 font-normal tracking-normal">RUNNING</span>
                </motion.span>
              )}
            </h2>
            <p className="text-xs text-muted-label mt-0.5">Command center for your industrial empire</p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <Button
            variant="outline"
            size="sm"
            className="h-8 text-[10px] border-success/40 text-success"
            onClick={() => navigateToTab('productionChains')}
          >
            <GitBranch className="w-3 h-3 mr-1" />
            Chains
          </Button>
          {activeEvents.length > 0 && (
            <Badge variant="outline" className="border-domain/50 text-domain bg-domain/20 text-xs neon-pulse">
              <AlertTriangle className="w-3 h-3 mr-1" />
              {activeEvents.length} Event{activeEvents.length > 1 ? 's' : ''}
            </Badge>
          )}
          {powerGrid.overload && (
            <Badge variant="outline" className="border-danger/50 text-danger bg-danger/20 text-xs" style={{ animation: 'breathe-glow 2s ease-in-out infinite' }}>
              <Zap className="w-3 h-3 mr-1" />
              POWER OVERLOAD
            </Badge>
          )}
        </div>
      </div>

      {/* TOP STATS ROW */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
        {[0, 1, 2, 3].map(i => (
          <motion.div
            key={i}
          >
            {i === 0 && <PanelStatCard
              icon={<Factory className="w-4 h-4" />}
              label="Buildings"
              value={totalBuildings.toString()}
              subtext={totalBuildings === 0 ? 'None built yet' : `${activeBuildings} active of ${totalBuildings} built`}
              color="cyan"
              trend={stats.factoriesBuilt > 0 ? 'up' : 'neutral'}
            />}
            {i === 1 && <PanelStatCard
              icon={<Users className="w-4 h-4" />}
              label="Workers"
              value={totalWorkers.toString()}
              subtext={totalWorkers === 0 ? 'No workers yet' : `${assignedWorkers} assigned of ${totalWorkers} hired`}
              color="green"
              trend={workerEfficiency >= 1 ? 'up' : workerEfficiency > 0 ? 'neutral' : 'down'}
            />}
            {i === 2 && <EfficiencyRing
              efficiency={powerGrid.totalProduction === 0 && powerGrid.totalConsumption === 0 ? -1 : powerGrid.efficiency}
              overload={powerGrid.overload}
            />}
            {i === 3 && <PanelStatCard
              icon={<FlaskConical className="w-4 h-4" />}
              label="Research"
              value={completedResearch.length.toString()}
              subtext={`${formatNumber(researchPoints)} RP`}
              color="purple"
              trend={rpPerTick > 0.1 ? 'up' : 'neutral'}
            />}
          </motion.div>
        ))}
      </div>

      {/* MAIN GRID */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {/* LEFT COLUMN */}
        <div className="md:col-span-2 lg:col-span-2 space-y-4">
          <DashboardSection
            title="Operations"
            subtitle="Power, economy, storage"
            icon={<Gauge className="w-4 h-4 text-brand" />}
            open={operationsOpen}
            onOpenChange={setOperationsOpen}
          >
            {/* POWER GRID STATUS */}
            <div className="game-card rounded-xl bg-card p-4 border border-border">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <Zap className="w-4 h-4 text-warning" />
                <h3 className="text-sm font-semibold text-warning">Power Grid</h3>
              </div>
              <Badge
                variant="outline"
                className={`text-[10px] ${
                  powerGrid.totalProduction === 0 && powerGrid.totalConsumption === 0
                    ? 'border-muted-label/50 text-subtle bg-muted-label/20'
                    : powerSurplus >= 0
                      ? 'border-success/50 text-success bg-success/20'
                      : 'border-danger/50 text-danger bg-danger/20'
                }`}
              >
                {powerGrid.totalProduction === 0 && powerGrid.totalConsumption === 0 ? (
                  <>NO GRID</>
                ) : powerSurplus >= 0 ? (
                  <><ArrowUpRight className="w-2.5 h-2.5 mr-0.5" /> SURPLUS</>
                ) : (
                  <><ArrowDownRight className="w-2.5 h-2.5 mr-0.5" /> DEFICIT</>
                )}
              </Badge>
            </div>

            {/* No Power Grid State */}
            {powerGrid.totalProduction === 0 && powerGrid.totalConsumption === 0 ? (
              <div className="text-center py-4">
                <div className="mb-2"><GameIcon icon="game-icons:lightning-frequency" size={28} /></div>
                <p className="text-sm text-subtle font-medium mb-1">NO POWER GRID</p>
                <p className="text-xs text-muted-label mb-3">Build a Coal Generator or Solar Panel to start generating power</p>
                <Button
                  className="glow-button-cyan bg-warning/70 hover:bg-warning text-white text-xs font-semibold px-4 py-1.5"
                  onClick={() => navigateToTab('power', 'build-power')}
                >
                  <Zap className="w-3 h-3 mr-1" />
                  Go to Power
                </Button>
              </div>
            ) : (
            <>
            {/* Power Gauge */}
            <div className="relative mb-3">
              <div className="flex items-center justify-between text-xs mb-1.5">
                <span className="text-subtle">
                  <span className="text-success font-mono font-bold">{formatNumber(powerGrid.totalProduction)}</span> MW production
                </span>
                <span className="text-subtle">
                  <span className="text-domain font-mono font-bold">{formatNumber(powerGrid.totalConsumption)}</span> MW demand
                </span>
              </div>
              <div className="h-4 bg-muted-label rounded-full overflow-hidden relative">
                <div
                  className="absolute inset-y-0 left-0 bg-domain/30 rounded-full transition-all duration-700"
                  style={{ width: `${Math.min(100, (powerGrid.totalConsumption / Math.max(1, powerGrid.totalProduction)) * 100)}%` }}
                />
                <div
                  className={`absolute inset-y-0 left-0 rounded-full transition-all duration-700 ${
                    powerPercent >= 80 ? 'bg-linear-to-r from-success/80 to-success/50' :
                    powerPercent >= 50 ? 'bg-linear-to-r from-warning/70 to-warning/50' :
                    'bg-linear-to-r from-danger/80 to-danger/60'
                  }`}
                  style={{ width: `${Math.min(100, powerPercent)}%` }}
                >
                  <div className="absolute inset-0 bg-linear-to-b from-white/10 to-transparent" />
                </div>
                <div className="absolute inset-0 overflow-hidden rounded-full">
                  <div className="absolute inset-0 bg-linear-to-r from-transparent via-white/5 to-transparent animate-[conveyorFlow_2s_linear_infinite]" />
                </div>
              </div>
              <div className="flex justify-between mt-1">
                <span className="text-[10px] text-muted-label">
                  {powerSurplus >= 0 ? `+${formatNumber(powerSurplus)}` : formatNumber(powerSurplus)} MW net
                </span>
                <span className="text-[10px] text-muted-label">
                  {powerCount} power plant{powerCount !== 1 ? 's' : ''}
                </span>
              </div>
            </div>

            {/* Power breakdown mini-stats */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <PanelStatCard
                icon={<Gauge className="w-4 h-4" />}
                label="Efficiency"
                value={`${(powerGrid.efficiency * 100).toFixed(1)}%`}
                subtext="Current"
                color={powerGrid.efficiency >= 0.8 ? 'green' : powerGrid.efficiency >= 0.5 ? 'yellow' : 'red'}
                trend={powerGrid.efficiency >= 0.8 ? 'up' : powerGrid.efficiency >= 0.5 ? 'neutral' : 'down'}
              />
              <PanelStatCard
                icon={<TrendingUp className="w-4 h-4" />}
                label="Peak"
                value={`${(stats.peakEfficiency * 100).toFixed(1)}%`}
                subtext="All-time best"
                color="cyan"
              />
              <PanelStatCard
                icon={<Zap className="w-4 h-4" />}
                label="Load"
                value={`${powerPercent.toFixed(0)}%`}
                subtext="Utilization"
                color={powerPercent >= 80 ? 'green' : powerPercent >= 50 ? 'yellow' : 'red'}
              />
            </div>
            </>
            )}
          </div>

            {/* ECONOMY SUMMARY */}
            <div className="game-card rounded-xl bg-card p-4 border border-border">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <DollarSign className="w-4 h-4 text-success" />
                <h3 className="text-sm font-semibold text-success">Economy Summary</h3>
              </div>
              <span className="text-[10px] text-muted-label">financial overview</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {/* Net Income */}
              <div className="bg-background rounded-lg p-3">
                <div className="flex items-center gap-2 mb-1.5">
                  <div className="w-6 h-6 rounded-md bg-success/30 flex items-center justify-center">
                    <TrendingUp className="w-3.5 h-3.5 text-success" />
                  </div>
                  <span className="text-[10px] text-muted-label">Net Income</span>
                </div>
                <div className="text-sm font-bold font-mono text-success">
                  ${formatNumber(economySummary.netIncomePerMin)}/min
                </div>
                <div className="text-[9px] text-muted-label mt-0.5">
                  {economySummary.netIncomePerMin > 0 ? 'Profitable' : economySummary.netIncomePerMin === 0 ? 'No income' : 'Losing money'}
                </div>
              </div>
              {/* Total Assets */}
              <div className="bg-background rounded-lg p-3">
                <div className="flex items-center gap-2 mb-1.5">
                  <div className="w-6 h-6 rounded-md bg-brand/30 flex items-center justify-center">
                    <Wallet className="w-3.5 h-3.5 text-brand" />
                  </div>
                  <span className="text-[10px] text-muted-label">Total Assets</span>
                </div>
                <div className="text-sm font-bold font-mono text-brand">
                  ${formatNumber(economySummary.totalAssetsValue)}
                </div>
                <div className="text-[9px] text-muted-label mt-0.5">
                  Cash: ${formatNumber(money)}
                </div>
              </div>
              {/* Storage Utilization */}
              <div className="bg-background rounded-lg p-3">
                <div className="flex items-center gap-2 mb-1.5">
                  <div className="w-6 h-6 rounded-md bg-warning/30 flex items-center justify-center">
                    <BarChart3 className="w-3.5 h-3.5 text-warning" />
                  </div>
                  <span className="text-[10px] text-muted-label">Storage Used</span>
                </div>
                <div className={`text-sm font-bold font-mono ${
                  economySummary.storageUtilization > 90 ? 'text-danger' :
                  economySummary.storageUtilization > 70 ? 'text-domain' :
                  economySummary.storageUtilization > 50 ? 'text-warning' :
                  'text-success'
                }`}>
                  {economySummary.storageUtilization.toFixed(1)}%
                </div>
                <div className="h-1.5 bg-muted-label rounded-full overflow-hidden mt-1.5">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      economySummary.storageUtilization > 90 ? 'bg-danger' :
                      economySummary.storageUtilization > 70 ? 'bg-domain' :
                      'bg-success'
                    }`}
                    style={{ width: `${Math.min(100, economySummary.storageUtilization)}%` }}
                  />
                </div>
              </div>
            </div>
          </div>

            {/* TOP RESOURCES */}
            <div className="game-card rounded-xl bg-card p-4 border border-border">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4 text-brand" />
                <h3 className="text-sm font-semibold text-brand">Resource Storage</h3>
              </div>
              <span className="text-[10px] text-muted-label">{topResources.length} stored resources</span>
            </div>
            {/* Resource Overview Summary */}
            {(() => {
              const totalStored = topResources.reduce((sum, r) => sum + r.amount, 0);
              const totalCapacity = topResources.reduce((sum, r) => sum + r.capacity, 0);
              const overallPct = totalCapacity > 0 ? (totalStored / totalCapacity) * 100 : 0;
              return (
                <div className="mb-3 bg-background rounded-lg p-3">
                  <div className="flex items-center justify-between gap-2 text-[10px] mb-1.5 flex-wrap">
                    <div className="flex items-center gap-3 flex-wrap min-w-0">
                      <span className="text-subtle">Total Stored: <span className="text-brand font-mono font-bold">{formatNumber(totalStored)}</span></span>
                      <span className="text-muted-label">|</span>
                      <span className="text-subtle">Capacity: <span className={`font-mono font-bold ${overallPct > 80 ? 'text-domain' : overallPct > 50 ? 'text-warning' : 'text-success'}`}>{overallPct.toFixed(1)}%</span></span>
                    </div>
                    <span className="text-muted-label font-mono shrink-0">{formatNumber(totalStored)}/{formatNumber(totalCapacity)}</span>
                  </div>
                  <div className="h-2 bg-muted-label rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        overallPct > 90 ? 'bg-danger' :
                        overallPct > 70 ? 'bg-domain' :
                        overallPct > 50 ? 'bg-warning' :
                        'bg-linear-to-r from-brand/70 to-brand/50'
                      }`}
                      style={{ width: `${Math.min(100, overallPct)}%` }}
                    />
                  </div>
                </div>
              );
            })()}
            <div className="space-y-2">
              {topResources.map(({ resource, amount, capacity, meta }) => {
                const pct = capacity > 0 ? (amount / capacity) * 100 : 0;
                const isLow = pct > 80;
                return (
                  <div key={resource} className="group">
                    <div className="flex items-center justify-between text-xs mb-1">
                      <div className="flex items-center gap-1.5">
                        <GameIcon icon={meta.icon} size={14} className="inline-flex" />
                        <span className="text-subtle font-medium">{meta.name}</span>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className={`font-mono ${isLow ? 'text-domain' : 'text-subtle'}`}>
                          {formatNumber(amount)}
                        </span>
                        <span className="text-muted-label">/</span>
                        <span className="text-muted-label font-mono text-[10px]">{formatNumber(capacity)}</span>
                        {productionRates[resource] > 0 && (
                          <span className="text-success/70 text-[10px]">
                            +{formatNumber(productionRates[resource])}/s
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="h-1.5 bg-muted-label rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full resource-bar-premium resource-bar-animated transition-all duration-500 ${
                          pct > 90 ? 'bg-danger' :
                          pct > 70 ? 'bg-domain' :
                          'bg-linear-to-r from-brand/70 to-brand/50'
                        }`}
                        style={{ width: `${Math.min(100, pct)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          </DashboardSection>

          <DashboardSection
            title="Production Flow"
            subtitle="Rates and activity"
            icon={<TrendingUp className="w-4 h-4 text-success" />}
            open={productionOpen}
            onOpenChange={setProductionOpen}
          >
            {/* PRODUCTION RATE SUMMARY */}
            <div className="game-card rounded-xl bg-card p-4 border border-border">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <TrendingUp className="w-4 h-4 text-success" />
                <h3 className="text-sm font-semibold text-success">Production Rates</h3>
              </div>
              <Button
                variant="outline"
                size="sm"
                className="h-7 text-[10px] border-success/40 text-success"
                onClick={() => navigateToTab('productionChains')}
              >
                <ArrowRight className="w-3 h-3 mr-1" />
                Open Chains
              </Button>
            </div>
            {topProductionRates.length === 0 ? (
              <div className="text-center py-6">
                <Cog className="w-8 h-8 text-dim mx-auto mb-2" />
                <p className="text-xs text-muted-label">No active production</p>
                <p className="text-[10px] text-muted-label mt-1">Build extractors and factories to start producing</p>
              </div>
            ) : (
              <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-2">
                {topProductionRates.map(([resource, rate]) => {
                  const meta = RESOURCE_META[resource];
                  return (
                    <PanelStatCard
                      key={resource}
                      icon={<GameIcon icon={meta.icon} size={14} />}
                      label={meta.name}
                      value={`+${formatNumber(rate)}`}
                      subtext="per second"
                      color="green"
                      trend="up"
                    />
                  );
                })}
              </div>
            )}
          </div>

            {/* ACTIVITY FEED */}
            <div className="game-card rounded-xl bg-card p-4 border border-border">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <Activity className="w-4 h-4 text-brand" />
                <h3 className="text-sm font-semibold text-brand">Activity Feed</h3>
              </div>
              <span className="text-[10px] text-muted-label">Live events</span>
            </div>
            {activityFeed.length === 0 ? (
              <div className="text-center py-4">
                <Activity className="w-6 h-6 text-dim mx-auto mb-1.5" />
                <p className="text-xs text-muted-label">No recent activity</p>
                <p className="text-[10px] text-muted-label mt-0.5">Start building to see events here</p>
              </div>
            ) : (
              <div className="space-y-1 max-h-64 overflow-y-auto game-scrollbar">
                <AnimatePresence initial={false}>
                  {activityFeed.map((entry) => (
                    <motion.div
                      key={entry.id}
                      className={`flex items-start gap-2 py-1.5 px-2 rounded text-[11px] border-l-2 ${
                        entry.type === 'success' ? 'text-success bg-success/5 border-l-success' :
                        entry.type === 'warning' ? 'text-warning bg-warning/5 border-l-warning/50' :
                        entry.type === 'error' ? 'text-danger bg-danger/5 border-l-danger' :
                        'text-subtle bg-muted-label/5 border-l-muted-label/40'
                      }`}
                    >
                      <div className="shrink-0 mt-0.5 text-current">
                        {entry.type === 'success' && <CheckCircle2 className="w-3.5 h-3.5" />}
                        {entry.type === 'warning' && <AlertTriangle className="w-3.5 h-3.5" />}
                        {entry.type === 'error' && <XCircle className="w-3.5 h-3.5" />}
                        {entry.type === 'info' && <Bell className="w-3.5 h-3.5" />}
                      </div>
                      <div className="flex-1 min-w-0">
                        <span className="truncate block">{entry.message}</span>
                      </div>
                      <span className="text-[9px] text-muted-label shrink-0 mt-0.5">
                        t:{entry.gameTick}
                      </span>
                    </motion.div>
                  ))}
                </AnimatePresence>
              </div>
            )}
            </div>
          </DashboardSection>
        </div>

        {/* RIGHT COLUMN */}
        <div className="space-y-4">
          <DashboardSection
            title="Details & Actions"
            subtitle="Insights and quick actions"
            icon={<Activity className="w-4 h-4 text-domain" />}
            open={detailsOpen}
            onOpenChange={setDetailsOpen}
          >
            {/* INCOME SPARKLINE CHART */}
            <IncomeChart />

          {/* BUILDING BREAKDOWN */}
          <div className="game-card rounded-xl bg-card p-4 border border-border">
            <div className="flex items-center gap-2 mb-3">
              <Factory className="w-4 h-4 text-brand" />
              <h3 className="text-sm font-semibold text-brand">Building Breakdown</h3>
            </div>
            <div className="space-y-2">
              <BuildingCategoryRow
                icon={<Pickaxe className="w-3.5 h-3.5" />}
                label="Extractors"
                count={extractorCount}
                total={totalBuildings}
                color="text-warning"
                bgColor="bg-warning"
              />
              <BuildingCategoryRow
                icon={<Cog className="w-3.5 h-3.5" />}
                label="Factories"
                count={factoryCount}
                total={totalBuildings}
                color="text-domain"
                bgColor="bg-domain"
              />
              <BuildingCategoryRow
                icon={<Zap className="w-3.5 h-3.5" />}
                label="Power Plants"
                count={powerCount}
                total={totalBuildings}
                color="text-warning"
                bgColor="bg-warning"
              />
            </div>
          </div>

          {/* WEATHER INFO CARD */}
          <WeatherInfoCard />

          {/* ACTIVE RESEARCH */}
          <div className="game-card rounded-xl bg-card p-4 border border-border">
            <div className="flex items-center gap-2 mb-3">
              <FlaskConical className="w-4 h-4 text-research" />
              <h3 className="text-sm font-semibold text-research">Active Research</h3>
            </div>
            {activeResearchInfo ? (
              <div>
                <div className="flex items-center gap-2 mb-2">
                  <GameIcon icon={activeResearchInfo.icon} size={20} className="inline-flex" />
                  <div>
                    <p className="text-xs text-subtle font-medium">{activeResearchInfo.name}</p>
                    <p className="text-[10px] text-muted-label">
                      <Timer className="w-2.5 h-2.5 inline mr-0.5" />
                      {formatNumber(researchProgress)} / {formatDuration(activeResearchInfo.timeRequired)}
                    </p>
                  </div>
                </div>
                <div className="h-2 bg-muted-label rounded-full overflow-hidden">
                  <div
                    className="h-full bg-linear-to-r from-research/80 to-research/50 rounded-full transition-all duration-300"
                    style={{ width: `${activeResearchInfo.progress}%` }}
                  >
                    <div className="absolute inset-0 bg-linear-to-b from-white/10 to-transparent" />
                  </div>
                </div>
                <div className="text-right mt-1">
                  <span className="text-[10px] text-research font-mono">{activeResearchInfo.progress.toFixed(1)}%</span>
                </div>
              </div>
            ) : (
              <div className="text-center py-4">
                <FlaskConical className="w-6 h-6 text-dim mx-auto mb-1.5" />
                <p className="text-xs text-muted-label">No active research</p>
                <p className="text-[10px] text-muted-label mt-0.5">Visit Research tab to start</p>
              </div>
            )}
          </div>

          {/* ACTIVE EVENTS TICKER */}
          <div className="game-card rounded-xl bg-card p-4 border border-border">
            <div className="flex items-center gap-2 mb-3">
              <AlertTriangle className="w-4 h-4 text-domain" />
              <h3 className="text-sm font-semibold text-domain">Active Events</h3>
            </div>
            {activeEvents.length === 0 ? (
              <div className="text-center py-4">
                <Shield className="w-6 h-6 text-dim mx-auto mb-1.5" />
                <p className="text-xs text-muted-label">No active events</p>
                <p className="text-[10px] text-muted-label mt-0.5">Events occur periodically</p>
              </div>
            ) : (
              <div className="space-y-2 max-h-48 overflow-y-auto game-scrollbar">
                {activeEvents.map(event => (
                  <div key={event.id} className="bg-background rounded-lg p-3 border border-domain/30">
                    <div className="flex items-center gap-2 mb-1">
                      <GameIcon icon={event.icon} size={14} className="inline-flex" />
                      <span className="text-xs text-domain font-medium">{event.name}</span>
                    </div>
                    <p className="text-[10px] text-subtle mb-1.5 line-clamp-2">{event.description}</p>
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-1">
                        <Clock className="w-2.5 h-2.5 text-muted-label" />
                        <span className="text-[10px] text-muted-label">{formatRemaining(event.remaining)} left</span>
                      </div>
                      <div className="h-1 w-16 bg-muted-label rounded-full overflow-hidden">
                        <div
                          className="h-full bg-domain rounded-full"
                          style={{ width: `${(event.remaining / event.duration) * 100}%` }}
                        />
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* RECENT NOTIFICATIONS */}
          <div className="game-card rounded-xl bg-card p-4 border border-border">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <Bell className="w-4 h-4 text-subtle" />
                <h3 className="text-sm font-semibold text-subtle">Notifications</h3>
              </div>
              {notifications.length > 0 && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-5 text-[10px] text-muted-label hover:text-subtle px-1"
                  onClick={clearNotifications}
                >
                  Clear
                </Button>
              )}
            </div>
            {recentNotifications.length === 0 ? (
              <div className="text-center py-3">
                <p className="text-xs text-muted-label">No notifications</p>
              </div>
            ) : (
              <div className="space-y-1 max-h-36 overflow-y-auto game-scrollbar">
                {recentNotifications.map(n => (
                  <div
                    key={n.id}
                    className={`text-[11px] py-1.5 px-2 rounded ${
                      n.type === 'success' ? 'text-success bg-success/10' :
                      n.type === 'warning' ? 'text-warning bg-warning/10' :
                      n.type === 'error' ? 'text-danger bg-danger/10' :
                      'text-subtle bg-muted-label/10'
                    }`}
                  >
                    {n.message}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* QUICK ACTIONS */}
          <div className="game-card rounded-xl bg-card p-4 border border-border">
            <div className="flex items-center gap-2 mb-3">
              <Wrench className="w-4 h-4 text-brand" />
              <h3 className="text-sm font-semibold text-brand">Quick Build</h3>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {quickBuildTypes.map(type => {
                const def = BUILDING_DEFS[type];
                if (!def) return null;
                const count = buildings.filter(b => b.type === type).length;
                const cost = getBuildingCost(type, count);
                const canAfford = money >= cost;
                const unlocked = isBuildingUnlocked(type, completedResearch, prestigeState);
                return (
                  <Button
                    key={type}
                    variant="outline"
                    size="sm"
                    className={`h-auto py-2 px-2 flex flex-col items-center gap-1 text-[10px] ${
                      !unlocked
                        ? 'border-muted-label text-muted-label opacity-50'
                        : canAfford
                          ? 'border-brand/50 text-brand hover:bg-brand/20 hover:border-brand/50'
                          : 'border-muted-label text-muted-label'
                    }`}
                    onClick={() => handleBuild(type)}
                    disabled={!canAfford || !unlocked}
                  >
                    <GameIcon icon={def.icon} size={16} />
                    <span className="font-medium">{def.name}</span>
                    <span className="text-[9px] text-muted-label">${formatNumber(cost)}</span>
                  </Button>
                );
              })}
            </div>
          </div>

            {/* PRESTIGE / GLOBAL STATS */}
            <div className="game-card rounded-xl bg-card p-4 border border-border">
            <div className="flex items-center gap-2 mb-3">
              <Globe className="w-4 h-4 text-premium" />
              <h3 className="text-sm font-semibold text-premium">Empire Stats</h3>
            </div>
            <div className="space-y-1.5 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-label">Total Earned</span>
                <span className="text-success font-mono">${formatNumber(totalMoneyEarned)}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-label">Peak Efficiency</span>
                <span className="text-brand font-mono">{(stats.peakEfficiency * 100).toFixed(1)}%</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-label">Buildings Built</span>
                <span className="text-subtle font-mono">{stats.factoriesBuilt}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-label">Research Done</span>
                <span className="text-research font-mono">{stats.researchCompleted}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-label">Contracts Done</span>
                <span className="text-danger font-mono">{stats.contractsCompleted}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-label">Play Time</span>
                <span className="text-subtle font-mono">{formatByMode(stats.playTime, tickFormat)}</span>
              </div>
            </div>
            </div>
          </DashboardSection>
        </div>
      </div>
    </div>
  );
}

// --- Sub-components live in ./dashboard/ (DashboardLayoutParts, RankBar,
// WeatherInfoCard, IncomeChart, EfficiencyRing). ---

