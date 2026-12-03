/**
 * PowerEfficiencyCard — Phase 5 of the UI design review, rewired by the
 * header UI fix plan (P1-4, P2-4, P2-6).
 *
 * The factory-efficiency detail card attached to the Power stat pill.
 * The pill itself is the trigger (passed as `children`): hover / focus
 * on desktop, tap on mobile (`mode="tap"`). The card shows the factory
 * health badge, efficiency percentage, production / consumption
 * balance, and capacity utilization.
 *
 * Health comes from `deriveFactoryHealth` (power overload + efficiency)
 * and is rendered with `FactoryStatusBadge`. With no active buildings
 * the card (and the pill dot) stay neutral instead of showing a false
 * "Critical" state.
 *
 *   <PowerEfficiencyCard
 *     factoryEfficiency={factoryEfficiency}
 *     health={factoryHealth}
 *     hasActiveBuildings={hasActiveBuildings}
 *     totalProduction={powerGrid.totalProduction}
 *     totalConsumption={powerGrid.totalConsumption}
 *     powerPercent={powerPercent}
 *   >
 *     <StatBadge … />
 *   </PowerEfficiencyCard>
 */
"use client";

import { type ReactNode } from "react";
import { formatNumber } from "@/lib/game/shared/utils/formatNumber";
import {
  FactoryStatusBadge,
  type FactoryHealthState,
} from "@/components/game/headers/parts/FactoryStatusBadge";
import {
  HeaderInfoCard,
  type HeaderInfoCardMode,
} from "@/components/game/headers/parts/HeaderInfoCard";

/** Tier cutoffs for the efficiency rating (0-1 scale). */
const EFFICIENCY_SUCCESS = 0.8;
const EFFICIENCY_WARNING = 0.5;

export type EfficiencyTier = "success" | "warning" | "danger";

export function tierFor(efficiency: number): EfficiencyTier {
  if (efficiency >= EFFICIENCY_SUCCESS) return "success";
  if (efficiency >= EFFICIENCY_WARNING) return "warning";
  return "danger";
}

export interface PowerEfficiencyCardProps {
  /** 0-1 normalized factory efficiency. */
  factoryEfficiency: number;
  /** Health state from `deriveFactoryHealth(overload, efficiency)`. */
  health: FactoryHealthState;
  /** True when at least one building is active. */
  hasActiveBuildings: boolean;
  /** Sum of power plant production, in MW. */
  totalProduction: number;
  /** Sum of building consumption, in MW. */
  totalConsumption: number;
  /** Total capacity utilization, 0-100. */
  powerPercent: number;
  /** "hover" (desktop) or "tap" (mobile). */
  mode?: HeaderInfoCardMode;
  /** The Power pill (trigger). */
  children: ReactNode;
}

const TIER_HEADER_BG: Record<EfficiencyTier, string> = {
  success: "bg-success/20",
  warning: "bg-warning/20",
  danger: "bg-danger/20",
};

const TIER_TEXT: Record<EfficiencyTier, string> = {
  success: "text-success",
  warning: "text-warning",
  danger: "text-danger",
};

const TIER_STATUS_LABEL: Record<EfficiencyTier, string> = {
  success: "Running smoothly",
  warning: "Needs attention",
  danger: "Critical",
};

const HEALTH_DOT: Record<FactoryHealthState, string> = {
  operational: "bg-success",
  watch: "bg-warning",
  critical: "bg-danger",
};

export interface PowerEfficiencyDotProps {
  health: FactoryHealthState;
  hasActiveBuildings: boolean;
}

/**
 * Small health dot inside the Power pill. Decorative (`aria-hidden`):
 * the pill's accessible name carries the health label. Neutral and
 * static when no building is active.
 */
export function PowerEfficiencyDot({
  health,
  hasActiveBuildings,
}: PowerEfficiencyDotProps) {
  return (
    <span
      aria-hidden="true"
      className={`inline-block w-2 h-2 shrink-0 rounded-full ${
        hasActiveBuildings
          ? `${HEALTH_DOT[health]} motion-safe:animate-pulse`
          : "bg-subtle/50"
      }`}
    />
  );
}

export function PowerEfficiencyCard({
  factoryEfficiency,
  health,
  hasActiveBuildings,
  totalProduction,
  totalConsumption,
  powerPercent,
  mode = "hover",
  children,
}: PowerEfficiencyCardProps) {
  const tier = tierFor(factoryEfficiency);
  const efficiencyPct = (factoryEfficiency * 100).toFixed(0);

  const content = (
    <>
      <div
        className={`flex items-center justify-between gap-2 px-3 py-2 border-b border-brand/20 ${
          hasActiveBuildings ? TIER_HEADER_BG[tier] : "bg-subtle/10"
        }`}
      >
        <p
          className={`text-xs font-bold ${hasActiveBuildings ? TIER_TEXT[tier] : "text-subtle"}`}
        >
          Factory Efficiency: {hasActiveBuildings ? `${efficiencyPct}%` : "—"}
        </p>
        {hasActiveBuildings && <FactoryStatusBadge state={health} />}
      </div>
      <div className="px-3 py-2 space-y-1.5">
        <div className="flex justify-between text-xs">
          <span className="text-subtle">Status</span>
          <span className="font-mono text-subtle">
            {hasActiveBuildings ? TIER_STATUS_LABEL[tier] : "No active buildings"}
          </span>
        </div>
        <div className="flex justify-between text-xs">
          <span className="text-subtle">Production</span>
          <span className="text-success font-mono tabular-nums">
            {formatNumber(totalProduction)} MW
          </span>
        </div>
        <div className="flex justify-between text-xs">
          <span className="text-subtle">Consumption</span>
          <span className="text-warning font-mono tabular-nums">
            {formatNumber(totalConsumption)} MW
          </span>
        </div>
        <div className="flex justify-between text-xs">
          <span className="text-subtle">Capacity</span>
          <span className="text-brand font-mono tabular-nums">
            {powerPercent.toFixed(0)}%
          </span>
        </div>
      </div>
    </>
  );

  return (
    <HeaderInfoCard
      mode={mode}
      openDelay={150}
      contentClassName="w-72 border-brand/30"
      content={content}
    >
      {children}
    </HeaderInfoCard>
  );
}
