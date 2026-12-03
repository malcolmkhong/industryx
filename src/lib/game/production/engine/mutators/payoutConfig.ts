// Server-authoritative payout-config mutation (auto-collect setting).
//
// Assumes validator verified: payoutConfig exists and `autoCollect` is a
// boolean. Only the `autoCollect` flag changes; interval, last payout tick
// and counters stay server-owned and untouched. Pending payouts are NOT
// collected by enabling auto-collect (same as the old client toggle);
// they stay claimable through collect_payout.

import type { ServerGameData } from "../../../shared/types/types";

export interface SetPayoutAutoCollectMutationInput {
  autoCollect: boolean;
}

export function applySetPayoutAutoCollectMutation(
  input: SetPayoutAutoCollectMutationInput,
  state: Pick<ServerGameData, "payoutConfig">,
): Pick<ServerGameData, "payoutConfig"> {
  return {
    payoutConfig: { ...state.payoutConfig, autoCollect: input.autoCollect },
  };
}
