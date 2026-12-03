import { useEffect, useRef, useState } from 'react';
import { useDailyRewardSchedule } from './useDailyRewardSchedule';

// Opens the daily reward dialog once per mount when today's reward is
// claimable. "Claimable" comes from the shared rule
// `getClaimableDailyReward` (the server validator uses the same function):
// server-owned `loginStreak` + today's UTC date from the server clock
// sample. The check waits until the server date is known, then runs once.
export function useDailyLoginCheck(): {
  dailyRewardDialogOpen: boolean;
  setDailyRewardDialogOpen: React.Dispatch<React.SetStateAction<boolean>>;
} {
  const [dailyRewardDialogOpen, setDailyRewardDialogOpen] = useState(false);
  const { schedule } = useDailyRewardSchedule();
  const status = schedule.status;
  const hasCheckedDailyLogin = useRef(false);

  useEffect(() => {
    if (hasCheckedDailyLogin.current) return () => {};
    // Server date not known yet: decide once it is.
    if (status === 'time_unavailable') return () => {};
    if (status !== 'claimable') {
      hasCheckedDailyLogin.current = true;
      return () => {};
    }
    // Mark checked only when the timer fires: under StrictMode the first
    // effect run is cleaned up (timer cleared) and must not block the rerun.
    const timer = setTimeout(() => {
      hasCheckedDailyLogin.current = true;
      setDailyRewardDialogOpen(true);
    }, 500);
    return () => clearTimeout(timer);
  }, [status]);

  return { dailyRewardDialogOpen, setDailyRewardDialogOpen };
}
