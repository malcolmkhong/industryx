import Image from "next/image";
import { useMemo, useRef, useState } from "react";
import {
  Bell,
  Cloud,
  Download,
  Loader2,
  LogIn,
  LogOut,
  Menu,
  RefreshCw,
  User,
  Wifi,
  WifiOff,
} from "lucide-react";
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
import { HeaderLogo } from "@/components/game/headers/parts/HeaderLogo";
import { StatBadge } from "@/components/game/headers/parts/StatBadge";
import { PowerProgressBar } from "@/components/game/headers/parts/PowerProgressBar";
import {
  PowerEfficiencyCard,
  PowerEfficiencyDot,
} from "@/components/game/headers/parts/PowerEfficiencyCard";
import { deriveFactoryHealth } from "@/components/game/headers/parts/FactoryStatusBadge";
import { HeaderSpeedSelect } from "@/components/game/headers/parts/HeaderSpeedSelect";
import { ActiveEventChip } from "@/components/game/headers/parts/ActiveEventChip";
import { GlobalMarketEventChip } from "@/components/game/headers/parts/GlobalMarketEventChip";
import { CloudSaveIcon } from "@/components/game/headers/parts/CloudSaveIcon";
import { HeaderInfoCard } from "@/components/game/headers/parts/HeaderInfoCard";
import { ToolbarButton } from "@/components/game/headers/parts/ToolbarButton";
import {
  CorporationCardContent,
  MoneyCardContent,
  ResearchCardContent,
  WeatherCardContent,
} from "@/components/game/headers/parts/HeaderStatCards";
import { useTickFormat } from "@/lib/hooks/useTickFormat";
import { formatByMode, formatRemaining } from "@/lib/utils/time";
import { useAuth } from "@/components/providers/AuthProvider";
import { useGameConfig } from "@/components/providers/GameConfigProvider";
import { useCloudSync } from "@/lib/hooks/useCloudSync";
import { useLoginPrompt } from "@/lib/hooks/useLoginPrompt";
import { useAutoSaveIndicator } from "@/lib/hooks/page/useAutoSaveIndicator";
import { useMoneyGlowEffect } from "@/lib/hooks/page/useMoneyGlowEffect";
import type { GameTab } from "@/lib/game/shared/types/types";

interface MobileHeaderProps {
  onTabChange: (tab: GameTab) => void;
  onManageAccount?: () => void;
}

const SPEED_OPTIONS = [1, 2, 5, 10] as const;

/** 44px tap target wrapping a visual h-8 stat pill (P2-8). */
const PILL_TAP_TARGET =
  "min-h-11 shrink-0 flex items-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand";

/** Mobile stat pill: h-8 px-2 text-xs font-mono. */
const MOBILE_PILL = "px-2 gap-1";

const MENU_ITEM =
  "text-xs min-h-11 cursor-pointer focus-visible:ring-2 focus-visible:ring-brand";

