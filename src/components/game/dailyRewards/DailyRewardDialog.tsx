'use client';

import { X } from 'lucide-react';
import { ModalShell, ModalTitle, ModalClose } from '@/components/ui/modal-shell';
import DailyRewardsPanel from '@/components/game/DailyRewardsPanel';

interface DailyRewardDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Login popup for today's daily reward. Opened by GameShell when
 * useDailyLoginCheck reports a claimable reward; the panel inside uses the
 * same server-owned schedule and claim action as the Daily Rewards tab.
 */
export function DailyRewardDialog({ open, onOpenChange }: DailyRewardDialogProps) {
  return (
    <ModalShell
      open={open}
      onClose={() => onOpenChange(false)}
      overlayClassName="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-3 sm:p-6"
      contentClassName="relative w-full max-w-5xl max-h-[90vh] overflow-y-auto game-scrollbar rounded-2xl border border-premium/40 bg-background p-4 sm:p-6 shadow-[0_0_40px_rgba(236,72,153,0.25)] focus:outline-none"
    >
      <ModalTitle className="sr-only">Daily reward</ModalTitle>
      <ModalClose
        className="absolute right-3 top-3 rounded-md p-1.5 text-subtle hover:text-premium focus-visible:outline focus-visible:outline-2 focus-visible:outline-premium"
        aria-label="Close daily reward"
      >
        <X className="h-4 w-4" aria-hidden="true" />
      </ModalClose>
      <DailyRewardsPanel />
    </ModalShell>
  );
}
