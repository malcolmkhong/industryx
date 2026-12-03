// Global Resource Monitor Panel — Real-time resource intelligence & navigation control
"use client";

import {
  useState,
  useMemo,
  useCallback,
  useRef,
  useEffect,
  useDeferredValue,
} from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  Search,
  AlertTriangle,
  TrendingUp,
  TrendingDown,
  Zap,
  Link2,
  Navigation,
  ChevronUp,
  ChevronDown,
  Filter,
  Package,
  BarChart3,
  Database,
  AlertCircle,
  Wallet,
  FlaskConical,
  Building2,
  GitBranch,
  X,
  Minus,
} from "lucide-react";
import {
  useGameStore,
  formatNumber,
  hasUnlimitedStorage,
} from "@/lib/game/state/store";
import { useShallow } from "zustand/react/shallow";
import { BUILDING_DEFS, RESOURCE_META } from "@/lib/game/config/configCache";
import { useConfigVersion } from "@/components/providers/GameConfigProvider";
import type { ResourceType, GameTab } from "@/lib/game/shared/types/types";
import { PanelStatCard } from "@/components/game/shared/PanelStatCard";
import { GameIcon } from "@/components/icons";
import { TIER_INFO } from "@/lib/game/progression/tiers";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import ResourceFlowDiagram from "./ResourceFlowDiagram";

// ─── Tier Badge Colors ────────────────────────────────────────────────────────
// Tier colors derived from central TIER_INFO module.
// bg/text/border fields sourced from tailwindColor key.
const TIER_COLORS: Record<
  number,
  { bg: string; text: string; border: string }
> = Object.fromEntries(
  TIER_INFO.map((info, tier) => [
    tier,
    {
      bg: `${info.tailwindColor === "gray" ? "bg-warning" : info.tailwindBg.replace("/20", "/30")}`,
      text:
        info.tailwindColor === "gray"
          ? "text-warning"
          : `text-${info.tailwindColor}`,
      border: `border-${info.tailwindColor}`,
    },
  ]),
) as Record<number, { bg: string; text: string; border: string }>;

// ─── Resource Status ──────────────────────────────────────────────────────────
type ResourceStatus = "critical" | "declining" | "stable" | "idle";

interface ResourceRowData {
  resource: ResourceType;
  name: string;
  icon: string;
  tier: number;
  amount: number;
  capacity: number;
  productionRate: number;
  consumptionRate: number;
  netRate: number;
  status: ResourceStatus;
  isBottleneck: boolean;
  fillPct: number;
}

// ─── Sort Type ────────────────────────────────────────────────────────────────
type SortKey =
  | "name"
  | "tier"
  | "amount"
  | "productionRate"
  | "consumptionRate"
  | "netRate"
  | "status";
type SortDir = "asc" | "desc";

const STATUS_ORDER: Record<ResourceStatus, number> = {
  critical: 0,
  declining: 1,
  stable: 2,
  idle: 3,
};

const STATUS_LABELS: Record<
  ResourceStatus,
  { label: string; color: string; bg: string }
> = {
  critical: { label: "Critical", color: "text-danger", bg: "bg-danger/30" },
  declining: { label: "Declining", color: "text-domain", bg: "bg-domain/30" },
  stable: { label: "Stable", color: "text-success", bg: "bg-success/30" },
  idle: { label: "Idle", color: "text-muted-label", bg: "bg-muted-label/50" },
};

// ─── Producers/Consumers lookup (precomputed) ─────────────────────────────────
function buildDependencyMaps() {
  const producers: Record<string, { type: string; name: string }[]> = {};
  const consumers: Record<string, { type: string; name: string }[]> = {};

  for (const [bType, bDef] of Object.entries(BUILDING_DEFS)) {
    // Buildings that produce this resource
    if (bDef.outputs) {
      for (const out of bDef.outputs) {
        if (out.resource === "money") continue;
        const res = out.resource as string;
        if (!producers[res]) producers[res] = [];
        producers[res].push({ type: bType, name: bDef.name });
      }
    }
    // Buildings that consume this resource
    if (bDef.inputs) {
      for (const inp of bDef.inputs) {
        if (inp.resource === "money") continue;
        const res = inp.resource as string;
        if (!consumers[res]) consumers[res] = [];
        consumers[res].push({ type: bType, name: bDef.name });
      }
    }
  }

  return { producers, consumers };
}

const { producers: PRODUCER_MAP, consumers: CONSUMER_MAP } =
  buildDependencyMaps();

// ─── Custom Hook: useResourceHover ────────────────────────────────────────────
interface HoverState {
  resource: ResourceType | null;
  overlayLeft: number;
  overlayTop: number;
}

