'use client';

/**
 * Presentational layout pieces for DashboardPanel (moved out of the
 * panel file unchanged — path migration only).
 */
import type { ReactNode } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';

export function DashboardSection({
  title,
  subtitle,
  icon,
  open,
  onOpenChange,
  children,
}: {
  title: string;
  subtitle: string;
  icon: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="space-y-3">
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="w-full rounded-xl border border-border bg-card px-4 py-3 text-left hover:border-brand/40 hover:bg-background/80 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50"
          aria-label={`${open ? 'Collapse' : 'Expand'} ${title}`}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <span className="shrink-0">{icon}</span>
              <div className="min-w-0">
                <h3 className="text-sm font-semibold text-subtle truncate">{title}</h3>
                <p className="text-[10px] text-muted-label truncate">{subtitle}</p>
              </div>
            </div>
            {open ? (
              <ChevronUp className="w-4 h-4 text-muted-label shrink-0" aria-hidden="true" />
            ) : (
              <ChevronDown className="w-4 h-4 text-muted-label shrink-0" aria-hidden="true" />
            )}
          </div>
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-4">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

export function BuildingCategoryRow({
  icon,
  label,
  count,
  total,
  color,
  bgColor,
}: {
  icon: ReactNode;
  label: string;
  count: number;
  total: number;
  color: string;
  bgColor: string;
}) {
  const pct = total > 0 ? (count / total) * 100 : 0;

  return (
    <div className="flex items-center gap-3">
      <div className={`${color} w-5 shrink-0`}>{icon}</div>
      <div className="flex-1">
        <div className="flex items-center justify-between mb-0.5">
          <span className="text-xs text-subtle">{label}</span>
          <span className="text-xs text-subtle font-mono">{count}</span>
        </div>
        <div className="h-1 bg-muted-label rounded-full overflow-hidden">
          <div
            className={`h-full ${bgColor} rounded-full transition-all duration-500`}
            style={{ width: `${pct}%` }}
          />
        </div>
      </div>
    </div>
  );
}
