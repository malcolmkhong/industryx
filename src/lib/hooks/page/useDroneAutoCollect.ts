import { useEffect } from "react";
import { useGameStore } from "@/lib/game/state/store";

type DroneCollectView = {
  gameTick: number;
  drones: { fleet: ReadonlyArray<{ status: string; missionEndTick: number }> };
};

/** True when some drone's mission ended by the last applied server tick. */
export function hasCollectableDrone(state: DroneCollectView): boolean {
  return state.drones.fleet.some(
    (d) =>
      d.status === "delivering" &&
      d.missionEndTick > 0 &&
      state.gameTick >= d.missionEndTick,
  );
}

/**
 * Credits finished drone missions through the server `collect_drone`
 * action (rewards are resolved and paid server-side). Mounted once in the
 * game shell so deliveries complete whether or not the drone panel is
 * open. Uses a store subscription (no re-render, no polling loop): the
 * check re-runs only when the store changes, i.e. when a new server tick
 * is applied. `collectCompletedDrones` de-duplicates in-flight requests
 * and backs off after a rejection.
 */
export function useDroneAutoCollect(): void {
  useEffect(() => {
    let running = false;
    const maybeCollect = (state: ReturnType<typeof useGameStore.getState>) => {
      if (running || !state.hydrated || !hasCollectableDrone(state)) return;
      running = true;
      void state
        .collectCompletedDrones()
        .catch((err: unknown) => {
          console.warn("[useDroneAutoCollect] collect failed:", err);
        })
        .finally(() => {
          running = false;
        });
    };
    maybeCollect(useGameStore.getState());
    return useGameStore.subscribe(maybeCollect);
  }, []);
}
