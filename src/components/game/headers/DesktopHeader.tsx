import { useMemo, useRef, useState } from "react";
import {
  Bell,
  Download,
  Loader2,
  LogIn,
  MoreHorizontal,
  RefreshCw,
  Wifi,
  WifiOff,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  useGameStore,
  formatNumber,
  computeNetIncomePerMinute,
} from "@/lib/game/state/store";
import { WEATHER_DEFS, RESEARCH_TREE } from "@/lib/game/config/configCache";
import { GameIcon } from "@/components/icons";
import { OnlineCount } from "@/components/game/OnlineCount";
import { HeaderNewsTicker } from "@/components/game/headers/parts/HeaderNewsTicker";
import { HeaderLogo } from "@/components/game/headers/parts/HeaderLogo";
import { StatBadge } from "@/components/game/headers/parts/StatBadge";
import { PowerProgressBar } from "@/components/game/headers/parts/PowerProgressBar";
import {
  PowerEfficiencyCard,
  PowerEfficiencyDot,
} from "@/components/game/headers/parts/PowerEfficiencyCard";
import { deriveFactoryHealth } from "@/components/game/headers/parts/FactoryStatusBadge";
import { HeaderSpeedSelect } from "@/components/game/headers/parts/HeaderSpeedSelect";
import { HeaderTimeBar } from "@/components/game/headers/parts/HeaderTimeBar";
import { ActiveEventChip } from "@/components/game/headers/parts/ActiveEventChip";
import { GlobalMarketEventChip } from "@/components/game/headers/parts/GlobalMarketEventChip";
import { CloudSaveIcon } from "@/components/game/headers/parts/CloudSaveIcon";
import { HeaderPillButton } from "@/components/game/headers/parts/HeaderPillButton";
import { HeaderAccountMenu } from "@/components/game/headers/parts/HeaderAccountMenu";
import { HeaderInfoCard } from "@/components/game/headers/parts/HeaderInfoCard";
import { ToolbarButton } from "@/components/game/headers/parts/ToolbarButton";
import {
  BindAccountCardContent,
  CloudSaveCardContent,
  ConfigSourceCardContent,
  CorporationCardContent,
  MoneyCardContent,
  NotificationsCardContent,
  ResearchCardContent,
  WeatherCardContent,
} from "@/components/game/headers/parts/HeaderStatCards";
import { useAuth } from "@/components/providers/AuthProvider";
import { useGameConfig } from "@/components/providers/GameConfigProvider";
import { useCloudSync } from "@/lib/hooks/useCloudSync";
import { useLoginPrompt } from "@/lib/hooks/useLoginPrompt";
import { useAutoSaveIndicator } from "@/lib/hooks/page/useAutoSaveIndicator";
import { useMoneyGlowEffect } from "@/lib/hooks/page/useMoneyGlowEffect";
import { useTickFormat } from "@/lib/hooks/useTickFormat";
import { useHeaderClock } from "@/lib/hooks/page/worldClock/useHeaderClock";
import {
  formatRemaining,
  formatWorldClock,
  DEFAULT_WORLD_CLOCK,
} from "@/lib/utils/time";
import type { GameTab } from "@/lib/game/shared/types/types";

interface DesktopHeaderProps {
  onTabChange: (tab: GameTab) => void;
  onManageAccount?: () => void;
}

const SPEED_OPTIONS = [1, 2, 5, 10] as const;

/** Keyboard focus treatment shared by every focusable stat pill (P2-4). */
const PILL_FOCUS =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

const HEALTH_SPOKEN = {
  operational: "operational",
  watch: "needs attention",
  critical: "critical",
} as const;

