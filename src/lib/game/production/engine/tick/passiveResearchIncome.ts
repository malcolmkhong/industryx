// Server-side passive research-point income (per tick).
//
// Ported from the removed client tick (`src/lib/game/actions/gameTick.ts`,
// deleted in 7aa6459c; passive RP block at L317-353 of 7aa6459c~1):
//
//   passive  = rp.passiveBase × (1 + activeAiLabCount × rp.aiLabBonus)
//   building = Σ over ACTIVE buildings with a known definition:
//                rate[tierKey] × level × efficiency × powerEfficiency
//              tierKey = "factory-t<tier>" for factories, else the category
//              rate    = { extractor: rp.extractorRate, power: rp.powerRate,
//                          factory-t1..t5: rp.factoryT1Rate..factoryT5Rate }
//              (no rate for the key, or a 0 rate → no income)
//   researchPoints += passive + building
//
// `powerEfficiency` is the tick's power-grid efficiency (the client used
// `effectivePowerEfficiency = powerResult.efficiency`, computed earlier in
// the same tick).
//
// Drone RP: the client also added `droneRpEarned` at this point, but that
// variable was always 0 there (it is only assigned later in the tick,
// L911-930, after `newResearchPoints` had been summed, and never added
// again). The effective client behaviour was therefore "no drone RP from
// the tick", which this port preserves. Drone mission rewards are owned by
// the server drone actions (collect_drone).
//
// Pure: no state mutation, no I/O. Non-finite results fail closed with a
// RangeError (SEC-002), like payoutAccrual / researchProgress.

import type {
  BuildingDefinition,
  BuildingInstance,
} from "../../../shared/types/types";
import type { GameBalanceConfig } from "../../../config/balance/balanceTypes";

export type PassiveRpBalance = Pick<
  GameBalanceConfig["rp"],
  | "passiveBase"
  | "aiLabBonus"
  | "extractorRate"
  | "powerRate"
  | "factoryT1Rate"
  | "factoryT2Rate"
  | "factoryT3Rate"
  | "factoryT4Rate"
  | "factoryT5Rate"
>;

export interface PassiveResearchIncome {
  passive: number;
  building: number;
  total: number;
}

/** Building type that boosts the passive base (client: `b.type === "aiLab"`). */
export const AI_LAB_BUILDING_TYPE = "aiLab";

function fail(message: string): never {
  throw new RangeError(`[passiveResearchIncome] ${message}`);
}

function requireFinite(name: string, value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    fail(`${name} must be a finite number, got ${String(value)}`);
  }
  return value;
}

function requireRate(rp: PassiveRpBalance, key: keyof PassiveRpBalance): number {
  const v = requireFinite(`rp.${key}`, rp[key]);
  if (v < 0) fail(`rp.${key} must be >= 0, got ${v}`);
  return v;
}

function rateTable(rp: PassiveRpBalance): Record<string, number> {
  return {
    extractor: requireRate(rp, "extractorRate"),
    power: requireRate(rp, "powerRate"),
    "factory-t1": requireRate(rp, "factoryT1Rate"),
    "factory-t2": requireRate(rp, "factoryT2Rate"),
    "factory-t3": requireRate(rp, "factoryT3Rate"),
    "factory-t4": requireRate(rp, "factoryT4Rate"),
    "factory-t5": requireRate(rp, "factoryT5Rate"),
  };
}

/** Passive term + per-building incomes, in the client's summation order. */
function incomeTerms(
  buildings: readonly BuildingInstance[],
  powerEfficiency: number,
  buildingDefs: Readonly<Record<string, BuildingDefinition>>,
  rp: PassiveRpBalance,
): { passive: number; perBuilding: number[] } {
  if (!Array.isArray(buildings)) fail("buildings must be an array");
  const power = requireFinite("powerEfficiency", powerEfficiency);
  const passiveBase = requireRate(rp, "passiveBase");
  const aiLabBonus = requireRate(rp, "aiLabBonus");
  const rates = rateTable(rp);

  const activeAiLabs = buildings.filter(
    (b) => b.type === AI_LAB_BUILDING_TYPE && b.active,
  ).length;
  const passive = requireFinite(
    "passive RP income",
    passiveBase * (1 + activeAiLabs * aiLabBonus),
  );

  const perBuilding: number[] = [];
  for (const b of buildings) {
    if (!b.active) continue;
    const def = buildingDefs[b.type];
    if (!def) continue;
    const tierKey = def.category === "factory" ? `factory-t${def.tier}` : def.category;
    const rate = rates[tierKey];
    if (!rate) continue;
    perBuilding.push(
      requireFinite(`RP income of building "${b.id}"`, rate * b.level * b.efficiency * power),
    );
  }
  return { passive, perBuilding };
}

/** Per-tick passive RP income breakdown (reporting / snapshot use). */
export function computePassiveResearchIncome(
  buildings: readonly BuildingInstance[],
  powerEfficiency: number,
  buildingDefs: Readonly<Record<string, BuildingDefinition>>,
  rp: PassiveRpBalance,
): PassiveResearchIncome {
  const { passive, perBuilding } = incomeTerms(buildings, powerEfficiency, buildingDefs, rp);
  let building = 0;
  for (const income of perBuilding) building += income;
  return {
    passive,
    building: requireFinite("building RP income", building),
    total: requireFinite("RP income", passive + building),
  };
}

/**
 * Credit one tick of passive RP to `researchPoints`, adding the terms in
 * the same order as the client (`rp += passive; rp += income_i …`) so the
 * floating-point result is bit-identical to the removed client tick.
 */
export function addPassiveResearchIncome(
  researchPoints: number,
  buildings: readonly BuildingInstance[],
  powerEfficiency: number,
  buildingDefs: Readonly<Record<string, BuildingDefinition>>,
  rp: PassiveRpBalance,
): number {
  let next = requireFinite("researchPoints", researchPoints);
  const { passive, perBuilding } = incomeTerms(buildings, powerEfficiency, buildingDefs, rp);
  next += passive;
  for (const income of perBuilding) next += income;
  return requireFinite("researchPoints", next);
}
