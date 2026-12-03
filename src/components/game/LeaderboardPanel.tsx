'use client';

import { useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from '@/components/providers/AuthProvider';
import { formatNumber } from '@/lib/game/state/store';
import { RANK_THRESHOLDS } from '@/lib/game/config/configCache';
import { FALLBACK_RANK, findRankForScore } from '@/lib/game/progression/rank/rankProgress';
import { useLeaderboardPolling } from '@/lib/hooks/page/useLeaderboardPolling';
import { Trophy, ChevronDown, ChevronUp, Building2, FlaskConical, ScrollText, Coins, Clock, RotateCcw, Loader2, RefreshCw, Crown, Medal, Award, Globe, LogIn, WifiOff, Check } from 'lucide-react';
import { GameIcon } from '@/components/icons';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { formatDuration } from '@/lib/utils/time';

// ─── Types ──────────────────────────────────────────────────────────────

interface LeaderboardEntry {
  id: string;
  user_id: string;
  corporation_name: string;
  score: number;
  total_money_earned: number;
  buildings_built: number;
  research_completed: number;
  contracts_completed: number;
  prestige_count: number;
  play_time_ticks: number;
  rank_name: string | null;
  game_tick: number;
  created_at: string;
  rank: number;
}

interface UserRankInfo {
  bestScore: number;
  bestRank: number;
  totalRuns: number;
}

// ─── Helpers ────────────────────────────────────────────────────────────

const getRankBadgeColor = (rank: number) => {
  if (rank === 1) return 'from-warning/50 to-warning/70'; // Gold
  if (rank === 2) return 'from-300-gray to-muted-label/40'; // Silver
  if (rank === 3) return 'from-warning/70 to-warning/90'; // Bronze
  return 'from-muted-label/30 to-muted-label/20';
};

const getRankBadgeBg = (rank: number) => {
  if (rank === 1) return 'bg-warning/20 border-warning/40';
  if (rank === 2) return 'bg-muted-label/40/20 border-muted-label/30/40';
  if (rank === 3) return 'bg-warning/20 border-warning/60/40';
  return 'bg-muted-label/50 border-muted-label/40';
};

const getRankIcon = (rank: number) => {
  if (rank === 1) return <Crown className="w-4 h-4" />;
  if (rank === 2) return <Medal className="w-4 h-4" />;
  if (rank === 3) return <Award className="w-4 h-4" />;
  return <span className="text-xs font-bold">#{rank}</span>;
};


// Normalized (sorted, de-duplicated) lookup — runtime config rows may be
// unordered. FALLBACK_RANK covers an empty / fully-invalid config, which
// previously returned undefined and crashed on `.icon`.
const getRankForScore = (score: number) =>
  findRankForScore(score, RANK_THRESHOLDS) ?? FALLBACK_RANK;

const timeAgo = (dateStr: string): string => {
  const seconds = Math.floor((Date.now() - new Date(dateStr).getTime()) / 1000);
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  if (seconds < 604800) return `${Math.floor(seconds / 86400)}d ago`;
  return new Date(dateStr).toLocaleDateString();
};

// ─── Component ──────────────────────────────────────────────────────────

export default function LeaderboardPanel() {
  const { user } = useAuth();

  // State
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [userRank, setUserRank] = useState<UserRankInfo | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedEntry, setExpandedEntry] = useState<string | null>(null);
  const [lastRefresh, setLastRefresh] = useState<number>(0);

  // ── Fetch leaderboard data ──
  const fetchLeaderboard = useCallback(async () => {
    setIsLoading(true);
    setError(null);

    try {
      const params = new URLSearchParams({ limit: '50' });
      if (user?.id) {
        params.set('userId', user.id);
      }

      const response = await fetch(`/api/game/leaderboard?${params}`);
      if (!response.ok) {
        throw new Error(`Failed to load leaderboard (${response.status})`);
      }

      const data = await response.json();
      setEntries(data.entries || []);
      setUserRank(data.userRank || null);
      setLastRefresh(Date.now());
    } catch (err) {
      console.error('[Leaderboard] Fetch error:', err);
      setError(err instanceof Error ? err.message : 'Failed to load leaderboard');
    } finally {
      setIsLoading(false);
    }
  }, [user?.id]);

  // Fetch on mount and when user changes
  useEffect(() => {
    fetchLeaderboard();
  }, [fetchLeaderboard]);

  // P2-12: shared backoff-aware polling hook. Replaces the previous
  // component-owned setInterval (no visibility handling, no failure
  // backoff). The hook pauses while the tab is hidden and escalates
  // backoff on 429/5xx.
  useLeaderboardPolling(fetchLeaderboard);

  const toggleExpand = useCallback((id: string) => {
    setExpandedEntry(prev => prev === id ? null : id);
  }, []);

  // ── Stats ──
  const stats = useMemo(() => {
    if (entries.length === 0) return null;
    const bestScore = Math.max(...entries.map(e => e.score));
    const totalPrestiges = entries.reduce((sum, e) => sum + e.prestige_count, 0);
    const uniquePlayers = new Set(entries.map(e => e.user_id)).size;
    return { bestScore, totalPrestiges, uniquePlayers, totalRuns: entries.length };
  }, [entries]);

  // ── Loading state ──
  if (isLoading && entries.length === 0) {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2">
          <Trophy className="w-5 h-5 text-warning" />
          <h2 className="text-xl font-bold text-warning neon-glow-cyan">LEADERBOARD</h2>
        </div>
        <div className="rounded-lg border border-brand/20 bg-card p-8 text-center">
          <Loader2 className="w-8 h-8 text-brand animate-spin mx-auto mb-3" />
          <p className="text-sm text-subtle">Loading global rankings...</p>
        </div>
      </div>
    );
  }

  // ── Error state ──
  if (error && entries.length === 0) {
    return (
      <div className="space-y-4">
        <div className="flex items-center gap-2">
          <Trophy className="w-5 h-5 text-warning" />
          <h2 className="text-xl font-bold text-warning neon-glow-cyan">LEADERBOARD</h2>
        </div>
        <div className="rounded-lg border border-danger/40/30 bg-card p-8 text-center">
          <WifiOff className="w-8 h-8 text-danger mx-auto mb-3" />
          <p className="text-sm text-danger">{error}</p>
          <Button
            variant="outline"
            size="sm"
            onClick={fetchLeaderboard}
            className="mt-3 border-brand/30 text-brand hover:bg-brand/20"
          >
            <RefreshCw className="w-3 h-3 mr-1.5" /> Retry
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <Trophy className="w-5 h-5 text-warning" />
          <h2 className="text-xl font-bold text-warning neon-glow-cyan">LEADERBOARD</h2>
          <Badge variant="outline" className="text-[10px] border-brand/30 text-brand bg-brand/20">
            <Globe className="w-2.5 h-2.5 mr-1" /> Global
          </Badge>
          {user && (
            <Badge variant="outline" className="text-[10px] border-success/30 text-success bg-success/20">
              <Check className="w-2.5 h-2.5 mr-1" aria-hidden="true" /> Signed In
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[10px] text-muted-label">
            {lastRefresh > 0 ? `Updated ${timeAgo(new Date(lastRefresh).toISOString())}` : 'Loading...'}
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={fetchLeaderboard}
            disabled={isLoading}
            className="h-6 w-6 p-0 text-muted-label hover:text-brand"
            aria-label="Refresh leaderboard"
          >
            <RefreshCw className={`w-3 h-3 ${isLoading ? 'animate-spin' : ''}`} />
          </Button>
        </div>
      </div>

      {/* User's Rank Card (only if authenticated and has entries) */}
      {user && userRank && userRank.bestScore > 0 && (
        <div className="rounded-lg border border-brand/30 bg-brand/10 p-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-lg bg-linear-to-br from-brand to-success/80 flex items-center justify-center text-xs font-bold text-white shadow-lg">
                #{userRank.bestRank}
              </div>
              <div>
                <div className="text-xs font-bold text-brand">Your Best Ranking</div>
                <div className="text-[10px] text-muted-label">
                  <GameIcon icon={getRankForScore(userRank.bestScore).icon} size={14} className="inline-flex" /> {getRankForScore(userRank.bestScore).name}
                </div>
              </div>
            </div>
            <div className="text-right">
              <div className="text-sm font-mono font-bold text-warning">{formatNumber(userRank.bestScore)}</div>
              <div className="text-[10px] text-muted-label">{userRank.totalRuns} run{userRank.totalRuns !== 1 ? 's' : ''}</div>
            </div>
          </div>
        </div>
      )}

      {/* Not signed in notice */}
      {!user && (
        <div className="rounded-lg border border-warning/30 bg-warning/10 p-3 flex items-center gap-2">
          <LogIn className="w-4 h-4 text-warning shrink-0" />
          <div className="text-xs text-warning">
            Sign in to submit your score and compete on the global leaderboard. Prestige to record your run!
          </div>
        </div>
      )}

      {/* Leaderboard Table */}
      {entries.length === 0 ? (
        <div className="rounded-lg border border-brand/20 bg-card p-8 text-center">
          <div className="mb-3"><GameIcon icon="game-icons:trophy" size={28} /></div>
          <div className="text-sm text-subtle font-medium">No entries yet</div>
          <div className="text-xs text-muted-label mt-1">
            Be the first to prestige and claim the #1 spot!
          </div>
        </div>
      ) : (
        <div className="space-y-1.5">
          {entries.map((entry) => {
            const isExpanded = expandedEntry === entry.id;
            const isCurrentUser = user?.id === entry.user_id;
            const rankInfo = getRankForScore(entry.score);
            return (
              <div
                key={entry.id}
                className={`rounded-lg border ${
                  isCurrentUser
                    ? 'bg-brand/15 border-brand/40 ring-1 ring-brand/20'
                    : entry.rank <= 3
                      ? getRankBadgeBg(entry.rank)
                      : 'bg-card border-brand/20'
                } ${isExpanded ? 'ring-1 ring-brand/30' : ''}`}
              >
                {/* Main Row */}
                <button
                  onClick={() => toggleExpand(entry.id)}
                  aria-expanded={isExpanded}
                  className="w-full flex items-center gap-3 p-3 text-left hover:bg-white/2 transition-colors"
                >
                  {/* Rank Badge */}
                  <div className={`shrink-0 w-8 h-8 rounded-lg bg-linear-to-br ${getRankBadgeColor(entry.rank)} flex items-center justify-center text-xs font-bold text-white shadow-lg`}>
                    {getRankIcon(entry.rank)}
                  </div>

                  {/* Corporation Info */}
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-subtle truncate">
                        {entry.corporation_name}
                      </span>
                      {isCurrentUser && (
                        <Badge variant="outline" className="text-[11px] px-1 py-0 border-brand/40 text-brand bg-brand/30">
                          YOU
                        </Badge>
                      )}
                      {entry.rank_name ? (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted-label/80 text-subtle shrink-0">
                          {entry.rank_name}
                        </span>
                      ) : (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted-label/80 text-subtle shrink-0">
                          <GameIcon icon={rankInfo.icon} size={12} className="inline-flex" /> {rankInfo.name}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-3 mt-0.5 text-[10px] text-muted-label">
                      <span className="flex items-center gap-0.5">
                        <Building2 className="w-3 h-3" />{entry.buildings_built}
                      </span>
                      <span className="flex items-center gap-0.5">
                        <FlaskConical className="w-3 h-3" />{entry.research_completed}
                      </span>
                      <span className="flex items-center gap-0.5">
                        <ScrollText className="w-3 h-3" />{entry.contracts_completed}
                      </span>
                    </div>
                  </div>

                  {/* Score */}
                  <div className="text-right shrink-0">
                    <div className="text-sm font-mono font-bold text-warning">{formatNumber(entry.score)}</div>
                    <div className="text-[10px] text-muted-label">Score</div>
                  </div>

                  {/* Expand Toggle */}
                  <div className="shrink-0 text-muted-label">
                    {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                  </div>
                </button>

                {/* Expanded Details */}
                {isExpanded && (
                  <div className="overflow-hidden">
                    <div className="px-3 pb-3 pt-0 border-t border-muted-label/50">
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 mt-2">
                        <div className="bg-background rounded-lg p-3">
                          <div className="text-[10px] text-muted-label flex items-center gap-1">
                            <Coins className="w-3 h-3 text-success" /> Money Earned
                          </div>
                          <div className="text-xs font-mono text-success">${formatNumber(entry.total_money_earned)}</div>
                        </div>
                        <div className="bg-background rounded-lg p-3">
                          <div className="text-[10px] text-muted-label flex items-center gap-1">
                            <Building2 className="w-3 h-3 text-brand" /> Buildings
                          </div>
                          <div className="text-xs font-mono text-brand">{entry.buildings_built}</div>
                        </div>
                        <div className="bg-background rounded-lg p-3">
                          <div className="text-[10px] text-muted-label flex items-center gap-1">
                            <FlaskConical className="w-3 h-3 text-research" /> Research
                          </div>
                          <div className="text-xs font-mono text-research">{entry.research_completed}</div>
                        </div>
                        <div className="bg-background rounded-lg p-3">
                          <div className="text-[10px] text-muted-label flex items-center gap-1">
                            <ScrollText className="w-3 h-3 text-danger" /> Contracts
                          </div>
                          <div className="text-xs font-mono text-danger">{entry.contracts_completed}</div>
                        </div>
                        <div className="bg-background rounded-lg p-3">
                          <div className="text-[10px] text-muted-label flex items-center gap-1">
                            <Clock className="w-3 h-3 text-warning" /> Play Time
                          </div>
                          <div className="text-xs font-mono text-warning">{formatDuration(entry.play_time_ticks)}</div>
                        </div>
                        <div className="bg-background rounded-lg p-3">
                          <div className="text-[10px] text-muted-label flex items-center gap-1">
                            <RotateCcw className="w-3 h-3 text-premium" /> Prestiges
                          </div>
                          <div className="text-xs font-mono text-premium">{entry.prestige_count}</div>
                        </div>
                      </div>
                      <div className="text-[10px] text-muted-label mt-2 flex items-center justify-between">
                        <span>Recorded at Tick #{formatNumber(entry.game_tick)}</span>
                        <span>{timeAgo(entry.created_at)}</span>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Stats Summary */}
      {stats && (
        <div className="rounded-lg border border-brand/20 bg-card p-3">
          <div className="text-xs text-subtle font-medium mb-2">Global Leaderboard Stats</div>
          <div className="grid grid-cols-4 gap-3">
            <div className="text-center">
              <div className="text-sm font-mono font-bold text-warning">
                {formatNumber(stats.bestScore)}
              </div>
              <div className="text-[10px] text-muted-label">Best Score</div>
            </div>
            <div className="text-center">
              <div className="text-sm font-mono font-bold text-brand">
                {stats.uniquePlayers}
              </div>
              <div className="text-[10px] text-muted-label">Players</div>
            </div>
            <div className="text-center">
              <div className="text-sm font-mono font-bold text-research">
                {stats.totalRuns}
              </div>
              <div className="text-[10px] text-muted-label">Total Runs</div>
            </div>
            <div className="text-center">
              <div className="text-sm font-mono font-bold text-premium">
                {stats.totalPrestiges}
              </div>
              <div className="text-[10px] text-muted-label">Total Prestiges</div>
            </div>
          </div>
        </div>
      )}

      {/* Info Card */}
      <div className="bg-card border border-brand/20 rounded-xl p-4">
        <div className="flex items-start gap-2">
          <Trophy className="w-4 h-4 text-warning mt-0.5 shrink-0" />
          <div className="text-[10px] text-muted-label space-y-1">
            <p>
              <span className="text-subtle font-semibold">How it works:</span> The leaderboard records your score every time you prestige (Global Expand).
              Scores are validated server-side to prevent cheating.
            </p>
            <p>
              <span className="text-warning font-semibold">Score formula:</span> Total Money Earned + Buildings × 100 + Research × 200 + Contracts × 50 + Prestiges × 500
            </p>
            <p>
              <span className="text-success font-semibold">Requirement:</span> You must be signed in to submit scores. Guest progress is local-only and won&apos;t appear on the leaderboard.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