export function MobileHeader({
  onTabChange,
  onManageAccount,
}: MobileHeaderProps) {
  const gameTick = useGameStore((s) => s.gameTick);
  const [tickFormat] = useTickFormat();
  const gameSpeed = useGameStore((s) => s.gameSpeed);
  // C-009: paused/togglePause removed — see BUG-086.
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

  const [cloudStatus, setCloudStatus] = useState<
    "idle" | "saving" | "loading" | "success" | "error"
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

  // Phase 5.5: debounce + reactive isSyncing guard. See DesktopHeader for
  // full rationale. Same pattern in both headers.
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
    setCloudStatus("loading");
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

  const weatherDef = WEATHER_DEFS[weather.current];
  const isSignedInAccount = Boolean(user) && !isGuest;

  return (
    <div className="flex lg:hidden flex-col gap-1">
      <h1 className="sr-only">IndustriaX</h1>

      {/* ── Row 1 (h-11): logo · stat pills · bell · menu ── */}
      <div className="flex items-center gap-1 h-11">
        <HeaderLogo
          mode="tap"
          compact
          buildingsCount={buildings.length}
          gameTick={gameTick}
          corporationPoints={prestigeState.corporationPoints}
          userName={userName}
        />

        <div className="flex items-center gap-1 min-w-0 flex-1 overflow-x-auto game-scrollbar">
          <div className="flex items-center gap-1 shrink-0">
            <HeaderInfoCard
              mode="tap"
              align="start"
              contentClassName="w-64 border-brand/30"
              content={
                <MoneyCardContent
                  money={money}
                  pendingPayout={pendingPayout}
                  incomePerMinute={incomePerMinute}
                  totalMoneyEarned={totalMoneyEarned}
                />
              }
            >
              <button
                type="button"
                aria-label={`Money $${formatNumber(money)}. Show financial overview`}
                className={PILL_TAP_TARGET}
              >
                <StatBadge
                  icon={<GameIcon ui="money" size={12} />}
                  value={
                    <>
                      <span className="text-muted-label">$</span>
                      {formatNumber(money)}
                    </>
                  }
                  variant="success"
                  valueSize="xs"
                  pulseClassName={moneyGlow ? "money-glow" : undefined}
                  className={`${MOBILE_PILL} font-bold`}
                />
              </button>
            </HeaderInfoCard>
            {pendingPayout > 0 && !payoutConfig.autoCollect && (
              <button
                type="button"
                onClick={collectPayout}
                className="min-h-11 shrink-0 inline-flex items-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                aria-label={`Collect pending payout: $${formatNumber(pendingPayout)}`}
                title="Tap to collect pending payout"
              >
                <span className="h-8 inline-flex items-center gap-0.5 bg-success/40 text-success text-[11px] font-mono tabular-nums px-1.5 rounded-md border border-success/30 motion-safe:animate-pulse">
                  <GameIcon ui="money" size={12} className="inline-flex" />$
                  {formatNumber(pendingPayout)}
                </span>
              </button>
            )}
          </div>

          <PowerEfficiencyCard
            mode="tap"
            factoryEfficiency={factoryEfficiency}
            health={factoryHealth}
            hasActiveBuildings={hasActiveBuildings}
            totalProduction={powerGrid.totalProduction}
            totalConsumption={powerGrid.totalConsumption}
            powerPercent={powerPercent}
          >
            <button
              type="button"
              aria-label={`Power ${formatNumber(powerGrid.totalProduction)} of ${formatNumber(powerGrid.totalConsumption)} MW. Show factory efficiency`}
              className={PILL_TAP_TARGET}
            >
              <StatBadge
                icon={<GameIcon ui="power" size={12} />}
                value={
                  <>
                    {formatNumber(powerGrid.totalProduction)}
                    <span className="text-muted-label">/</span>
                    {formatNumber(powerGrid.totalConsumption)}
                  </>
                }
                variant={powerVariant}
                valueSize="xs"
                pulseClassName={powerGrid.overload ? "warning-pulse" : undefined}
                className={`${MOBILE_PILL} relative`}
              >
                {!powerIdle && (
                  <PowerEfficiencyDot
                    health={factoryHealth}
                    hasActiveBuildings={hasActiveBuildings}
                  />
                )}
                <PowerProgressBar percent={powerPercent} />
              </StatBadge>
            </button>
          </PowerEfficiencyCard>

          <HeaderInfoCard
            mode="tap"
            contentClassName="w-64 border-research/30"
            content={
              <ResearchCardContent
                researchPoints={researchPoints}
                completedCount={completedResearch.length}
                totalCount={RESEARCH_TREE.length}
              />
            }
          >
            <button
              type="button"
              aria-label={`Research points ${formatNumber(researchPoints)}. Show details`}
              className={PILL_TAP_TARGET}
            >
              <StatBadge
                icon={<GameIcon ui="researchPoints" size={12} />}
                value={formatNumber(researchPoints)}
                variant="research"
                valueSize="xs"
                className={MOBILE_PILL}
              />
            </button>
          </HeaderInfoCard>

          <HeaderInfoCard
            mode="tap"
            align="end"
            contentClassName="w-64 border-premium/30"
            content={
              <CorporationCardContent
                corporationPoints={prestigeState.corporationPoints}
                totalPrestiges={prestigeState.totalPrestiges}
              />
            }
          >
            <button
              type="button"
              aria-label={`Corporation points ${prestigeState.corporationPoints}. Show details`}
              className={PILL_TAP_TARGET}
            >
              <StatBadge
                icon={<GameIcon ui="corporationPoints" size={12} />}
                value={prestigeState.corporationPoints}
                variant="premium"
                valueSize="xs"
                className={MOBILE_PILL}
              />
            </button>
          </HeaderInfoCard>
        </div>

        <ToolbarButton
          size="touch"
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
          badgeClassName={
            notifications[0]?.type === "error"
              ? "bg-danger"
              : notifications[0]?.type === "warning"
                ? "bg-domain"
                : "bg-brand"
          }
        />

        {/* ☰ / avatar sheet: account, status, time, config, cloud. */}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="h-11 w-11 min-h-11 min-w-11 shrink-0 p-0 flex items-center justify-center rounded-lg text-subtle hover:text-brand hover:bg-brand/10 motion-safe:transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
              aria-label={
                isSignedInAccount
                  ? `Account menu for ${userName}`
                  : "Open header menu"
              }
            >
              {isSignedInAccount ? (
                userAvatar ? (
                  <Image
                    src={userAvatar}
                    alt=""
                    width={24}
                    height={24}
                    className="rounded-full"
                  />
                ) : (
                  <span
                    className="w-6 h-6 rounded-full bg-linear-to-br from-brand to-success/80 flex items-center justify-center text-[11px] font-bold"
                    aria-hidden="true"
                  >
                    {userName.charAt(0).toUpperCase()}
                  </span>
                )
              ) : (
                <Menu className="w-5 h-5" aria-hidden="true" />
              )}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="w-64 bg-card border-brand/30"
          >
            <DropdownMenuLabel className="text-xs">
              <div className="text-brand font-bold truncate">
                {user ? userName : "Not signed in"}
              </div>
              <div className="text-[11px] text-subtle font-normal truncate">
                {authLoading
                  ? "Checking account…"
                  : isGuest
                    ? "Playing as Guest"
                    : user
                      ? (user.email ?? "Google account")
                      : "Sign in to enable cloud save"}
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />

            {authLoading ? (
              <DropdownMenuItem disabled className={MENU_ITEM}>
                <Loader2
                  className="w-3 h-3 mr-2 motion-safe:animate-spin"
                  aria-hidden="true"
                />
                Loading account…
              </DropdownMenuItem>
            ) : isGuest ? (
              <DropdownMenuItem
                onSelect={() => promptLogin("manual")}
                className={`${MENU_ITEM} text-brand`}
              >
                <LogIn className="w-3 h-3 mr-2" aria-hidden="true" /> Bind
                Account
              </DropdownMenuItem>
            ) : user ? (
              onManageAccount && (
                <DropdownMenuItem
                  onSelect={onManageAccount}
                  className={MENU_ITEM}
                >
                  <User className="w-3 h-3 mr-2" aria-hidden="true" /> Manage
                  Account
                </DropdownMenuItem>
              )
            ) : (
              <DropdownMenuItem
                onSelect={() => promptLogin("manual")}
                className={`${MENU_ITEM} text-brand`}
              >
                <LogIn className="w-3 h-3 mr-2" aria-hidden="true" /> Sign In
              </DropdownMenuItem>
            )}

            {user && (
              <>
                <DropdownMenuItem
                  onSelect={handleCloudSave}
                  className={MENU_ITEM}
                  disabled={cloudStatus === "saving" || isSyncing}
                >
                  <Cloud className="w-3 h-3 mr-2" aria-hidden="true" /> Save to
                  Cloud
                </DropdownMenuItem>
                {!isGuest && (
                  <DropdownMenuItem
                    onSelect={handleCloudLoad}
                    className={MENU_ITEM}
                    disabled={cloudStatus === "loading"}
                  >
                    <Download className="w-3 h-3 mr-2" aria-hidden="true" /> Load
                    from Cloud
                  </DropdownMenuItem>
                )}
              </>
            )}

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
              <OnlineCount compact />
            </div>
            <DropdownMenuLabel className="text-xs font-normal text-subtle font-mono tabular-nums">
              Time {formatByMode(gameTick, tickFormat)} · tick{" "}
              {gameTick.toLocaleString()} · {gameSpeed}x
            </DropdownMenuLabel>
            <DropdownMenuItem onSelect={reloadConfig} className={MENU_ITEM}>
              <RefreshCw className="w-3 h-3 mr-2" aria-hidden="true" /> Reload
              Config
            </DropdownMenuItem>

            {isSignedInAccount && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onSelect={signOut}
                  className={`${MENU_ITEM} text-danger focus:text-danger focus-visible:ring-danger`}
                >
                  <LogOut className="w-3 h-3 mr-2" aria-hidden="true" /> Sign
                  Out
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {/* ── Row 2 (h-11): speed · weather · events · save status ── */}
      <div className="flex items-center gap-1 h-11">
        <HeaderSpeedSelect<number>
          size="touch"
          options={SPEED_OPTIONS}
          value={gameSpeed}
          onChange={setGameSpeed}
        />

        <div className="flex-1 min-w-0 flex items-center justify-end gap-0.5 overflow-hidden">
          <HeaderInfoCard
            mode="tap"
            align="end"
            content={<WeatherCardContent weather={weather} />}
          >
            <button
              type="button"
              aria-label={`Weather: ${weatherDef?.name}${weather.remaining > 0 ? `, ${formatRemaining(weather.remaining)} remaining` : ""}. Show details`}
              className={`h-11 w-11 min-h-11 min-w-11 shrink-0 flex items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand ${
                weather.current === "clear" ? "text-subtle" : "text-brand"
              }`}
            >
              <GameIcon icon={weatherDef?.icon} size={18} className="inline-flex" />
            </button>
          </HeaderInfoCard>

          <GlobalMarketEventChip mode="tap" />
          {activeEvents.map((e) => (
            <ActiveEventChip key={e.id} event={e} mode="tap" />
          ))}
        </div>

        {/* Save status (P2-1): cloud button (signed in only, P2-3) + "Saved" flash. */}
        <div className="flex items-center shrink-0">
          <span
            role="status"
            aria-live="polite"
            className="text-xs text-success"
          >
            {showSavedFlash ? "Saved" : ""}
          </span>
          {user && (
            <ToolbarButton
              size="touch"
              icon={
                <CloudSaveIcon
                  state={cloudStatus === "loading" ? "saving" : cloudStatus}
                  sizeClassName="w-4 h-4"
                />
              }
              ariaLabel="Save to Cloud"
              onClick={handleCloudSave}
              disabled={cloudStatus === "saving" || isSyncing}
            />
          )}
        </div>
      </div>
    </div>
  );
}
