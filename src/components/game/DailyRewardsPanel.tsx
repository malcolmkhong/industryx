'use client';

import { useGameStore, formatNumber } from '@/lib/game/state/store';
import { useShallow } from 'zustand/react/shallow';
import { RESOURCE_META, WEEKLY_DAILY_REWARDS, getStreakMultiplier } from '@/lib/game/config/configCache';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Gift, Flame, Lock, Check, Sparkles, Trophy, Calendar, TrendingUp } from 'lucide-react';
import { useReducedMotion } from '@/components/game/shared/useReducedMotion';
import { GameIcon } from '@/components/icons';
import { useConfigVersion } from '@/components/providers/GameConfigProvider';
import { useDailyRewardSchedule } from '@/lib/hooks/page/useDailyRewardSchedule';
import { streakSlot } from '@/lib/game/progression/dailyRewards/dailyRewardSchedule';

export default function DailyRewardsPanel() {
  useConfigVersion();
  const store = useGameStore(useShallow((s) => ({ claimDailyReward: s.claimDailyReward, loginStreak: s.loginStreak })));
  const { loginStreak, claimDailyReward } = store;
  const prefersReducedMotion = useReducedMotion();

  // Claimable day comes from the shared server rule (getClaimableDailyReward):
  // the NEW streak's slot when today is unclaimed, the slot claimed today
  // otherwise. Never the raw `currentStreak` slot (that one is already claimed).
  const { schedule } = useDailyRewardSchedule();
  const isClaimable = schedule.status === 'claimable';
  const currentDay =
    schedule.status === 'claimable' ||
    schedule.status === 'claimed_today' ||
    schedule.status === 'not_configured' ||
    schedule.status === 'slot_claimed'
      ? schedule.day
      : streakSlot(loginStreak.currentStreak);
  // When claimable, show the track the server will use (fresh week on day 1,
  // rebuilt track for new players whose stored track is still empty).
  const weeklyRewards = isClaimable ? schedule.weeklyRewards : loginStreak.weeklyRewards;
  const multiplier = getStreakMultiplier(loginStreak.currentStreak);

  const getRewardIcon = (type: string, isJackpot: boolean) => {
    if (isJackpot) return <GameIcon icon="game-icons:slot-machine" size={24} />;
    switch (type) {
      case 'money': return <GameIcon icon="game-icons:money-stack" size={24} />;
      case 'researchPoints': return <GameIcon icon="game-icons:erlenmeyer" size={24} />;
      case 'resources': return <GameIcon icon="game-icons:cardboard-box" size={24} />;
      case 'corporationPoints': return <GameIcon icon="game-icons:trophy" size={24} />;
      default: return <GameIcon icon="game-icons:present" size={24} />;
    }
  };

  const getRewardDescription = (reward: Omit<typeof loginStreak.weeklyRewards[0], 'claimed'>) => {
    const isJackpot = reward.day === 7;
    switch (reward.type) {
      case 'money':
        return isJackpot ? `$${formatNumber(reward.amount)} + $2,000` : `$${formatNumber(reward.amount)}`;
      case 'researchPoints':
        return `${reward.amount} RP`;
      case 'resources':
        return reward.resource ? `${reward.amount} ${RESOURCE_META[reward.resource]?.name ?? reward.resource}` : `${reward.amount} Resources`;
      case 'corporationPoints':
        return `${reward.amount} CP${isJackpot ? ' + $2,000' : ''}`;
      default:
        return '???';
    }
  };

  const getStreakColor = () => {
    if (loginStreak.currentStreak >= 7) return 'text-premium';
    if (loginStreak.currentStreak >= 5) return 'text-domain';
    if (loginStreak.currentStreak >= 3) return 'text-warning';
    return 'text-subtle';
  };

  // Tomorrow's slot assuming the streak continues: after today's claim the
  // streak is `currentStreak` (claimed today) or `nextStreak` (claimable now).
  const streakAfterToday = isClaimable ? schedule.nextStreak : loginStreak.currentStreak;
  const nextDayOfWeek = streakSlot(streakAfterToday + 1);
  const nextReward =
    weeklyRewards.find(r => r.day === nextDayOfWeek) ??
    WEEKLY_DAILY_REWARDS.find(r => r.day === nextDayOfWeek);
  const nextRewardDesc = nextReward ? getRewardDescription(nextReward) : 'Day 1 Reward';

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center gap-3">
        <div className="w-10 h-10 rounded-lg bg-linear-to-br from-premium to-danger/80 flex items-center justify-center shadow-[0_0_12px_rgba(236,72,153,0.3)]">
          <Gift className="w-5 h-5 text-white" />
        </div>
        <div>
          <h2 className="text-xl font-bold text-premium tracking-wider neon-glow-cyan">DAILY REWARDS</h2>
          <p className="text-xs text-muted-label">Log in daily for streak bonuses!</p>
        </div>
      </div>

      {/* Streak Counter */}
      <div className="bg-card border border-premium/30/30 rounded-xl p-4 flex flex-col sm:flex-row items-center gap-4">
        <div className="flex items-center gap-3">
          <div className={`text-3xl ${getStreakColor()} transition-colors`}>
            <GameIcon icon="game-icons:flame" size={28} className="inline" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <span className={`text-2xl font-bold ${getStreakColor()}`}>
                {loginStreak.currentStreak}
              </span>
              <span className="text-subtle text-sm">Day Streak!</span>
            </div>
            <div className="flex items-center gap-2 mt-0.5">
              <TrendingUp className="w-3 h-3 text-premium" />
              <span className="text-xs text-premium">
                {multiplier > 1 ? `${multiplier}x Streak Bonus!` : 'Keep going for bonus!'}
              </span>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-4 sm:ml-auto">
          <div className="text-center px-3">
            <div className="text-xs text-muted-label flex items-center gap-1 justify-center">
              <Trophy className="w-3 h-3 text-warning" aria-hidden="true" />
              Longest
            </div>
            <div className="text-sm font-bold text-warning">
              {loginStreak.longestStreak}
              {loginStreak.longestStreak === loginStreak.currentStreak && loginStreak.currentStreak > 0 && (
                <span
                  className="ml-1 text-[11px] text-premium font-bold uppercase tracking-wider"
                  data-testid="personal-best-badge"
                  aria-label="Currently on personal best streak"
                >
                  Best!
                </span>
              )}
            </div>
          </div>
          <div className="w-px h-8 bg-muted-label" />
          <div className="text-center px-3">
            <div className="text-xs text-muted-label">Total Logins</div>
            <div className="text-sm font-bold text-subtle">{loginStreak.totalLogins}</div>
          </div>
          <div className="w-px h-8 bg-muted-label" />
          <div className="text-center px-3">
            <div className="text-xs text-muted-label">Multiplier</div>
            <div className={`text-sm font-bold ${multiplier > 1 ? 'text-premium' : 'text-subtle'}`}>
              {multiplier}x
            </div>
          </div>
        </div>
      </div>

      {/* Streak Progress Bar */}
      <div className="bg-card border border-premium/30/20 rounded-lg p-3">
        <div className="flex items-center justify-between mb-2">
          <span className="text-xs text-subtle">Weekly Progress</span>
          <span className="text-xs text-premium">Day {currentDay} of 7</span>
        </div>
        <div className="flex gap-1">
          {Array.from({ length: 7 }, (_, i) => {
            const day = i + 1;
            const isCompleted = weeklyRewards.find(r => r.day === day)?.claimed;
            const isCurrent = day === currentDay;
            return (
              <div
                key={day}
                className={`flex-1 h-2 rounded-full transition-all ${
                  isCompleted ? 'bg-premium' :
                  isCurrent ? `bg-400-pink/60${prefersReducedMotion ? '' : ' animate-pulse'}` :
                  'bg-muted-label'
                }`}
              />
            );
          })}
        </div>
        <div className="flex gap-1 mt-1">
          {Array.from({ length: 7 }, (_, i) => (
            <div key={i} className="flex-1 text-center text-[11px] text-subtle">
              {i + 1}
            </div>
          ))}
        </div>
      </div>

      {/* 7 Day Reward Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-7 gap-3">
        {weeklyRewards.map((reward) => {
          const isJackpot = reward.day === 7;
          const isToday = reward.day === currentDay;
          const isClaimed = reward.claimed;
          const isPast = reward.day < currentDay;
          const isFuture = reward.day > currentDay;

          return (
            <div
              key={reward.day}
              className={`
                relative rounded-xl p-3
                ${isJackpot && !isClaimed
                  ? 'bg-linear-to-br from-warning/40 via-warning/30 to-warning/40 border-2 border-warning/50 shadow-[0_0_20px_rgba(245,158,11,0.2)]'
                  : isToday && !isClaimed
                    ? 'bg-card border-2 border-premium/60 shadow-[0_0_16px_rgba(236,72,153,0.25)]'
                    : isClaimed
                      ? 'bg-background border border-success/30 opacity-60'
                      : 'bg-card border border-muted-label'
                }
              `}
            >
              {/* Day Number */}
              <div className="flex items-center justify-between mb-2">
                <span className={`text-[11px] font-bold ${isJackpot ? 'text-warning' : isToday ? 'text-premium' : 'text-muted-label'}`}>
                  DAY {reward.day}
                </span>
                {isClaimed && (
                  <div className="w-5 h-5 rounded-full bg-success/50 flex items-center justify-center">
                    <Check className="w-3 h-3 text-success" />
                  </div>
                )}
                {isToday && !isClaimed && (
                  <Badge className="bg-premium text-white text-[11px] h-4 px-1">
                    TODAY
                  </Badge>
                )}
                {isJackpot && !isClaimed && (
                  <Sparkles className="w-4 h-4 text-warning" />
                )}
              </div>

              {/* Reward Icon */}
              <div className="flex justify-center my-2">
                <span className="text-2xl">
                  {getRewardIcon(reward.type, isJackpot)}
                </span>
              </div>

              {/* Reward Description */}
              <div className={`text-center text-xs font-medium mb-2 ${
                isClaimed ? 'text-success/60 line-through' :
                isJackpot ? 'text-warning' :
                isToday ? 'text-premium' :
                isFuture ? 'text-muted-label' :
                'text-subtle'
              }`}>
                {isFuture ? '???' : getRewardDescription(reward)}
              </div>

              {/* JACKPOT label */}
              {isJackpot && (
                <div className="text-center mb-2">
                  <span className="text-[11px] font-bold text-warning tracking-wider bg-warning/30 px-2 py-0.5 rounded">
                    <GameIcon icon="game-icons:sparkles" size={16} className="inline" /> JACKPOT <GameIcon icon="game-icons:sparkles" size={16} className="inline" />
                  </span>
                </div>
              )}

              {/* Claim Button */}
              {isClaimable && isToday && !isClaimed && (
                <Button
                  onClick={() => claimDailyReward(reward.day)}
                  className={`w-full bg-premium hover:bg-premium text-white text-xs h-8${prefersReducedMotion ? '' : ' animate-pulse'}`}
                >
                  CLAIM
                </Button>
              )}
              {isClaimed && (
                <div className="w-full h-8 flex items-center justify-center text-[11px] text-success/50 font-medium">
                  Claimed <Check className="w-3 h-3 ml-0.5" aria-hidden="true" />
                </div>
              )}
              {isFuture && (
                <div className="w-full h-8 flex items-center justify-center">
                  <Lock className="w-3 h-3 text-dim" />
                </div>
              )}
              {isPast && !isClaimed && !isToday && (
                <div className="w-full h-8 flex items-center justify-center text-[11px] text-muted-label">
                  Missed
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* No rewards generated yet */}
      {weeklyRewards.length === 0 && (
        <div className="bg-card border border-muted-label rounded-xl p-8 text-center">
          <Calendar className="w-12 h-12 text-muted-label mx-auto mb-3" />
          <p className="text-subtle text-sm">Start your streak by logging in tomorrow!</p>
          <p className="text-muted-label text-xs mt-1">Daily rewards will appear here.</p>
        </div>
      )}

      {/* Streak Multiplier Info */}
      <div className="bg-card border border-premium/30/20 rounded-xl p-4">
        <h3 className="text-sm font-bold text-premium mb-3 flex items-center gap-2">
          <Flame className="w-4 h-4" />
          Streak Bonuses
        </h3>
        <div className="grid grid-cols-3 gap-3">
          <div className={`rounded-lg p-3 text-center border ${loginStreak.currentStreak >= 3 ? 'border-warning/60/40 bg-warning/10' : 'border-muted-label'}`}>
            <div className="text-lg font-bold text-warning">1.5x</div>
            <div className="text-[11px] text-subtle mt-0.5">3+ Days</div>
            {loginStreak.currentStreak >= 3 && (
              <div className="text-[11px] text-warning mt-1 inline-flex items-center gap-0.5"><Check className="w-3 h-3" aria-hidden="true" /> Active</div>
            )}
          </div>
          <div className={`rounded-lg p-3 text-center border ${loginStreak.currentStreak >= 5 ? 'border-domain/40 bg-domain/10' : 'border-muted-label'}`}>
            <div className="text-lg font-bold text-domain">2x</div>
            <div className="text-[11px] text-subtle mt-0.5">5+ Days</div>
            {loginStreak.currentStreak >= 5 && (
              <div className="text-[11px] text-domain mt-1 inline-flex items-center gap-0.5"><Check className="w-3 h-3" aria-hidden="true" /> Active</div>
            )}
          </div>
          <div className={`rounded-lg p-3 text-center border ${loginStreak.currentStreak >= 7 ? 'border-premium/80/40 bg-premium/20/10' : 'border-muted-label'}`}>
            <div className="text-lg font-bold text-premium">3x</div>
            <div className="text-[11px] text-subtle mt-0.5">7+ Days</div>
            {loginStreak.currentStreak >= 7 && (
              <div className="text-[11px] text-premium mt-1 inline-flex items-center gap-0.5"><Check className="w-3 h-3" aria-hidden="true" /> Active</div>
            )}
          </div>
        </div>
      </div>

      {/* Come Back Message */}
      <div className="bg-card border border-brand/20 rounded-xl p-4 text-center">
        <p className="text-sm text-subtle">
          <GameIcon icon="game-icons:present" size={14} className="inline" />{' '}
          {isClaimable ? (
            <>Claim today&apos;s <span className="text-premium font-medium">Day {currentDay}</span> reward, then come back tomorrow for <span className="text-premium font-medium">Day {nextDayOfWeek}</span>!</>
          ) : (
            <>Come back tomorrow for <span className="text-premium font-medium">Day {nextDayOfWeek}</span> reward!</>
          )}
        </p>
        <p className="text-xs text-muted-label mt-1">
          {nextRewardDesc}
          {loginStreak.currentStreak >= 2 && ` • Keep your ${loginStreak.currentStreak}-day streak alive!`}
        </p>
      </div>
    </div>
  );
}