export function DesktopHeader({
  onTabChange,
  onManageAccount,
}: DesktopHeaderProps) {
  const gameTick = useGameStore((s) => s.gameTick);
  const gameSpeed = useGameStore((s) => s.gameSpeed);
  // C-009: paused/togglePause removed — pause was client-only and the
  // server tick runner ignored it. The pause button is removed below.
  const prestigeState = useGameStore((s) => s.prestigeState);
  const effectiveSpeed =
    gameSpeed *
    (1 +
      prestigeState.bonuses
        .filter((b) => b.purchased && b.effect.type === "gameSpeed")
        .reduce((sum, b) => sum + b.effect.value, 0));
  const money = useGameStore((s) => s.money);
  const totalMoneyEarned = useGameStore((s) => s.totalMoneyEarned);
  const pendingPayout = useGameStore((s) => s.pendingPayout);
  const payoutConfig = useGameStore((s) => s.payoutConfig);
  const collectPayout = useGameStore((s) => s.collectPayout);
  const setGameSpeed = useGameStore((s) => s.setGameSpeed);
  const powerGrid = useGameStore((s) => s.powerGrid);
  const productionSnapshot = useGameStore((s) => s.productionSnapshot);
  const buildings = useGameStore((s) => s.buildings);
  const completedResearch = useGameStore((s) => s.completedResearch);
  const researchPoints = useGameStore((s) => s.researchPoints);
  const notifications = useGameStore((s) => s.notifications);
  const activeEvents = useGameStore((s) => s.activeEvents);
  const weather = useGameStore((s) => s.weather);

  const { showSavedFlash } = useAutoSaveIndicator();
  const { moneyGlow } = useMoneyGlowEffect();
  const { user, isGuest, signOut, loading: authLoading } = useAuth();
  const { isUsingSupabase, reload: reloadConfig } = useGameConfig();
  const { saveToCloud, loadFromCloud, isSyncing } = useCloudSync();
  const { promptLogin } = useLoginPrompt();
  const [tickFormat] = useTickFormat();
  // SERVER_TIME_AUDIT D4: `displayTick` is the player's own tick,
  // interpolated from the last server gameTick at the game speed and reset
  // on every server update. `worldUtcMs` is the SHARED world clock: server
  // UTC (from a server time sample + monotonic time), identical for every
  // player at the same instant — never the per-player tick or Date.now().
  const { displayTick, worldUtcMs } = useHeaderClock();
  const worldClock = DEFAULT_WORLD_CLOCK;
  // P1-5: the world clock is the only clock in the bar.
  const worldTime = formatWorldClock(worldUtcMs, worldClock);

  const [cloudStatus, setCloudStatus] = useState<
    "idle" | "saving" | "success" | "error"
  >("idle");

  const powerPercent =
    powerGrid.totalConsumption > 0
      ? Math.min(
          100,
          (powerGrid.totalProduction / powerGrid.totalConsumption) * 100,
        )
      : powerGrid.totalProduction > 0
        ? 100
        : 0;

  const incomePerMinute = useMemo(() => {
    // C-007: use the shared formula so Dashboard and the headers stay
    // in sync at any game speed and payout interval.
    return computeNetIncomePerMinute(
      productionSnapshot.payoutPerCycle || 0,
      effectiveSpeed,
      payoutConfig.basePayoutInterval,
    );
  }, [
    productionSnapshot.payoutPerCycle,
    effectiveSpeed,
    payoutConfig.basePayoutInterval,
  ]);

  const factoryEfficiency = useMemo(() => {
    const activeBuildings = buildings.filter((b) => b.active);
    if (activeBuildings.length === 0) return 0;
    return (
      (activeBuildings.reduce((sum, b) => sum + b.efficiency, 0) /
        activeBuildings.length) *
      powerGrid.efficiency
    );
  }, [buildings, powerGrid.efficiency]);
  const hasActiveBuildings = buildings.some((b) => b.active);
  const factoryHealth = deriveFactoryHealth(
    powerGrid.overload,
    factoryEfficiency,
  );

  const unreadNotifications = notifications.filter((n) => !n.read).length;

  const userName =
    user?.user_metadata?.full_name || user?.email?.split("@")[0] || "Commander";
  const userAvatar = user?.user_metadata?.avatar_url;

  // Phase 5.5: debounce + reactive isSyncing guard. Layer 1 (time lock)
  // throttles accidental double-clicks; layer 2 (isSyncing) blocks clicks
  // during in-flight auto-save or unload flush. The service-level
  // isSyncing flag is the final word — this is purely UX polish.
  const lastSaveClickRef = useRef(0);
  const SAVE_DEBOUNCE_MS = 2000;
  const handleCloudSave = async () => {
    if (isSyncing) return;
    const now = Date.now();
    if (now - lastSaveClickRef.current < SAVE_DEBOUNCE_MS) return;
    lastSaveClickRef.current = now;
    setCloudStatus("saving");
    const result = await saveToCloud();
    setCloudStatus(result.success ? "success" : "error");
    setTimeout(() => setCloudStatus("idle"), 2000);
  };

  const handleCloudLoad = async () => {
    setCloudStatus("saving");
    const result = await loadFromCloud();
    setCloudStatus(result.success ? "success" : "error");
    setTimeout(() => setCloudStatus("idle"), 2000);
  };

  // P1-4: neutral power readout when nothing consumes power.
  const powerIdle = powerGrid.totalConsumption === 0;
  const powerVariant = powerIdle
    ? "neutral"
    : powerPercent >= 80
      ? "success"
      : powerPercent >= 50
        ? "warning"
        : "danger";
  const powerSummary = `Power ${formatNumber(powerGrid.totalProduction)} of ${formatNumber(powerGrid.totalConsumption)} MW`;
  const powerAriaLabel = powerIdle
    ? powerSummary
    : `${powerSummary}, factory ${hasActiveBuildings ? HEALTH_SPOKEN[factoryHealth] : "idle"}`;

  const bellBadgeClass =
    notifications[0]?.type === "error"
      ? "bg-danger"
      : notifications[0]?.type === "warning"
        ? "bg-domain"
        : "bg-brand";

  const weatherDef = WEATHER_DEFS[weather.current];

  return (
    <>
      {/* Row 1 (h-12): one no-wrap row — left group, flex-1 spacer, right group (P1-1). */}
      <div className="hidden lg:flex flex-nowrap items-center gap-2 xl:gap-3 h-12 max-w-screen-2xl mx-auto">
        {/* ── Left: logo + stat pills ── */}
        <div className="flex items-center gap-2 xl:gap-3 shrink-0">
          <HeaderLogo
            buildingsCount={buildings.length}
            gameTick={gameTick}
            corporationPoints={prestigeState.corporationPoints}
            userName={userName}
            subtitleClassName="hidden xl:block"
          />
          <div className="stat-badge-separator" aria-hidden="true" />
          <div className="flex items-center gap-1.5 xl:gap-2">
            <HeaderInfoCard
              openDelay={150}
              contentClassName="w-72 border-brand/30"
              content={
                <MoneyCardContent
                  money={money}
                  pendingPayout={pendingPayout}
                  incomePerMinute={incomePerMinute}
                  totalMoneyEarned={totalMoneyEarned}
                />
              }
            >
              <StatBadge
                tabIndex={0}
                icon={<GameIcon ui="money" size={14} />}
                value={
                  <>
                    <span className="text-muted-label text-xs">$</span>
                    {formatNumber(money)}
                  </>
                }
                variant="success"
                ariaLabel={`Money $${formatNumber(money)}`}
                pulseClassName={moneyGlow ? "money-glow" : undefined}
                className={`stat-badge stat-badge-money font-bold ${PILL_FOCUS}`}
              >
                {pendingPayout > 0 && !payoutConfig.autoCollect && (
                  <button
                    type="button"
                    onClick={collectPayout}
                    className="ml-0.5 h-6 inline-flex items-center gap-1 bg-success/40 hover:bg-success/50 text-success text-[11px] font-mono tabular-nums px-1.5 rounded-md border border-success/30 motion-safe:animate-pulse motion-safe:transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                    aria-label={`Collect pending payout: $${formatNumber(pendingPayout)}`}
                    title="Click to collect pending payout"
                  >
                    <GameIcon ui="money" size={12} className="inline-flex" />$
                    {formatNumber(pendingPayout)}
                  </button>
                )}
              </StatBadge>
            </HeaderInfoCard>

            <PowerEfficiencyCard
              factoryEfficiency={factoryEfficiency}
              health={factoryHealth}
              hasActiveBuildings={hasActiveBuildings}
              totalProduction={powerGrid.totalProduction}
              totalConsumption={powerGrid.totalConsumption}
              powerPercent={powerPercent}
            >
              <StatBadge
                tabIndex={0}
                icon={<GameIcon ui="power" size={14} />}
                value={
                  <>
                    {formatNumber(powerGrid.totalProduction)}
                    <span className="text-muted-label"> / </span>
                    {formatNumber(powerGrid.totalConsumption)}{" "}
                    <span className="text-muted-label text-xs">MW</span>
                  </>
                }
                variant={powerVariant}
                ariaLabel={powerAriaLabel}
                pulseClassName={powerGrid.overload ? "warning-pulse" : undefined}
                className={`stat-badge stat-badge-power relative ${PILL_FOCUS}`}
              >
                {!powerIdle && (
                  <PowerEfficiencyDot
                    health={factoryHealth}
                    hasActiveBuildings={hasActiveBuildings}
                  />
                )}
                <PowerProgressBar percent={powerPercent} />
              </StatBadge>
            </PowerEfficiencyCard>

            <HeaderInfoCard
              contentClassName="w-72 border-research/30"
              content={
                <ResearchCardContent
                  researchPoints={researchPoints}
                  completedCount={completedResearch.length}
                  totalCount={RESEARCH_TREE.length}
                />
              }
            >
              <StatBadge
                tabIndex={0}
                icon={<GameIcon ui="researchPoints" size={14} />}
                value={
                  <>
                    {formatNumber(researchPoints)}{" "}
                    <span className="text-muted-label text-xs">RP</span>
                  </>
                }
                variant="research"
                ariaLabel={`Research points ${formatNumber(researchPoints)}`}
                className={`stat-badge stat-badge-rp ${PILL_FOCUS}`}
              />
            </HeaderInfoCard>

            <HeaderInfoCard
              contentClassName="w-72 border-premium/30"
              content={
                <CorporationCardContent
                  corporationPoints={prestigeState.corporationPoints}
                  totalPrestiges={prestigeState.totalPrestiges}
                />
              }
            >
              <StatBadge
                tabIndex={0}
                icon={<GameIcon ui="corporationPoints" size={14} />}
                value={
                  <>
                    {prestigeState.corporationPoints}{" "}
                    <span className="text-muted-label text-xs">CP</span>
                  </>
                }
                variant="premium"
                ariaLabel={`Corporation points ${prestigeState.corporationPoints}`}
                className={`stat-badge stat-badge-cp ${PILL_FOCUS}`}
              />
            </HeaderInfoCard>
          </div>
        </div>

        <div className="flex-1" aria-hidden="true" />

        {/* ── Right: controls + status ── */}
        <div className="flex items-center gap-2 min-w-0">
          <HeaderSpeedSelect<number>
            options={SPEED_OPTIONS}
            value={gameSpeed}
            onChange={setGameSpeed}
          />

          <HeaderTimeBar
            gameTick={gameTick}
            tickFormat={tickFormat}
            gameSpeed={gameSpeed}
          >
            <div
              role="timer"
              tabIndex={0}
              aria-label={`World time ${worldTime} UTC · tick ${displayTick}`}
              className="flex items-center gap-1 h-8 px-1.5 shrink-0 font-mono cursor-default rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              <span
                className="text-xs text-brand font-bold tabular-nums"
                aria-hidden="true"
              >
                {worldTime}
              </span>
              <span
                className="hidden xl:flex items-center gap-1 text-xs text-muted-label tabular-nums"
                aria-hidden="true"
              >
                <span>·</span>
                <span>tick {displayTick}</span>
              </span>
            </div>
          </HeaderTimeBar>

          <div
            className="stat-badge-separator hidden xl:block shrink-0"
            aria-hidden="true"
          />

          <div className="flex items-center gap-1 min-w-0 overflow-hidden p-0.5 empty:hidden">
            <GlobalMarketEventChip />
            {activeEvents.map((e) => (
              <ActiveEventChip key={e.id} event={e} />
            ))}
          </div>

          <div className="hidden xl:flex shrink-0">
            <HeaderInfoCard
              content={<WeatherCardContent weather={weather} />}
            >
              <Badge
                role="group"
                tabIndex={0}
                aria-label={`Weather: ${weatherDef?.name}${weather.remaining > 0 ? `, ${formatRemaining(weather.remaining)} remaining` : ""}`}
                variant="outline"
                className={`h-6 gap-1 text-xs px-2 py-0 cursor-default ${PILL_FOCUS} ${
                  weather.current === "clear"
                    ? "border-subtle/50 text-subtle bg-subtle/20"
                    : "border-brand/50 text-brand bg-brand/20"
                }`}
              >
                <GameIcon
                  icon={weatherDef?.icon}
                  size={12}
                  className="inline-flex"
                  aria-hidden="true"
                />
                {weatherDef?.name}
              </Badge>
            </HeaderInfoCard>
          </div>

          <div className="hidden xl:flex shrink-0">
            <HeaderInfoCard
              content={
                <ConfigSourceCardContent isUsingSupabase={isUsingSupabase} />
              }
            >
              <Badge
                role="group"
                tabIndex={0}
                aria-label={`Config source: ${isUsingSupabase ? "Live (Supabase connected)" : "Local (using local config)"}`}
                variant="outline"
                className={`h-6 gap-1 text-xs px-2 py-0 cursor-default ${PILL_FOCUS} ${
                  isUsingSupabase
                    ? "border-success/50 text-success bg-success/20"
                    : "border-warning/50 text-warning bg-warning/20"
                }`}
              >
                {isUsingSupabase ? (
                  <Wifi className="w-3 h-3" aria-hidden="true" />
                ) : (
                  <WifiOff className="w-3 h-3" aria-hidden="true" />
                )}
                {isUsingSupabase ? "Live" : "Local"}
              </Badge>
            </HeaderInfoCard>
          </div>

          <div className="hidden xl:flex shrink-0">
            <OnlineCount />
          </div>

          <HeaderInfoCard
            contentClassName="w-80 border-brand/30"
            content={
              <NotificationsCardContent
                notifications={notifications}
                unreadCount={unreadNotifications}
              />
            }
          >
            <ToolbarButton
              className="shrink-0"
              icon={<Bell className="w-4 h-4" aria-hidden="true" />}
              ariaLabel={`Notifications: ${unreadNotifications} unread`}
              onClick={() => onTabChange("notifications")}
              badge={
                unreadNotifications > 0
                  ? unreadNotifications > 9
                    ? "9+"
                    : unreadNotifications
                  : undefined
              }
              badgeClassName={bellBadgeClass}
            />
          </HeaderInfoCard>

          {/* Save status (P2-1): one cloud button + a "Saved" flash. Hidden
              cloud button when signed out (P2-3); local auto-save still flashes. */}
          <div className="flex items-center gap-1 shrink-0">
            {user && (
              <HeaderInfoCard
                content={<CloudSaveCardContent cloudStatus={cloudStatus} />}
              >
                <ToolbarButton
                  icon={<CloudSaveIcon state={cloudStatus} sizeClassName="w-4 h-4" />}
                  ariaLabel="Save to Cloud"
                  onClick={handleCloudSave}
                  disabled={cloudStatus === "saving" || isSyncing}
                />
              </HeaderInfoCard>
            )}
            <span
              role="status"
              aria-live="polite"
              className="text-xs text-success"
            >
              {showSavedFlash ? "Saved" : ""}
            </span>
          </div>

          {/* P2-2: single overflow menu. Items hidden below xl live here too. */}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <ToolbarButton
                className="shrink-0"
                icon={<MoreHorizontal className="w-4 h-4" aria-hidden="true" />}
                ariaLabel="More header actions"
              />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="end"
              className="w-60 bg-card border-brand/30"
            >
              <DropdownMenuLabel className="text-xs">
                Header actions
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuLabel
                className={`text-xs font-normal flex items-center gap-1.5 ${isUsingSupabase ? "text-success" : "text-warning"}`}
              >
                {isUsingSupabase ? (
                  <Wifi className="w-3 h-3" aria-hidden="true" />
                ) : (
                  <WifiOff className="w-3 h-3" aria-hidden="true" />
                )}
                Config: {isUsingSupabase ? "Live (Supabase)" : "Local"}
              </DropdownMenuLabel>
              <div className="flex items-center justify-between gap-2 px-2 py-1.5 text-xs text-subtle">
                <span>Players online</span>
                <OnlineCount />
              </div>
              <DropdownMenuLabel className="xl:hidden text-xs font-normal text-subtle flex items-center gap-1.5">
                <GameIcon
                  icon={weatherDef?.icon}
                  size={12}
                  className="inline-flex"
                  aria-hidden="true"
                />
                Weather: {weatherDef?.name}
                {weather.remaining > 0
                  ? ` · ${formatRemaining(weather.remaining)}`
                  : ""}
              </DropdownMenuLabel>
              <DropdownMenuLabel className="xl:hidden text-xs font-normal text-subtle font-mono tabular-nums">
                {worldTime} · tick {displayTick}
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={reloadConfig}
                className="text-xs cursor-pointer focus-visible:ring-2 focus-visible:ring-brand"
              >
                <RefreshCw className="w-3 h-3 mr-2" aria-hidden="true" /> Reload
                Config
              </DropdownMenuItem>
              {user && !isGuest && (
                <DropdownMenuItem
                  onSelect={handleCloudLoad}
                  className="text-xs cursor-pointer focus-visible:ring-2 focus-visible:ring-brand"
                >
                  <Download className="w-3 h-3 mr-2" aria-hidden="true" /> Load
                  from Cloud
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>

          {authLoading ? (
            <Loader2
              className="w-4 h-4 shrink-0 text-subtle motion-safe:animate-spin"
              role="img"
              aria-label="Loading account"
            />
          ) : isGuest ? (
            <HeaderInfoCard content={<BindAccountCardContent />}>
              <HeaderPillButton
                className="shrink-0"
                icon={<LogIn className="w-3 h-3" aria-hidden="true" />}
                label="Bind Account"
                onClick={() => promptLogin("manual")}
              />
            </HeaderInfoCard>
          ) : user ? (
            <HeaderAccountMenu
              userName={userName}
              isGuest={isGuest}
              userAvatar={userAvatar}
              userEmail={user.email ?? undefined}
              cloudStatus={cloudStatus}
              isSyncing={isSyncing}
              onManageAccount={onManageAccount}
              onCloudSave={handleCloudSave}
              onCloudLoad={handleCloudLoad}
              onSignOut={signOut}
            />
          ) : (
            <HeaderPillButton
              icon={<LogIn className="w-3 h-3" aria-hidden="true" />}
              label="Sign In"
              onClick={() => promptLogin("manual")}
            />
          )}
        </div>
      </div>

      {/* Floating news ticker: absolutely positioned below the header,
          shown only when there is relevant news. */}
      <HeaderNewsTicker notifications={notifications} gameTick={gameTick} />
    </>
  );
}
