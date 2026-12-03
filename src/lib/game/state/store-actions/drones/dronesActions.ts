import type { ServerGameData } from "../../../shared/types/types";
import { soundEngine } from "../../../audio/soundEngine";
import { generateId } from "../../../shared/utils/generateId";
import { formatNumber } from "../../../shared/utils/formatNumber";
import { generateDroneMissionsFromState } from "../../../shared/utils/saveMigration";
import type { DroneUpgradeType } from "../../../config/balance/droneFleetRules";
import type { SetFn, GetFn } from "../_actionTypes";
import { friendlyDroneError } from "./friendlyDroneError";

type ServerDrones = NonNullable<ServerGameData["drones"]>;

/** Shape-check the server-returned drone summary (never fabricate one). */
function readServerDrones(corrected: Partial<ServerGameData> | undefined): ServerDrones | null {
  const drones = corrected?.drones;
  if (
    !drones ||
    !Array.isArray(drones.fleet) ||
    typeof drones.completedMissions !== "number" ||
    typeof drones.totalEarned !== "number"
  ) {
    return null;
  }
  return drones;
}

function validateWithServer(
  action: "buy_drone" | "upgrade_drone" | "start_drone_mission" | "collect_drone",
  payload: Record<string, unknown>,
) {
  return import("../../../actions/client/actionValidator").then((m) =>
    m.validateActionWithServer(action, payload, generateId()),
  );
}

// Drones whose collect request is in flight (or recently rejected), so the
// auto-collect loop does not spam the server. Module-level: one store.
const collectInFlight = new Set<string>();
const collectRetryAfter = new Map<string, number>();
const COLLECT_RETRY_MS = 5_000;

