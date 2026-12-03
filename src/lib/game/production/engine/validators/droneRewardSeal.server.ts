// Server-only HMAC seal for drone mission reward snapshots.
//
// The reward is snapshotted onto `full_state.drones.fleet[i]` when a
// mission starts. `full_state` is JSONB that some legacy write paths
// (guest migration, legacy cloud save) still accept from the client, so a
// bare snapshot would let a forged save mint an arbitrary payout at
// collect. The seal binds the snapshot to the drone id, mission id and
// mission end tick with a server secret (CHECKSUM_SECRET, already required
// for persisted-state checksums). Collect only trusts a snapshot whose
// seal verifies; anything else falls back to the bounded server catalog.

import { createHmac, timingSafeEqual } from "crypto";
import type { DroneMission } from "../../../shared/types/types";

/** Recursive key-sorted JSON; throws on non-finite numbers / non-JSON. */
function serializeCanonicalJson(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("non-finite number");
    return Object.is(value, -0) ? "0" : JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(serializeCanonicalJson).join(",")}]`;
  if (typeof value !== "object") throw new Error(`non-JSON value: ${typeof value}`);
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .filter((k) => obj[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${serializeCanonicalJson(obj[k])}`)
    .join(",")}}`;
}

const SEAL_DOMAIN = "industriax:drone-reward:v1";

interface SealInput {
  droneId: string;
  missionId: string;
  missionEndTick: number;
  reward: DroneMission["reward"];
}

function secret(): string | null {
  const value = process.env.CHECKSUM_SECRET;
  return typeof value === "string" && value.length > 0 ? value : null;
}

function digest(key: string, input: SealInput): string {
  return createHmac("sha256", key)
    .update(SEAL_DOMAIN)
    .update("\n")
    .update(
      serializeCanonicalJson({
        droneId: input.droneId,
        missionId: input.missionId,
        missionEndTick: input.missionEndTick,
        reward: input.reward,
      }),
    )
    .digest("hex");
}

/** Seal a reward snapshot. Returns null when no server secret is set. */
export function sealDroneReward(input: SealInput): string | null {
  const key = secret();
  return key ? digest(key, input) : null;
}

/** Constant-time verification. Any malformed input → false (fail closed). */
export function verifyDroneRewardSeal(input: SealInput, seal: unknown): boolean {
  const key = secret();
  if (!key || typeof seal !== "string" || !/^[a-f0-9]{64}$/i.test(seal)) return false;
  let expected: string;
  try {
    expected = digest(key, input);
  } catch {
    return false; // non-finite numbers in the snapshot
  }
  return timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(seal, "hex"));
}
