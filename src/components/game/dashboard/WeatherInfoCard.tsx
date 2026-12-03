'use client';

/**
 * WeatherInfoCard — dashboard weather summary. Owns its own store
 * selectors and is memoized (no props), so DashboardPanel re-renders do
 * not re-render it. Remaining time derives from server gameTick only.
 */
import { memo, type ReactElement } from 'react';
import { ArrowDownRight, ArrowUpRight, Clock, CloudSun, Minus } from 'lucide-react';
import { useGameStore } from '@/lib/game/state/store';
import { WEATHER_DEFS } from '@/lib/game/config/configCache';
import { formatRemaining } from '@/lib/utils/time';
import { Badge } from '@/components/ui/badge';
import { GameIcon } from '@/components/icons';
import type { WeatherType } from '@/lib/game/shared/types/types';

// Gradient backgrounds based on weather type
const WEATHER_GRADIENTS: Record<string, string> = {
  clear: 'from-muted-label/10/30 to-muted-label/20',
  sunny: 'from-warning/25 to-domain/20/15',
  rainy: 'from-muted-label/25/25 to-muted-label/20',
  stormy: 'from-research/30 to-muted-label/25',
  foggy: 'from-muted-label/20/25 to-muted-label/10/20',
  snowy: 'from-200-blue/10 to-research/20/15',
};

// Border colors based on weather
const WEATHER_BORDERS: Record<string, string> = {
  clear: 'border-muted-label/20/40',
  sunny: 'border-warning/60/40',
  rainy: 'border-brand/40',
  stormy: 'border-research/40',
  foggy: 'border-muted-label/40',
  snowy: 'border-brand/30',
};

function renderWeatherParticles(currentWeather: WeatherType) {
  if (currentWeather === 'clear') return null;

  const particles: ReactElement[] = [];
  const count = currentWeather === 'stormy' ? 12 : currentWeather === 'rainy' ? 8 : 6;

  for (let i = 0; i < count; i++) {
    const left = `${(i / count) * 100}%`;
    const delay = `${i * 0.15}s`;
    const duration = currentWeather === 'stormy' ? '0.6s' : currentWeather === 'rainy' ? '0.8s' : '1.5s';

    let particleClass = '';
    if (currentWeather === 'rainy' || currentWeather === 'stormy') {
      particleClass = 'weather-rain-drop';
    } else if (currentWeather === 'snowy') {
      particleClass = 'weather-snow-flake';
    } else if (currentWeather === 'sunny') {
      particleClass = 'weather-sun-ray';
    } else if (currentWeather === 'foggy') {
      particleClass = 'weather-fog-wisp';
    }

    particles.push(
      <div
        key={i}
        className={`absolute ${particleClass}`}
        style={{
          left,
          animationDelay: delay,
          animationDuration: duration,
          top: '0',
        }}
      />
    );
  }
  return particles;
}

function EffectCell({ label, effect }: { label: string; effect: number }) {
  return (
    <div className="bg-background/60 rounded-lg p-3 text-center">
      <div className="text-[9px] text-muted-label mb-0.5">{label}</div>
      <div className={`text-xs font-bold font-mono flex items-center justify-center gap-0.5 ${
        effect > 0 ? 'text-success' : effect < 0 ? 'text-danger' : 'text-subtle'
      }`}>
        {effect > 0 ? <ArrowUpRight className="w-2.5 h-2.5" /> : effect < 0 ? <ArrowDownRight className="w-2.5 h-2.5" /> : <Minus className="w-2.5 h-2.5" />}
        {effect >= 0 ? '+' : ''}{(effect * 100).toFixed(0)}%
      </div>
    </div>
  );
}

function WeatherInfoCardImpl() {
  const weather = useGameStore((s) => s.weather);
  const gameTickLocal = useGameStore((s) => s.gameTick);
  const currentWeather = weather.current as WeatherType;
  const weatherDef = WEATHER_DEFS[currentWeather];
  if (!weatherDef) return null;

  const ticksUntilChange = Math.max(0, weather.nextChange - gameTickLocal);
  const isEffectActive = currentWeather !== 'clear' && weather.remaining > 0;

  const prodEffect = weatherDef.productionMultiplier - 1;
  const solarEffect = weatherDef.solarMultiplier - 1;
  const windEffect = weatherDef.windMultiplier - 1;

  return (
    <div className={`weather-card-${currentWeather} game-card rounded-xl bg-linear-to-br ${WEATHER_GRADIENTS[currentWeather] || ''} p-4 border ${WEATHER_BORDERS[currentWeather] || 'border-border'} relative overflow-hidden`}>
      {/* Animated weather particles */}
      <div className="absolute inset-0 pointer-events-none overflow-hidden">
        {renderWeatherParticles(currentWeather)}
      </div>

      <div className="relative z-10">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <CloudSun className="w-4 h-4 text-brand" />
            <h3 className="text-sm font-semibold text-brand">Weather</h3>
          </div>
          {isEffectActive && (
            <Badge variant="outline" className="text-[9px] border-domain/40 text-domain bg-domain/20">
              ACTIVE
            </Badge>
          )}
        </div>

        {/* Current weather display */}
        <div className="flex items-center gap-3 mb-3">
          <div className="text-3xl"><GameIcon icon={weatherDef.icon} size={32} /></div>
          <div>
            <p className="text-sm font-bold text-subtle">{weatherDef.name}</p>
            <p className="text-[10px] text-subtle line-clamp-2">{weatherDef.description}</p>
          </div>
        </div>

        {/* Multiplier effects */}
        <div className="grid grid-cols-3 gap-2 mb-3">
          <EffectCell label="Production" effect={prodEffect} />
          <EffectCell label="Solar" effect={solarEffect} />
          <EffectCell label="Wind" effect={windEffect} />
        </div>

        {/* Time until next change */}
        <div className="flex items-center justify-between text-[10px]">
          <span className="text-muted-label flex items-center gap-1">
            <Clock className="w-2.5 h-2.5" />
            {isEffectActive ? 'Weather ends in' : 'Next change in'}
          </span>
          <span className="text-brand font-mono">
            {isEffectActive ? formatRemaining(weather.remaining) : formatRemaining(ticksUntilChange)}
          </span>
        </div>
      </div>
    </div>
  );
}

export const WeatherInfoCard = memo(WeatherInfoCardImpl);
