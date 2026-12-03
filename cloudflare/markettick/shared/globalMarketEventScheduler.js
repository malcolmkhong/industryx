// Shared global-market event lifecycle. The Cloudflare market worker owns
// scheduling; persisted state is committed atomically by apply_market_tick.

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toIso(ms) {
  return new Date(ms).toISOString();
}

function parseIso(value) {
  if (typeof value !== 'string') return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function isPositiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function isFiniteProbability(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function validEffect(effect) {
  return isRecord(effect)
    && effect.type === 'marketPriceMultiplier'
    && typeof effect.target === 'string'
    && effect.target.length > 0
    && typeof effect.value === 'number'
    && Number.isFinite(effect.value)
    && effect.value > 0;
}

export function parseGlobalMarketEventSchedule(row) {
  if (!isRecord(row)
    || row.id !== 'global'
    || !isPositiveInteger(row.check_interval_seconds)
    || !isFiniteProbability(Number(row.trigger_chance))
    || row.max_active_events !== 1
    || !isPositiveInteger(row.cooldown_seconds)) {
    return null;
  }

  return {
    checkIntervalSeconds: row.check_interval_seconds,
    triggerChance: Number(row.trigger_chance),
    cooldownSeconds: row.cooldown_seconds,
  };
}

/**
 * Effect target that applies a multiplier to EVERY market resource
 * ("All prices ..." templates such as economicBoom / marketCrash). Any other
 * target is a single resource id. Quote-time consumers combine both: a
 * resource's multiplier is `all × <resource>`.
 */
export const GLOBAL_MARKET_ALL_TARGET = 'all';

/** Reasons a global_market template row is unusable (empty = valid). */
function templateProblems(row) {
  const problems = [];
  if (row.duration_unit !== 'seconds') problems.push('duration_unit');
  if (typeof row.id !== 'string' || row.id.length === 0) problems.push('id');
  if (typeof row.name !== 'string') problems.push('name');
  if (typeof row.description !== 'string') problems.push('description');
  if (typeof row.icon !== 'string') problems.push('icon');
  if (!isPositiveInteger(row.selection_weight)) problems.push('selection_weight');
  if (!isPositiveInteger(row.duration_min)) problems.push('duration_min');
  if (!isPositiveInteger(row.duration_max)) problems.push('duration_max');
  if (isPositiveInteger(row.duration_min)
    && isPositiveInteger(row.duration_max)
    && row.duration_max < row.duration_min) {
    problems.push('duration_range');
  }
  if (!Array.isArray(row.effects)) {
    problems.push('effects');
  } else {
    row.effects.forEach((effect, index) => {
      if (!validEffect(effect)) problems.push(`effects[${index}]`);
    });
  }
  return problems;
}

/**
 * Parses the active global_market template rows.
 *
 * Returns null only when `rows` is not an array (read failed → caller
 * degrades). Inactive rows and rows of another scope are ignored. An
 * individually invalid active template is SKIPPED and logged — it can never
 * be selected, but it no longer disables every other template. An empty
 * result means "no selectable template": no event starts.
 */
export function parseGlobalMarketEventTemplates(rows, logger = console) {
  if (!Array.isArray(rows)) return null;

  const templates = [];
  for (const row of rows) {
    if (!isRecord(row) || row.scope !== 'global_market') continue;
    if (row.is_active !== true) continue;

    const problems = templateProblems(row);
    if (problems.length > 0) {
      logger?.warn?.('[GlobalMarketEvents] skipping invalid template', {
        id: typeof row.id === 'string' ? row.id : null,
        problems,
      });
      continue;
    }

    templates.push(row);
  }
  return templates;
}

function chooseWeighted(templates, roll) {
  const total = templates.reduce((sum, template) => sum + template.selection_weight, 0);
  let threshold = roll * total;
  for (const template of templates) {
    threshold -= template.selection_weight;
    if (threshold < 0) return template;
  }
  return templates.at(-1) ?? null;
}

function createActiveEvent(template, nowMs, random) {
  const durationSeconds = template.duration_min
    + Math.floor(random() * (template.duration_max - template.duration_min + 1));
  return {
    templateId: template.id,
    name: template.name,
    description: template.description,
    icon: template.icon,
    effects: template.effects.map((effect, index) => ({
      id: typeof effect.id === 'string' ? effect.id : `${template.id}-effect-${index}`,
      type: effect.type,
      target: effect.target,
      value: effect.value,
    })),
    startedAt: toIso(nowMs),
    expiresAt: toIso(nowMs + durationSeconds * 1000),
  };
}

/**
 * Applies lifecycle transitions at a worker-owned server time. No local or
 * client time is accepted. The caller persists the returned object through
 * the market RPC in the same transaction as its price tick.
 */
export function advanceGlobalMarketEvent({
  activeEvent,
  cooldownUntil,
  nextCheckAt,
  templates,
  schedule,
  nowMs,
  random,
}) {
  if (!Number.isFinite(nowMs) || typeof random !== 'function' || !Array.isArray(templates)) {
    throw new Error('Invalid global market event scheduler input');
  }
  if (!isRecord(schedule)
    || !isPositiveInteger(schedule.checkIntervalSeconds)
    || !isFiniteProbability(schedule.triggerChance)
    || !isPositiveInteger(schedule.cooldownSeconds)) {
    throw new Error('Invalid global market event schedule');
  }

  const activeExpiry = isRecord(activeEvent) ? parseIso(activeEvent.expiresAt) : null;
  if (activeExpiry !== null && activeExpiry > nowMs) {
    return { activeEvent, cooldownUntil, nextCheckAt };
  }

  if (activeEvent !== null && activeEvent !== undefined) {
    const cooldownEnds = nowMs + schedule.cooldownSeconds * 1000;
    return {
      activeEvent: null,
      cooldownUntil: toIso(cooldownEnds),
      nextCheckAt: toIso(cooldownEnds),
    };
  }

  const cooldownMs = parseIso(cooldownUntil);
  if (cooldownMs !== null && cooldownMs > nowMs) {
    return { activeEvent: null, cooldownUntil, nextCheckAt: toIso(cooldownMs) };
  }

  const dueAtMs = parseIso(nextCheckAt);
  if (dueAtMs !== null && dueAtMs > nowMs) {
    return { activeEvent: null, cooldownUntil: null, nextCheckAt };
  }

  const nextDue = toIso(nowMs + schedule.checkIntervalSeconds * 1000);
  if (templates.length === 0 || random() >= schedule.triggerChance) {
    return { activeEvent: null, cooldownUntil: null, nextCheckAt: nextDue };
  }

  const selected = chooseWeighted(templates, random());
  if (!selected) return { activeEvent: null, cooldownUntil: null, nextCheckAt: nextDue };

  return {
    activeEvent: createActiveEvent(selected, nowMs, random),
    cooldownUntil: null,
    nextCheckAt: nextDue,
  };
}

function nullableIso(value) {
  return parseIso(value) === null ? null : value;
}

/**
 * Resolves the three global-event arguments of apply_market_tick
 * (p_active_global_event, p_global_event_cooldown_until,
 * p_global_event_next_check_at) for one market tick. Shared by the
 * Cloudflare worker and the Next.js /api/market/tick proxy so both callers
 * persist the same lifecycle.
 *
 * `state` is the server_market_state row (snake_case columns). `nowMs` MUST
 * come from the Postgres clock (now_iso); callers skip the tick when it is
 * unavailable.
 *
 * When the schedule row or the template set is missing/invalid the event
 * lifecycle is NOT advanced (no new event can start): the stored event is
 * carried forward unchanged, an expired cooldown is cleared (the RPC rejects
 * stale cooldowns) and next_check_at is set so the next tick retries. The
 * price tick itself still proceeds. `degraded` reports this case.
 */
export function resolveGlobalMarketEventTick({ state, scheduleRow, templateRows, nowMs, random }) {
  if (!Number.isFinite(nowMs)) {
    throw new Error('Global market event tick requires server time');
  }
  const activeEvent = isRecord(state?.active_global_event) ? state.active_global_event : null;
  const storedCooldown = nullableIso(state?.global_event_cooldown_until);
  const storedNextCheck = nullableIso(state?.global_event_next_check_at);
  const liveCooldown = storedCooldown !== null && parseIso(storedCooldown) > nowMs ? storedCooldown : null;

  const schedule = parseGlobalMarketEventSchedule(scheduleRow);
  const templates = parseGlobalMarketEventTemplates(templateRows);
  if (!schedule || !templates) {
    return {
      activeEvent,
      cooldownUntil: liveCooldown,
      nextCheckAt: storedNextCheck ?? toIso(nowMs),
      degraded: true,
      reason: !schedule ? 'invalid_schedule' : 'invalid_templates',
    };
  }

  const next = advanceGlobalMarketEvent({
    activeEvent,
    cooldownUntil: storedCooldown,
    nextCheckAt: storedNextCheck,
    templates,
    schedule,
    nowMs,
    random,
  });
  const cooldownUntil = nullableIso(next.cooldownUntil);
  return {
    activeEvent: isRecord(next.activeEvent) ? next.activeEvent : null,
    cooldownUntil: cooldownUntil !== null && parseIso(cooldownUntil) > nowMs ? cooldownUntil : null,
    nextCheckAt: nullableIso(next.nextCheckAt) ?? toIso(nowMs),
    degraded: false,
    reason: null,
  };
}

/**
 * Global events affect the quote at read/trade time. The raw market series is
 * never multiplied each minute, preventing duration-long compounding.
 * The returned map is keyed by effect target; the GLOBAL_MARKET_ALL_TARGET
 * key applies to every resource (a resource's quote multiplier is
 * `map.all × map[resource]`). The Next.js quote path implements the same
 * rule in src/lib/game/market/server/globalMarketEventQuote.ts.
 */
export function buildGlobalMarketPriceMultipliers(activeEvent, nowMs) {
  if (!isRecord(activeEvent) || parseIso(activeEvent.expiresAt) === null || parseIso(activeEvent.expiresAt) <= nowMs) {
    return {};
  }
  if (!Array.isArray(activeEvent.effects)) return {};

  const multipliers = {};
  for (const effect of activeEvent.effects) {
    if (!validEffect(effect)) continue;
    multipliers[effect.target] = (multipliers[effect.target] ?? 1) * effect.value;
  }
  return multipliers;
}
