// Inline: translate server technical error → user-friendly text.
export function friendlyDroneError(serverError: string | undefined): string {
  const e = serverError ?? "";
  if (e.includes("not found in fleet"))
    return "Drone not found. Please refresh.";
  if (e.includes("not idle")) return "Drone is busy with another mission.";
  if (e.includes("Invalid missionId format"))
    return "That mission is not available.";
  if (e.includes("Not enough money for drone fuel"))
    return "Not enough money for drone fuel.";
  if (e.includes("Not enough money to buy drone"))
    return "Not enough money to buy a drone.";
  if (e.includes("Not enough money for drone upgrade"))
    return "Not enough money for this drone upgrade.";
  if (e.includes("fleet limit reached")) return "Drone fleet is at maximum size.";
  if (e.includes("already at max level"))
    return "This drone upgrade is already at max level!";
  return e || "Drone mission could not be started. Please try again.";
}