export function createDroneActions(set: SetFn, get: GetFn) {
  const collectDrone = async (droneId: string): Promise<boolean> => {
    if (collectInFlight.has(droneId)) return false;
    const retryAt = collectRetryAfter.get(droneId);
    if (retryAt !== undefined && Date.now() < retryAt) return false;

    const state = get();
    const drone = state.drones.fleet.find((d) => d.id === droneId);
    if (!drone || drone.status !== "delivering") return false;

    collectInFlight.add(droneId);
    try {
      // Server resolves the reward from its own mission catalog and only
      // pays out once its gameTick >= missionEndTick. Identifiers only.
      const validation = await validateWithServer("collect_drone", { droneId });
      if (!validation.approved) {
        collectRetryAfter.set(droneId, Date.now() + COLLECT_RETRY_MS);
        console.warn(`[collectDrone] server rejected: ${validation.error}`);
        return false;
      }

      const corrected = validation.correctedState;
      const serverDrones = readServerDrones(corrected);
      if (
        !serverDrones ||
        typeof corrected?.money !== "number" ||
        typeof corrected.totalMoneyEarned !== "number" ||
        typeof corrected.researchPoints !== "number" ||
        !corrected.resources
      ) {
        collectRetryAfter.set(droneId, Date.now() + COLLECT_RETRY_MS);
        return false;
      }

      collectRetryAfter.delete(droneId);
      // Reward delta from the server's own drone ledger (money may also
      // include elapsed production settled by the same request).
      const earned = serverDrones.totalEarned - get().drones.totalEarned;
      set({
        money: corrected.money,
        totalMoneyEarned: corrected.totalMoneyEarned,
        researchPoints: corrected.researchPoints,
        resources: corrected.resources as typeof state.resources,
        drones: serverDrones,
      });
      soundEngine.play("moneyEarned", "production");
      get().addNotification(
        "success",
        earned > 0
          ? `🚁 Drone delivery complete: +$${formatNumber(earned)}`
          : "🚁 Drone delivery complete",
      );
      return true;
    } finally {
      collectInFlight.delete(droneId);
    }
  };

  return {
    buyDrone: async () => {
      // Server prices the drone (fleet-size scaling + cap) and deducts it.
      const validation = await validateWithServer("buy_drone", {});
      if (!validation.approved) {
        soundEngine.play("error", "building");
        get().addNotification("error", friendlyDroneError(validation.error));
        return;
      }

      const corrected = validation.correctedState;
      const serverDrones = readServerDrones(corrected);
      if (!serverDrones || typeof corrected?.money !== "number") {
        soundEngine.play("error", "building");
        get().addNotification(
          "error",
          "Drone purchase could not be confirmed by server. Please retry.",
        );
        return;
      }

      set({ money: corrected.money, drones: serverDrones });
      soundEngine.play("buildingPlaced", "building");
      // The charged amount is server-computed; no client price is shown here
      // because bundled display defaults may differ from the live rules.
      get().addNotification("success", "🚁 New drone purchased");
    },

    sendDrone: async (missionId: string, droneId: string) => {
      const state = get();
      const drone = state.drones.fleet.find((d) => d.id === droneId);
      if (!drone || drone.status !== "idle") return;

      // Generate missions to find the one with matching id (client-side
      // pre-check only; the server resolves the mission itself).
      const missions = generateDroneMissionsFromState(state);
      const mission = missions.find((m) => m.id === missionId);
      if (!mission) return;

      // Phase 6: server-authoritative drone mission start. Server validates
      // drone state, computes fuel cost with efficiency upgrade, checks money
      // affordability, computes deliveryTicks with speed upgrade, and returns
      // the authoritative post-start state. Client applies exactly what the
      // server says. T4: only identifiers are sent.
      const validation = await validateWithServer("start_drone_mission", {
        missionId,
        droneId,
      });
      if (!validation.approved) {
        soundEngine.play("error", "building");
        console.error(`[sendDrone] server rejected: ${validation.error}`);
        get().addNotification("error", friendlyDroneError(validation.error));
        return;
      }

      const corrected = validation.correctedState;
      const serverDrones = readServerDrones(corrected);
      if (typeof corrected?.money !== "number" || !serverDrones) {
        soundEngine.play("error", "building");
        get().addNotification(
          "error",
          "Drone mission could not be confirmed by server. Please retry.",
        );
        return;
      }

      set({
        money: corrected.money,
        drones: serverDrones,
      });
      soundEngine.play("buttonClick", "building");
    },

    upgradeDrone: async (droneId: string, type: DroneUpgradeType) => {
      const drone = get().drones.fleet.find((d) => d.id === droneId);
      if (!drone) return;

      // Server owns the upgrade price table and the max-level cap.
      const validation = await validateWithServer("upgrade_drone", {
        droneId,
        upgradeType: type,
      });
      if (!validation.approved) {
        soundEngine.play("error", "building");
        get().addNotification("error", friendlyDroneError(validation.error));
        return;
      }

      const corrected = validation.correctedState;
      const serverDrones = readServerDrones(corrected);
      if (!serverDrones || typeof corrected?.money !== "number") {
        soundEngine.play("error", "building");
        get().addNotification(
          "error",
          "Drone upgrade could not be confirmed by server. Please retry.",
        );
        return;
      }

      set({ money: corrected.money, drones: serverDrones });
      soundEngine.play("buildingPlaced", "building");
    },

    collectDrone,

    /**
     * Collect every drone whose mission finished by the last applied server
     * tick (the client never advances gameTick itself). Sequential so each
     * request's CAS base is the previous request's write.
     */
    collectCompletedDrones: async () => {
      const { drones, gameTick } = get();
      const ready = drones.fleet.filter(
        (d) =>
          d.status === "delivering" &&
          d.missionEndTick > 0 &&
          gameTick >= d.missionEndTick &&
          !collectInFlight.has(d.id),
      );
      // Intentionally sequential: each collect must see the previous
      // request's persisted state_version (CAS), so no Promise.all here.
      await ready.reduce<Promise<unknown>>(
        (prev, d) => prev.then(() => collectDrone(d.id)),
        Promise.resolve(),
      );
    },

    generateDroneMissions: () => {
      return generateDroneMissionsFromState(get());
    },
  };
}

/** Test-only: reset module-level collect throttling. */
export function _resetDroneCollectStateForTests(): void {
  collectInFlight.clear();
  collectRetryAfter.clear();
}