function useResourceHover(
  getContainerRect: () => DOMRect | undefined,
  showDelay = 200,
  hideDelay = 300,
) {
  const [hover, setHover] = useState<HoverState>({
    resource: null,
    overlayLeft: 0,
    overlayTop: 0,
  });
  const showTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelHide = useCallback(() => {
    if (hideTimer.current) {
      clearTimeout(hideTimer.current);
      hideTimer.current = null;
    }
  }, []);

  const onEnter = useCallback(
    (resource: ResourceType, e: React.MouseEvent) => {
      if (hideTimer.current) {
        clearTimeout(hideTimer.current);
        hideTimer.current = null;
      }
      const rowRect = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const containerRect = getContainerRect();
      const overlayWidth = 288; // w-72
      const overlayHeight = 350;

      // Center horizontally on the resource table container
      let left = containerRect
        ? containerRect.left + containerRect.width / 2 - overlayWidth / 2
        : rowRect.right + 12;
      left = Math.max(8, Math.min(left, window.innerWidth - overlayWidth - 8));

      // Align vertically with the hovered row
      let top = rowRect.top;
      top = Math.max(8, Math.min(top, window.innerHeight - overlayHeight - 8));

      showTimer.current = setTimeout(() => {
        setHover({ resource, overlayLeft: left, overlayTop: top });
      }, showDelay);
    },
    [showDelay, getContainerRect],
  );

  const onLeave = useCallback(() => {
    if (showTimer.current) {
      clearTimeout(showTimer.current);
      showTimer.current = null;
    }
    hideTimer.current = setTimeout(() => {
      setHover({ resource: null, overlayLeft: 0, overlayTop: 0 });
    }, hideDelay);
  }, [hideDelay]);

  return { hover, onEnter, onLeave, cancelHide };
}

// ─── Custom Hook: useResourceHighlight ────────────────────────────────────────
function useResourceHighlight() {
  const highlightAndNavigate = useCallback((_tab: GameTab) => {
    const mainEl = document.querySelector("main");
    if (mainEl) {
      mainEl.classList.add("resource-focus-highlight");
      setTimeout(() => {
        mainEl.classList.remove("resource-focus-highlight");
      }, 3000);
    }
  }, []);

  return { highlightAndNavigate };
}

// ─── Determine navigation target for a resource ──────────────────────────────
function getNavTargetForResource(resource: ResourceType): GameTab {
  const meta = RESOURCE_META[resource];
  if (!meta) return "resources";

  // T0 raw → resources (Extraction tab)
  if (meta.tier === 0) return "resources";
  // T1-T4 → factories
  return "factories";
}

