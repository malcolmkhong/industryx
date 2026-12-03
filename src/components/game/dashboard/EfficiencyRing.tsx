'use client';

/**
 * EfficiencyRing — power-grid efficiency gauge. Memoized on its two
 * primitive props so it only re-renders when efficiency/overload change.
 */
import { memo } from 'react';
import { motion } from 'framer-motion';

function EfficiencyRingImpl({ efficiency, overload }: { efficiency: number; overload: boolean }) {
  // efficiency: -1 means no power grid, 0-1 is the actual efficiency
  const hasGrid = efficiency >= 0;
  const pct = hasGrid ? Math.min(100, Math.max(0, efficiency * 100)) : 0;

  // Color based on efficiency
  const getColor = () => {
    if (!hasGrid) return '#6b7280'; // gray
    if (overload) return '#ef4444'; // red
    if (pct >= 80) return '#22c55e'; // green
    if (pct >= 60) return '#eab308'; // yellow
    if (pct >= 30) return '#f97316'; // orange
    return '#ef4444'; // red
  };
  const color = getColor();

  // SVG ring dimensions
  const size = 64;
  const strokeWidth = 6;
  const radius = (size - strokeWidth) / 2;
  const circumference = 2 * Math.PI * radius;
  const strokeDashoffset = circumference - (pct / 100) * circumference;

  return (
    <div className="game-card rounded-xl bg-card p-3 border border-border flex flex-col items-center justify-center" style={{ minHeight: '90px' }}>
      <div className="relative" style={{ width: size, height: size }}>
        <svg width={size} height={size} className="-rotate-90" aria-hidden="true">
          {/* Background ring */}
          <circle
            cx={size / 2}
            cy={size / 2}
            r={radius}
            fill="none"
            stroke="#1f2937"
            strokeWidth={strokeWidth}
          />
          {/* Progress ring */}
          {hasGrid && (
            <motion.circle
              cx={size / 2}
              cy={size / 2}
              r={radius}
              fill="none"
              stroke={color}
              strokeWidth={strokeWidth}
              strokeLinecap="round"
              strokeDasharray={circumference}
              initial={{ strokeDashoffset: circumference }}
              animate={{ strokeDashoffset }}
              transition={{ duration: 1, ease: 'easeOut' }}
              style={{ filter: `drop-shadow(0 0 4px ${color}66)` }}
            />
          )}
        </svg>
        {/* Center text */}
        <div className="absolute inset-0 flex flex-col items-center justify-center">
          <span className={`text-sm font-bold font-mono ${!hasGrid ? 'text-muted-label' : ''}`} style={hasGrid ? { color } : undefined}>
            {!hasGrid ? 'N/A' : `${pct.toFixed(0)}%`}
          </span>
        </div>
      </div>
      <span className="text-[10px] text-muted-label mt-1">Efficiency</span>
      {hasGrid && overload && (
        <span className="text-[11px] text-danger font-semibold">OVERLOAD</span>
      )}
    </div>
  );
}

export const EfficiencyRing = memo(EfficiencyRingImpl);
