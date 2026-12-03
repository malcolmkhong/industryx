'use client';

/**
 * IncomeChart — projected income sparkline. Owns its own store selectors
 * and is memoized (no props), so DashboardPanel re-renders do not
 * re-render it.
 */
import { memo, useMemo } from 'react';
import { TrendingUp } from 'lucide-react';
import { useGameStore, formatNumber } from '@/lib/game/state/store';

function IncomeChartImpl() {
  const productionSnapshot = useGameStore((s) => s.productionSnapshot);
  const totalMoneyEarned = useGameStore((s) => s.totalMoneyEarned);
  // Generate projected income data points for sparkline based on current rates
  const sparklineData = useMemo(() => {
    const payoutPerCycle = productionSnapshot.payoutPerCycle || 0;
    const currentIncome = payoutPerCycle * 6; // per minute
    const totalEarned = totalMoneyEarned;

    // Create a projected trend: simulate growth from low to current income
    // Use current production rates to build a realistic curve
    const points: number[] = [];
    const numPoints = 30;

    if (totalEarned === 0 && currentIncome === 0) {
      // No data - flat line at zero
      return Array(numPoints).fill(0);
    }

    // Build a growth curve: starts small, accelerates, reaches current rate
    for (let i = 0; i < numPoints; i++) {
      const t = i / (numPoints - 1); // 0 to 1
      // Sigmoid-like growth curve that ends at currentIncome
      const growthFactor = 1 / (1 + Math.exp(-6 * (t - 0.4)));
      // Add some noise for visual interest
      const noise = (Math.sin(i * 2.7 + totalEarned * 0.001) * 0.1 + 1);
      const value = currentIncome * growthFactor * noise;
      points.push(Math.max(0, value));
    }

    return points;
  }, [productionSnapshot.payoutPerCycle, totalMoneyEarned]);

  const payoutPerCycle = productionSnapshot.payoutPerCycle || 0;
  const incomePerMin = payoutPerCycle * 6;

  // SVG sparkline dimensions
  const width = 200;
  const height = 60;
  const padding = 4;
  const chartWidth = width - padding * 2;
  const chartHeight = height - padding * 2;

  const maxVal = Math.max(...sparklineData, 1);
  const minVal = Math.min(...sparklineData, 0);

  // Generate SVG path
  const points = sparklineData.map((val, i) => {
    const x = padding + (i / (sparklineData.length - 1)) * chartWidth;
    const y = padding + chartHeight - ((val - minVal) / (maxVal - minVal || 1)) * chartHeight;
    return `${x},${y}`;
  });

  const linePath = `M${points.join(' L')}`;
  const areaPath = `${linePath} L${padding + chartWidth},${padding + chartHeight} L${padding},${padding + chartHeight} Z`;

  return (
    <div className="game-card rounded-xl bg-card p-4 border border-border">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <TrendingUp className="w-4 h-4 text-success" />
          <h3 className="text-sm font-semibold text-success">Income Trend</h3>
        </div>
        <span className="text-[10px] text-muted-label">projected</span>
      </div>
      <div className="flex flex-col sm:flex-row sm:items-center gap-4">
        <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="w-full max-w-50 shrink-0" aria-hidden="true">
          <defs>
            <linearGradient id="incomeGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#22c55e" stopOpacity="0.3" />
              <stop offset="100%" stopColor="#22c55e" stopOpacity="0.02" />
            </linearGradient>
            <linearGradient id="incomeLineGradient" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#16a34a" stopOpacity="0.5" />
              <stop offset="50%" stopColor="#22c55e" />
              <stop offset="100%" stopColor="#4ade80" />
            </linearGradient>
          </defs>
          {/* Grid lines */}
          {[0.25, 0.5, 0.75].map((ratio) => (
            <line
              key={ratio}
              x1={padding}
              y1={padding + chartHeight * ratio}
              x2={padding + chartWidth}
              y2={padding + chartHeight * ratio}
              stroke="#1f2937"
              strokeWidth="0.5"
            />
          ))}
          {/* Area fill */}
          <path d={areaPath} fill="url(#incomeGradient)" />
          {/* Line */}
          <path
            d={linePath}
            fill="none"
            stroke="url(#incomeLineGradient)"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          {/* End dot */}
          {points.length > 0 && (
            <circle
              cx={points[points.length - 1].split(',')[0]}
              cy={points[points.length - 1].split(',')[1]}
              r="3"
              fill="#22c55e"
              stroke="#0a0e17"
              strokeWidth="1.5"
            />
          )}
        </svg>
        <div className="flex-1 min-w-0">
          <div className="text-sm font-bold text-success font-mono">
            ${formatNumber(incomePerMin)}/min
          </div>
          <div className="text-[10px] text-muted-label mt-0.5">
            Total earned: ${formatNumber(totalMoneyEarned)}
          </div>
          {incomePerMin > 0 && (
            <div className="text-[9px] text-muted-label mt-0.5">
              ~${formatNumber(incomePerMin * 60)}/hr
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export const IncomeChart = memo(IncomeChartImpl);