// ─── Main Component ───────────────────────────────────────────────────────────
export default function GlobalResourceMonitorPanel() {
  useConfigVersion();
  const store = useGameStore(
    useShallow((s) => ({
      buildings: s.buildings,
      megaProjects: s.megaProjects,
      money: s.money,
      prestigeState: s.prestigeState,
      productionSnapshot: s.productionSnapshot,
      researchPoints: s.researchPoints,
      resourceCapacity: s.resourceCapacity,
      resources: s.resources,
      setActiveTab: s.setActiveTab,
      upgradeBuilding: s.upgradeBuilding,
    })),
  );

  // Filters & sorting state
  const [tierFilter, setTierFilter] = useState<number | "all">("all");
  const [searchQuery, setSearchQuery] = useState("");
  const deferredSearch = useDeferredValue(searchQuery);
  const [criticalOnly, setCriticalOnly] = useState(false);
  const [sortKey, setSortKey] = useState<SortKey>("status");
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [toast, setToast] = useState<{ message: string; id: number } | null>(
    null,
  );

  // Reset all filters (search + tier + critical + sort back to status)
  const hasActiveFilter =
    searchQuery.trim() !== "" ||
    tierFilter !== "all" ||
    criticalOnly ||
    sortKey !== "status" ||
    sortDir !== "asc";

  const resetFilters = useCallback(() => {
    setSearchQuery("");
    setTierFilter("all");
    setCriticalOnly(false);
    setSortKey("status");
    setSortDir("asc");
  }, []);

  // Hover state
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const getContainerRect = useCallback(
    () => tableContainerRef.current?.getBoundingClientRect(),
    [],
  );
  const { hover, onEnter, onLeave, cancelHide } =
    useResourceHover(getContainerRect);
  const { highlightAndNavigate } = useResourceHighlight();

  // Toast auto-dismiss
  const toastIdRef = useRef(0);
  useEffect(() => {
    if (toast) {
      const t = setTimeout(() => setToast(null), 2500);
      return () => clearTimeout(t);
    }
    return undefined;
  }, [toast]);

  // ─── Compute resource rows ──────────────────────────────────────────────
  const allResources = useMemo<ResourceRowData[]>(() => {
    const unlimited = hasUnlimitedStorage(store.megaProjects);
    return (Object.keys(RESOURCE_META) as ResourceType[])
      .filter((res) => RESOURCE_META[res] != null) // guard against null/undefined meta
      .map((res) => {
        const meta = RESOURCE_META[res];
        const amount = store.resources[res] ?? 0;
        const capacity = unlimited
          ? Infinity
          : (store.resourceCapacity[res] ?? 50);
        const prodRate = store.productionSnapshot.production[res] ?? 0;
        const consRate = store.productionSnapshot.consumption[res] ?? 0;
        const netRate = prodRate - consRate;
        const fillPct = capacity === Infinity ? 0 : (amount / capacity) * 100;

        // Status determination
        const lowStock = capacity !== Infinity && amount < capacity * 0.2;
        const isBottleneck = consRate > prodRate && prodRate > 0;

        let status: ResourceStatus;
        if (netRate < 0 && lowStock) {
          status = "critical";
        } else if (netRate < 0) {
          status = "declining";
        } else if (prodRate > 0 || consRate > 0) {
          status = "stable";
        } else {
          status = "idle";
        }

        return {
          resource: res,
          name: meta.name,
          icon: meta.icon,
          tier: meta.tier,
          amount,
          capacity,
          productionRate: prodRate,
          consumptionRate: consRate,
          netRate,
          status,
          isBottleneck,
          fillPct,
        };
      });
  }, [
    store.resources,
    store.resourceCapacity,
    store.productionSnapshot.production,
    store.productionSnapshot.consumption,
    store.megaProjects,
  ]);

  // ─── Filter & sort ──────────────────────────────────────────────────────
  const filteredResources = useMemo(() => {
    let rows = allResources;

    // Tier filter
    if (tierFilter !== "all") {
      rows = rows.filter((r) => r.tier === tierFilter);
    }

    // Critical only
    if (criticalOnly) {
      rows = rows.filter(
        (r) => r.status === "critical" || r.status === "declining",
      );
    }

    // Search (uses deferred value to avoid blocking render on each keystroke)
    if (deferredSearch.trim()) {
      const q = deferredSearch.trim().toLowerCase();
      rows = rows.filter(
        (r) =>
          r.name.toLowerCase().includes(q) ||
          r.resource.toLowerCase().includes(q),
      );
    }

    // Sort
    rows = [...rows].sort((a, b) => {
      let cmp = 0;
      switch (sortKey) {
        case "name":
          cmp = a.name.localeCompare(b.name);
          break;
        case "tier":
          cmp = a.tier - b.tier;
          break;
        case "amount":
          cmp = a.amount - b.amount;
          break;
        case "productionRate":
          cmp = a.productionRate - b.productionRate;
          break;
        case "consumptionRate":
          cmp = a.consumptionRate - b.consumptionRate;
          break;
        case "netRate":
          cmp = a.netRate - b.netRate;
          break;
        case "status":
          cmp = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
          break;
      }
      return sortDir === "asc" ? cmp : -cmp;
    });

    return rows;
  }, [
    allResources,
    tierFilter,
    deferredSearch,
    criticalOnly,
    sortKey,
    sortDir,
  ]);

  // ─── Overview stats ─────────────────────────────────────────────────────
  const totalNonZero = useMemo(
    () => allResources.filter((r) => r.amount > 0).length,
    [allResources],
  );
  const netProduction = useMemo(
    () =>
      allResources
        .filter((r) => r.netRate > 0)
        .reduce((s, r) => s + r.netRate, 0),
    [allResources],
  );
  const criticalCount = useMemo(
    () => allResources.filter((r) => r.status === "critical").length,
    [allResources],
  );
  const avgUtilization = useMemo(() => {
    const withCap = allResources.filter((r) => r.capacity !== Infinity);
    if (withCap.length === 0) return 100;
    return withCap.reduce((s, r) => s + r.fillPct, 0) / withCap.length;
  }, [allResources]);

  const mostConstrained = useMemo(() => {
    const withConsumption = allResources.filter((r) => r.consumptionRate > 0);
    if (withConsumption.length === 0) return null;
    return withConsumption.reduce((worst, r) =>
      r.netRate < worst.netRate ? r : worst,
    );
  }, [allResources]);

  // ─── Summary totals ─────────────────────────────────────────────────────
  const totalProduction = useMemo(
    () => allResources.reduce((s, r) => s + r.productionRate, 0),
    [allResources],
  );
  const totalConsumption = useMemo(
    () => allResources.reduce((s, r) => s + r.consumptionRate, 0),
    [allResources],
  );
  const totalNet = totalProduction - totalConsumption;

  // ─── Sort handler ───────────────────────────────────────────────────────
  const handleSort = useCallback((key: SortKey) => {
    setSortKey((prev) => {
      if (prev === key) {
        setSortDir((d) => (d === "asc" ? "desc" : "asc"));
        return prev;
      }
      setSortDir("asc");
      return key;
    });
  }, []);

  // ─── Quick upgrade ──────────────────────────────────────────────────────
  const handleQuickUpgrade = useCallback(
    (resource: ResourceType) => {
      const row = allResources.find((r) => r.resource === resource);
      if (
        !row ||
        (row.status !== "critical" &&
          row.status !== "declining" &&
          row.netRate >= 0)
      )
        return;

      // Find buildings that produce this resource
      const producerTypes = PRODUCER_MAP[resource] ?? [];
      if (producerTypes.length === 0) return;

      // Find the lowest-level one from placed buildings
      let bestBuilding: { id: string; name: string; level: number } | null =
        null;
      for (const pt of producerTypes) {
        const matching = store.buildings.filter((b) => b.type === pt.type);
        for (const b of matching) {
          if (!bestBuilding || b.level < bestBuilding.level) {
            const def = BUILDING_DEFS[b.type];
            bestBuilding = {
              id: b.id,
              name: def?.name ?? pt.name,
              level: b.level,
            };
          }
        }
      }

      if (bestBuilding) {
        store.upgradeBuilding(bestBuilding.id);
        toastIdRef.current += 1;
        setToast({
          message: `Upgraded ${bestBuilding.name} to Lv.${bestBuilding.level + 1}`,
          id: toastIdRef.current,
        });
      }
    },
    [store, allResources],
  );

  // ─── Quick navigate ─────────────────────────────────────────────────────
  const handleNavigate = useCallback(
    (resource: ResourceType) => {
      const targetTab = getNavTargetForResource(resource);
      store.setActiveTab(targetTab);
      highlightAndNavigate(targetTab);
    },
    [store, highlightAndNavigate],
  );

  // ─── View chain (navigate to dashboard) ─────────────────────────────────
  const handleViewChain = useCallback(() => {
    store.setActiveTab("dashboard");
    highlightAndNavigate("dashboard");
  }, [store, highlightAndNavigate]);

  // ─── Hovered resource data ──────────────────────────────────────────────
  const hoveredRow = useMemo(() => {
    if (!hover.resource) return null;
    return allResources.find((r) => r.resource === hover.resource) ?? null;
  }, [hover.resource, allResources]);

  // ─── Tier filter tabs ───────────────────────────────────────────────────
  const tierTabs: { value: number | "all"; label: string }[] = [
    { value: "all", label: "All" },
    { value: 0, label: "T0" },
    { value: 1, label: "T1" },
    { value: 2, label: "T2" },
    { value: 3, label: "T3" },
    { value: 4, label: "T4" },
    { value: 5, label: "T5" },
  ];

  return (
    <div className="space-y-4">
      {/* ─── HEADER ──────────────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-xl font-bold text-brand flex items-center gap-2">
            <Activity className="w-5 h-5" />
            Global Resource Monitor
          </h2>
          <p className="text-xs text-muted-label mt-0.5">
            Real-time resource intelligence & navigation control
          </p>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[10px] px-2 py-0.5 rounded-full bg-brand/30 border border-brand/40 text-brand">
            {allResources.length} Resources
          </span>
          {criticalCount > 0 && (
            <span className="text-[10px] px-2 py-0.5 rounded-full bg-danger/30 border border-danger/40 text-danger animate-pulse">
              {criticalCount} Critical
            </span>
          )}
        </div>
      </div>

      {/* ─── OVERVIEW STATS ROW ──────────────────────────────────────────── */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <PanelStatCard
          icon={<Database className="w-4 h-4" />}
          label="Total Resources"
          value={String(totalNonZero)}
          subtext={`of ${allResources.length} types`}
          color="teal"
        />
        <PanelStatCard
          icon={<TrendingUp className="w-4 h-4" />}
          label="Net Production"
          value={formatNumber(netProduction)}
          subtext="positive net rate"
          color="green"
          trend={
            netProduction > 0 ? "up" : netProduction < 0 ? "down" : undefined
          }
        />
        <PanelStatCard
          icon={<AlertTriangle className="w-4 h-4" />}
          label="Critical Alerts"
          value={String(criticalCount)}
          subtext={criticalCount > 0 ? "needs attention" : "all clear"}
          color={criticalCount > 0 ? "red" : "green"}
          trend={criticalCount > 0 ? "down" : undefined}
        />
        <PanelStatCard
          icon={<Package className="w-4 h-4" />}
          label="Storage Util."
          value={`${avgUtilization.toFixed(1)}%`}
          subtext="avg fill across all"
          color={
            avgUtilization > 90 ? "red" : avgUtilization > 70 ? "orange" : "sky"
          }
        />
        <PanelStatCard
          icon={<GitBranch className="w-4 h-4" />}
          label="Most Constrained"
          value={
            mostConstrained ? (
              mostConstrained.name
            ) : (
              <span className="text-muted-label text-xs">—</span>
            )
          }
          subtext={
            mostConstrained
              ? `${mostConstrained.netRate > 0 ? "+" : ""}${formatNumber(mostConstrained.netRate)}/s net`
              : "no active consumers"
          }
          color={
            mostConstrained && mostConstrained.netRate < 0 ? "orange" : "teal"
          }
          trend={
            mostConstrained && mostConstrained.netRate < 0 ? "down" : undefined
          }
        />
      </div>

      {/* ─── SUMMARY BAR ─────────────────────────────────────────────────── */}
      <div className="flex flex-wrap items-center gap-3 px-3 py-2 bg-industrial-card rounded-lg border border-muted-label/30">
        <div className="flex items-center gap-1.5 text-xs">
          <TrendingUp className="w-3.5 h-3.5 text-success" />
          <span className="text-subtle">Total Prod:</span>
          <span className="text-success font-mono font-bold">
            {formatNumber(totalProduction)}/s
          </span>
        </div>
        <div className="w-px h-4 bg-muted-label" />
        <div className="flex items-center gap-1.5 text-xs">
          <TrendingDown className="w-3.5 h-3.5 text-danger" />
          <span className="text-subtle">Total Cons:</span>
          <span className="text-danger font-mono font-bold">
            {formatNumber(totalConsumption)}/s
          </span>
        </div>
        <div className="w-px h-4 bg-muted-label" />
        <div className="flex items-center gap-1.5 text-xs">
          <BarChart3 className="w-3.5 h-3.5 text-brand" />
          <span className="text-subtle">Net:</span>
          <span
            className={`inline-flex items-center gap-0.5 font-mono font-bold ${totalNet >= 0 ? "text-success" : "text-danger"}`}
          >
            {totalNet >= 0 ? (
              <TrendingUp className="w-3 h-3" />
            ) : (
              <TrendingDown className="w-3 h-3" />
            )}
            {formatNumber(Math.abs(totalNet))}/s
          </span>
        </div>
      </div>

      {/* ─── CURRENCY TABLE ────────────────────────────────────────────── */}
      <div className="bg-industrial-card rounded-xl border border-muted-label/30 overflow-hidden">
        {/* Currency table header */}
        <div className="grid grid-cols-[1.5rem_1fr_5rem_4rem_4rem_4rem] sm:grid-cols-[1.5rem_1fr_6rem_5rem_5rem_5rem] items-center gap-1 px-3 py-2 bg-[#0d1220] border-b border-muted-label/30 text-[10px] text-muted-label uppercase tracking-wider select-none">
          <div />
          <div>Currency</div>
          <div>Balance</div>
          <div>Income</div>
          <div>Expense</div>
          <div>Net</div>
        </div>

        {/* Currency rows */}
        {(() => {
          const snapshot = store.productionSnapshot;
          const currencyRows = [
            {
              icon: <Wallet className="w-3.5 h-3.5 text-warning" />,
              name: "Money",
              balance: store.money,
              income: snapshot.moneyIncomeRate,
              expense: snapshot.moneyExpenseRate,
              net: snapshot.moneyIncomeRate - snapshot.moneyExpenseRate,
              balanceColor: "text-warning",
            },
            {
              icon: <FlaskConical className="w-3.5 h-3.5 text-brand" />,
              name: "Research Points",
              balance: store.researchPoints,
              income: snapshot.rpIncomeRate,
              expense: snapshot.rpExpenseRate,
              net: snapshot.rpIncomeRate - snapshot.rpExpenseRate,
              balanceColor: "text-brand",
            },
            {
              icon: <Building2 className="w-3.5 h-3.5 text-research" />,
              name: "Corp Points",
              balance: store.prestigeState.corporationPoints,
              income: snapshot.cpIncomeRate,
              expense: snapshot.cpExpenseRate,
              net: snapshot.cpIncomeRate - snapshot.cpExpenseRate,
              balanceColor: "text-research",
            },
          ];

          return currencyRows.map((row) => (
            <div
              key={row.name}
              className="grid grid-cols-[1.5rem_1fr_5rem_4rem_4rem_4rem] sm:grid-cols-[1.5rem_1fr_6rem_5rem_5rem_5rem] items-center gap-1 px-3 py-2 border-b border-muted-label/50 transition-colors hover:bg-brand/10 cursor-default"
            >
              {/* Icon */}
              <div className="flex items-center justify-center">{row.icon}</div>

              {/* Name */}
              <div className="text-xs text-subtle font-medium truncate">
                {row.name}
              </div>

              {/* Balance */}
              <div
                className={`text-[11px] font-mono font-bold ${row.balanceColor}`}
              >
                {row.name === "Money"
                  ? `$${formatNumber(row.balance)}`
                  : formatNumber(row.balance)}
              </div>

              {/* Income */}
              <div
                className={`text-[10px] font-mono ${row.income > 0 ? "text-success" : "text-muted-label"}`}
              >
                {row.income > 0 ? `+${formatNumber(row.income)}` : "0"}
              </div>

              {/* Expense */}
              <div
                className={`text-[10px] font-mono ${row.expense > 0 ? "text-danger" : "text-muted-label"}`}
              >
                {row.expense > 0 ? `-${formatNumber(row.expense)}` : "0"}
              </div>

              {/* Net */}
              <div
                className={`inline-flex items-center gap-0.5 text-[10px] font-mono font-bold ${
                  row.net > 0
                    ? "text-success"
                    : row.net < 0
                      ? "text-danger"
                      : "text-muted-label"
                }`}
              >
                {row.net > 0 ? (
                  <TrendingUp className="w-2.5 h-2.5" />
                ) : row.net < 0 ? (
                  <TrendingDown className="w-2.5 h-2.5" />
                ) : (
                  <Minus className="w-2.5 h-2.5" />
                )}
                {row.net !== 0 ? formatNumber(Math.abs(row.net)) : ""}
              </div>
            </div>
          ));
        })()}
      </div>

      {/* ─── FILTERS & SEARCH ────────────────────────────────────────────── */}
      <div className="flex flex-col sm:flex-row gap-2 items-start sm:items-center">
        {/* Search */}
        <div className="relative flex-1 w-full sm:max-w-xs">
          <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-label" />
          <input
            type="text"
            aria-label="Search resources"
            placeholder="Search resources..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full h-8 pl-8 pr-8 bg-background border border-muted-label/30 rounded-lg text-xs text-subtle placeholder:text-muted-label focus:outline-none focus:border-brand/50 focus:ring-1 focus:ring-success/20 transition-colors"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery("")}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-label hover:text-subtle text-xs"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Tier filter tabs */}
        <div className="flex items-center gap-1 flex-wrap">
          {tierTabs.map((tab) => (
            <Button
              key={String(tab.value)}
              onClick={() => setTierFilter(tab.value)}
              size="sm"
              variant="outline"
              className={`h-7 px-2.5 text-[10px] rounded-md ${
                tierFilter === tab.value
                  ? "border-brand/50 text-brand bg-brand/20 hover:bg-brand/30"
                  : "border-muted-label/30 text-muted-label bg-transparent hover:text-subtle"
              }`}
              aria-pressed={tierFilter === tab.value}
            >
              {tab.label}
            </Button>
          ))}
        </div>

        {/* Critical Only toggle — shows live count */}
        <Button
          onClick={() => setCriticalOnly((v) => !v)}
          size="sm"
          variant="outline"
          className={`h-7 px-2.5 text-[10px] gap-1 rounded-md ${
            criticalOnly
              ? "border-danger/50 text-danger bg-danger/10 hover:bg-danger/20"
              : "border-muted-label/30 text-muted-label bg-transparent hover:text-subtle"
          }`}
          aria-pressed={criticalOnly}
        >
          <AlertCircle className="w-3 h-3" />
          Critical Only{criticalCount > 0 ? ` (${criticalCount})` : ""}
        </Button>

        {/* Reset filters — only visible when filters active */}
        {hasActiveFilter && (
          <Button
            onClick={resetFilters}
            size="sm"
            variant="outline"
            aria-label="Reset all filters"
            className="h-7 px-2 text-[10px] gap-1 rounded-md border-warning/40 text-warning bg-warning/10 hover:bg-warning/20"
          >
            <X className="w-3 h-3" />
            Reset
          </Button>
        )}
      </div>

      {/* ─── RESOURCE INTELLIGENCE TABLE ─────────────────────────────────── */}
      <div
        ref={tableContainerRef}
        className="bg-industrial-card rounded-xl border border-muted-label/30 overflow-hidden"
      >
        {/* Table header */}
        <div className="grid grid-cols-[2.5rem_1fr_3rem_5rem_4rem_4rem_4rem_4.5rem_1.5rem] sm:grid-cols-[2.5rem_1fr_3.5rem_6rem_5rem_5rem_5rem_5.5rem_1.5rem] items-center gap-1 px-3 py-2 bg-[#0d1220] border-b border-muted-label/30 text-[10px] text-muted-label uppercase tracking-wider select-none">
          <div />
          <button
            onClick={() => handleSort("name")}
            className={`flex items-center gap-1 hover:text-subtle transition-colors text-left ${
              sortKey === "name" ? "text-brand font-semibold" : ""
            }`}
            aria-label="Sort by name"
          >
            Resource{" "}
            {sortKey === "name" &&
              (sortDir === "asc" ? (
                <ChevronUp className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              ))}
          </button>
          <button
            onClick={() => handleSort("tier")}
            className={`flex items-center gap-1 hover:text-subtle transition-colors ${
              sortKey === "tier" ? "text-brand font-semibold" : ""
            }`}
            aria-label="Sort by tier"
          >
            Tier{" "}
            {sortKey === "tier" &&
              (sortDir === "asc" ? (
                <ChevronUp className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              ))}
          </button>
          <button
            onClick={() => handleSort("amount")}
            className={`flex items-center gap-1 hover:text-subtle transition-colors ${
              sortKey === "amount" ? "text-brand font-semibold" : ""
            }`}
            aria-label="Sort by amount"
          >
            Amount{" "}
            {sortKey === "amount" &&
              (sortDir === "asc" ? (
                <ChevronUp className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              ))}
          </button>
          <button
            onClick={() => handleSort("productionRate")}
            className={`flex items-center gap-1 hover:text-subtle transition-colors ${
              sortKey === "productionRate" ? "text-brand font-semibold" : ""
            }`}
            aria-label="Sort by production rate"
          >
            Prod{" "}
            {sortKey === "productionRate" &&
              (sortDir === "asc" ? (
                <ChevronUp className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              ))}
          </button>
          <button
            onClick={() => handleSort("consumptionRate")}
            className={`flex items-center gap-1 hover:text-subtle transition-colors ${
              sortKey === "consumptionRate" ? "text-brand font-semibold" : ""
            }`}
            aria-label="Sort by consumption rate"
          >
            Cons{" "}
            {sortKey === "consumptionRate" &&
              (sortDir === "asc" ? (
                <ChevronUp className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              ))}
          </button>
          <button
            onClick={() => handleSort("netRate")}
            className={`flex items-center gap-1 hover:text-subtle transition-colors ${
              sortKey === "netRate" ? "text-brand font-semibold" : ""
            }`}
            aria-label="Sort by net rate"
          >
            Net{" "}
            {sortKey === "netRate" &&
              (sortDir === "asc" ? (
                <ChevronUp className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              ))}
          </button>
          <button
            onClick={() => handleSort("status")}
            className={`flex items-center gap-1 hover:text-subtle transition-colors ${
              sortKey === "status" ? "text-brand font-semibold" : ""
            }`}
            aria-label="Sort by status"
          >
            Status{" "}
            {sortKey === "status" &&
              (sortDir === "asc" ? (
                <ChevronUp className="w-3 h-3" />
              ) : (
                <ChevronDown className="w-3 h-3" />
              ))}
          </button>
          <div />
        </div>

        {/* Table body */}
        <div className="max-h-150 overflow-y-auto game-scrollbar">
          {filteredResources.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-muted-label">
              <Filter className="w-8 h-8 mb-2 opacity-40" />
              <p className="text-sm">No resources match your filters</p>
            </div>
          ) : (
            filteredResources.map((row) => {
              const tc = TIER_COLORS[row.tier] ?? TIER_COLORS[0];
              const st = STATUS_LABELS[row.status];
              const isCriticalBg = row.status === "critical";

              return (
                <div
                  key={row.resource}
                  role="button"
                  tabIndex={0}
                  aria-label={`Show details for ${row.name}`}
                  className={`grid grid-cols-[2.5rem_1fr_3rem_5rem_4rem_4rem_4rem_4.5rem_1.5rem] sm:grid-cols-[2.5rem_1fr_3.5rem_6rem_5rem_5rem_5rem_5.5rem_1.5rem] items-center gap-1 px-3 py-1.5 border-b border-muted-label/50 transition-colors hover:bg-brand/10 focus:bg-brand/10 focus:outline-none focus-visible:ring-1 focus-visible:ring-brand/60 cursor-default ${
                    isCriticalBg ? "bg-danger/10" : ""
                  }`}
                  onMouseEnter={(e) => onEnter(row.resource, e)}
                  onMouseLeave={onLeave}
                  onFocus={(e) =>
                    onEnter(row.resource, e as unknown as React.MouseEvent)
                  }
                  onBlur={onLeave}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      onEnter(
                        row.resource,
                        e.currentTarget as unknown as HTMLElement as unknown as React.MouseEvent,
                      );
                    } else if (e.key === "Escape") {
                      onLeave();
                    }
                  }}
                >
                  {/* Emoji */}
                  <div className="text-sm">
                    <GameIcon
                      icon={row.icon}
                      size={14}
                      className="inline-flex"
                    />
                  </div>

                  {/* Name */}
                  <div className="text-xs text-subtle truncate font-medium">
                    {row.name}
                  </div>

                  {/* Tier badge */}
                  <div>
                    <Badge
                      variant="outline"
                      className={`text-[9px] ${tc.bg} ${tc.text} ${tc.border}`}
                    >
                      T{row.tier}
                    </Badge>
                  </div>

                  {/* Amount / Capacity with mini progress */}
                  <div className="flex flex-col gap-0.5">
                    <span className="text-[10px] font-mono text-subtle">
                      {formatNumber(row.amount)}
                      {row.capacity !== Infinity
                        ? `/${formatNumber(row.capacity)}`
                        : "/∞"}
                    </span>
                    {row.capacity !== Infinity && (
                      <Progress
                        value={Math.min(100, row.fillPct)}
                        aria-label={`${row.name} storage fill`}
                        className={`h-1 bg-muted-label transition-all duration-300 ${
                          row.fillPct >= 95
                            ? "[&>div]:bg-danger"
                            : row.fillPct >= 70
                              ? "[&>div]:bg-warning"
                              : "[&>div]:bg-brand"
                        }`}
                      />
                    )}
                  </div>

                  {/* Production rate */}
                  <div
                    className={`text-[10px] font-mono ${row.productionRate > 0 ? "text-success" : "text-muted-label"}`}
                  >
                    {row.productionRate > 0
                      ? `+${formatNumber(row.productionRate)}`
                      : "0"}
                  </div>

                  {/* Consumption rate */}
                  <div
                    className={`text-[10px] font-mono ${row.consumptionRate > 0 ? "text-danger" : "text-muted-label"}`}
                  >
                    {row.consumptionRate > 0
                      ? `-${formatNumber(row.consumptionRate)}`
                      : "0"}
                  </div>

                  {/* Net rate */}
                  <div
                    className={`inline-flex items-center gap-0.5 text-[10px] font-mono font-bold ${
                      row.netRate > 0
                        ? "text-success"
                        : row.netRate < 0
                          ? "text-danger"
                          : "text-muted-label"
                    }`}
                  >
                    {row.netRate > 0 ? (
                      <TrendingUp className="w-2.5 h-2.5" />
                    ) : row.netRate < 0 ? (
                      <TrendingDown className="w-2.5 h-2.5" />
                    ) : (
                      <Minus className="w-2.5 h-2.5" />
                    )}
                    {row.netRate !== 0
                      ? formatNumber(Math.abs(row.netRate))
                      : ""}
                  </div>

                  {/* Status */}
                  <div>
                    <Badge
                      variant="outline"
                      className={`text-[9px] ${st.bg} ${st.color} border-transparent`}
                    >
                      {st.label}
                    </Badge>
                  </div>

                  {/* Bottleneck dot */}
                  <div className="flex items-center justify-center">
                    {row.isBottleneck && (
                      <span
                        className="w-2 h-2 rounded-full bg-danger shadow-[0_0_4px_rgba(239,68,68,0.6)]"
                        title="Bottleneck: demand exceeds supply"
                      />
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* ─── RESOURCE FLOW DIAGRAM ─────────────────────────────────────────── */}
      <ResourceFlowDiagram />

      {/* ─── HOVER INTELLIGENCE OVERLAY (portal to body to avoid transform offset) ── */}
      {hoveredRow &&
        typeof document !== "undefined" &&
        createPortal(
          <div
            className="fixed z-100 pointer-events-none"
            style={{ left: hover.overlayLeft, top: hover.overlayTop }}
          >
            <AnimatePresence>
              <motion.div
                role="dialog"
                aria-label="Resource details"
                tabIndex={-1}
                className="pointer-events-auto w-72 bg-industrial-card/95 border border-brand/40 rounded-xl backdrop-blur-sm shadow-xl shadow-black/40 overflow-hidden"
                onMouseEnter={cancelHide}
                onMouseLeave={onLeave}
                onBlur={onLeave}
                onKeyDown={(e) => {
                  if (e.key === "Escape") onLeave();
                }}
              >
                {/* Header */}
                <div className="flex items-center gap-2 px-3 py-2 border-b border-muted-label/30 bg-[#0d1220]">
                  <GameIcon icon={hoveredRow.icon} size={16} />
                  <div className="flex-1 min-w-0">
                    <div className="text-xs font-bold text-subtle truncate">
                      {hoveredRow.name}
                    </div>
                    <div className="text-[10px] text-muted-label">
                      <span
                        className={`${(TIER_COLORS[hoveredRow.tier] ?? TIER_COLORS[0]).text}`}
                      >
                        T{hoveredRow.tier}
                      </span>
                      {" · "}
                      {formatNumber(hoveredRow.amount)}
                      {hoveredRow.capacity !== Infinity
                        ? `/${formatNumber(hoveredRow.capacity)}`
                        : "/∞"}
                    </div>
                  </div>
                  <Badge
                    variant="outline"
                    className={`text-[9px] ${STATUS_LABELS[hoveredRow.status].bg} ${STATUS_LABELS[hoveredRow.status].color} border-transparent`}
                  >
                    {STATUS_LABELS[hoveredRow.status].label}
                  </Badge>
                </div>

                {/* Net change */}
                <div className="px-3 py-1.5 border-b border-muted-label/50">
                  <div className="flex items-center gap-2 text-[10px]">
                    <span className="text-subtle">Net Change:</span>
                    <span
                      className={`inline-flex items-center gap-0.5 font-mono font-bold ${hoveredRow.netRate > 0 ? "text-success" : hoveredRow.netRate < 0 ? "text-danger" : "text-muted-label"}`}
                    >
                      {hoveredRow.netRate > 0 ? (
                        <TrendingUp className="w-3 h-3" />
                      ) : hoveredRow.netRate < 0 ? (
                        <TrendingDown className="w-3 h-3" />
                      ) : (
                        <Minus className="w-3 h-3" />
                      )}
                      {hoveredRow.netRate !== 0
                        ? ` ${formatNumber(Math.abs(hoveredRow.netRate))}/s`
                        : " 0/s"}
                    </span>
                  </div>
                </div>

                {/* Bottleneck flag */}
                {hoveredRow.isBottleneck && (
                  <div className="px-3 py-1.5 border-b border-muted-label/50 bg-danger/10">
                    <div className="flex items-center gap-1.5 text-[10px] text-danger">
                      <AlertTriangle className="w-3 h-3" />
                      <GameIcon
                        icon="game-icons:hazard-sign"
                        size={12}
                        className="inline"
                      />{" "}
                      Bottleneck: Demand exceeds supply
                    </div>
                  </div>
                )}

                {/* Dependency preview */}
                <div className="px-3 py-2 space-y-1.5 border-b border-muted-label/50">
                  {/* Producers */}
                  <div className="text-[10px]">
                    <span className="text-muted-label">Producers: </span>
                    {(() => {
                      const prods = PRODUCER_MAP[hoveredRow.resource] ?? [];
                      if (prods.length === 0)
                        return <span className="text-muted-label">None</span>;
                      const withCounts = prods.map((p) => {
                        const count = store.buildings.filter(
                          (b) => b.type === p.type,
                        ).length;
                        return { name: p.name, count };
                      });
                      return (
                        <span className="text-success">
                          {withCounts.map((p) => (
                            <span key={p.name}>
                              {withCounts.findIndex(c => c.name === p.name) > 0 && ", "}
                              {p.name}
                              {p.count > 0 ? ` ×${p.count}` : ""}
                            </span>
                          ))}
                        </span>
                      );
                    })()}
                  </div>
                  {/* Consumers */}
                  <div className="text-[10px]">
                    <span className="text-muted-label">Consumers: </span>
                    {(() => {
                      const cons = CONSUMER_MAP[hoveredRow.resource] ?? [];
                      if (cons.length === 0)
                        return <span className="text-muted-label">None</span>;
                      const withCounts = cons
                        .map((c) => {
                          const count = store.buildings.filter(
                            (b) => b.type === c.type,
                          ).length;
                          return { name: c.name, count };
                        })
                        .filter((c) => c.count > 0);
                      if (withCounts.length === 0)
                        return (
                          <span className="text-muted-label">None active</span>
                        );
                      return (
                        <span className="text-danger">
                          {withCounts.map((c) => (
                            <span key={c.name}>
                              {withCounts.findIndex(x => x.name === c.name) > 0 && ", "}
                              {c.name} ×{c.count}
                            </span>
                          ))}
                        </span>
                      );
                    })()}
                  </div>
                </div>

                {/* Quick actions */}
                <div className="flex items-center gap-1.5 px-3 py-2">
                  {/* Quick Upgrade - only for critical/declining/negative net */}
                  {(hoveredRow.status === "critical" ||
                    hoveredRow.status === "declining" ||
                    hoveredRow.netRate < 0) && (
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        handleQuickUpgrade(hoveredRow.resource);
                      }}
                      className="flex items-center gap-1 text-[10px] px-2 py-1 rounded-md bg-warning/30 border border-warning/40 text-warning hover:bg-warning/50 transition-colors"
                      aria-label="Quick upgrade producer"
                      title="Upgrade lowest-level producer"
                    >
                      <Zap className="w-3 h-3" />
                      Upgrade
                    </button>
                  )}

                  {/* View Chain */}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleViewChain();
                    }}
                    className="flex items-center gap-1 text-[10px] px-2 py-1 rounded-md bg-brand/30 border border-brand/40 text-brand hover:bg-brand/50 transition-colors"
                    aria-label="View production chain"
                    title="Navigate to production chain view"
                  >
                    <Link2 className="w-3 h-3" />
                    Chain
                  </button>

                  {/* Navigate */}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleNavigate(hoveredRow.resource);
                    }}
                    className="flex items-center gap-1 text-[10px] px-2 py-1 rounded-md bg-brand/30 border border-brand/40 text-brand hover:bg-brand/50 transition-colors"
                    aria-label="Navigate to resource tab"
                    title="Navigate to relevant tab"
                  >
                    <Navigation className="w-3 h-3" />
                    Navigate
                  </button>
                </div>
              </motion.div>
            </AnimatePresence>
          </div>,
          document.body,
        )}

      {/* ─── TOAST NOTIFICATION ───────────────────────────────────────────── */}
      <AnimatePresence>
        {toast && (
          <motion.div
            key={toast.id}
            className="fixed bottom-4 right-4 z-200 bg-industrial-card border border-brand/40 rounded-lg px-4 py-2 shadow-xl shadow-black/40"
          >
            <div className="flex items-center gap-2 text-xs text-brand">
              <Zap className="w-3.5 h-3.5" />
              {toast.message}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
