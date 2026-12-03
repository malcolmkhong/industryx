// Server-authoritative validator for `set_payout_auto_collect`.
//
// `payoutConfig` is server-owned (not in the sync allow-list), so the
// auto-collect setting can only change through this action. The payload
// carries the desired value (not "toggle") so a retried / duplicated
// request is idempotent.

import { applySetPayoutAutoCollectMutation } from "../mutators/payoutConfig";
import type { ServerGameData } from "../../../shared/types/types";

export function validateSetPayoutAutoCollectAction(
  autoCollect: unknown,
  state: Partial<ServerGameData>,
): {
  valid: boolean;
  error?: string;
  correctedState?: Partial<ServerGameData>;
} {
  if (typeof autoCollect !== "boolean") {
    return { valid: false, error: "Missing 'autoCollect' boolean in payload" };
  }
  const cfg = state.payoutConfig as unknown;
  if (cfg === null || typeof cfg !== "object" || Array.isArray(cfg)) {
    // Fail closed: never invent a payout config.
    return { valid: false, error: "Payout configuration missing on server state" };
  }
  if (typeof (cfg as Record<string, unknown>).autoCollect !== "boolean") {
    return { valid: false, error: "Payout configuration is invalid on server state" };
  }
  return {
    valid: true,
    correctedState: applySetPayoutAutoCollectMutation(
      { autoCollect },
      { payoutConfig: state.payoutConfig as ServerGameData["payoutConfig"] },
    ),
  };
}
