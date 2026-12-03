"use client";

/**
 * ConnectAllDialog — confirmation modal for "Connect All Routes".
 *
 * Extracted from TransportPanel (decomposition, behavior-preserving
 * visuals). Built on Radix Dialog for focus trap, Escape, outside-click
 * and focus return; framer-motion keeps the original enter/exit motion.
 *
 * Purely presentational: the caller owns the route list and the
 * confirm action (which goes through the server-validated store action).
 */
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { AnimatePresence, motion } from "framer-motion";
import { ArrowRight, Link2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GameIcon } from "@/components/icons";
import { TRANSPORT_DEFS } from "@/lib/game/config/configCache";
import { formatNumber } from "@/lib/game/state/store";
import type {
  ResourceType,
  TransportType,
} from "@/lib/game/shared/types/types";

export interface ConnectAllRoute {
  from: string;
  to: string;
  resource: ResourceType;
  fromName: string;
  toName: string;
  resName: string;
}

export interface ConnectAllDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void;
  routes: ConnectAllRoute[];
  totalCost: number;
  canAfford: boolean;
  transportType: TransportType;
}

const PREVIEW_LIMIT = 20;

export function ConnectAllDialog({
  open,
  onClose,
  onConfirm,
  routes,
  totalCost,
  canAfford,
  transportType,
}: ConnectAllDialogProps) {
  const def = TRANSPORT_DEFS[transportType];

  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <AnimatePresence>
        {open && (
          <DialogPrimitive.Portal forceMount>
            <DialogPrimitive.Overlay asChild forceMount>
              <motion.div
                className="fixed inset-0 z-50 flex items-center justify-center bg-black/60"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.18 }}
              >
                <DialogPrimitive.Content
                  asChild
                  forceMount
                  aria-describedby={undefined}
                >
                  <motion.div
                    className="bg-card rounded-xl border border-brand/50 p-6 max-w-md w-full mx-4 shadow-[0_0_40px_rgba(34,211,238,0.15)] focus:outline-none"
                    initial={{ scale: 0.95, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0.95, opacity: 0 }}
                    transition={{ duration: 0.18 }}
                  >
                    <div className="flex items-center gap-2 mb-4">
                      <Link2 className="w-5 h-5 text-brand" aria-hidden="true" />
                      <DialogPrimitive.Title asChild>
                        <h3 className="text-base font-bold text-brand">
                          Connect All Routes
                        </h3>
                      </DialogPrimitive.Title>
                    </div>
                    <p className="text-xs text-subtle mb-3">
                      This will create{" "}
                      <span className="text-brand font-bold">
                        {routes.length}
                      </span>{" "}
                      transport lines using{" "}
                      {def && (
                        <GameIcon
                          icon={def.icon}
                          size={14}
                          className="inline-flex"
                        />
                      )}{" "}
                      {def?.name ?? transportType} (cheapest).
                    </p>
                    <div className="bg-background rounded-lg p-3 mb-4 max-h-40 overflow-y-auto game-scrollbar">
                      {routes.slice(0, PREVIEW_LIMIT).map((r, i) => (
                        <div
                          key={`${r.from}-${r.to}-${r.resource}`}
                          className="flex items-center gap-1.5 text-[10px] text-subtle py-0.5"
                        >
                          <span className="text-muted-label">{i + 1}.</span>
                          <span>{r.fromName}</span>
                          <ArrowRight
                            className="w-2.5 h-2.5 text-brand"
                            aria-label="to"
                          />
                          <span>{r.resName}</span>
                          <ArrowRight
                            className="w-2.5 h-2.5 text-brand"
                            aria-label="to"
                          />
                          <span>{r.toName}</span>
                        </div>
                      ))}
                      {routes.length > PREVIEW_LIMIT && (
                        <div className="text-[10px] text-muted-label mt-1">
                          ...and {routes.length - PREVIEW_LIMIT} more
                        </div>
                      )}
                    </div>
                    <div className="flex items-center justify-between mb-4">
                      <span className="text-xs text-subtle">Total Cost:</span>
                      <span
                        className={`text-sm font-bold font-mono ${canAfford ? "text-success" : "text-danger"}`}
                      >
                        ${formatNumber(totalCost)}
                      </span>
                    </div>
                    <div className="flex gap-3">
                      <DialogPrimitive.Close asChild>
                        <Button
                          variant="outline"
                          size="sm"
                          className="flex-1 h-8 text-xs border-muted-label text-subtle hover:bg-muted-label"
                        >
                          Cancel
                        </Button>
                      </DialogPrimitive.Close>
                      <Button
                        size="sm"
                        className="flex-1 h-8 text-xs bg-brand hover:bg-brand text-white"
                        onClick={onConfirm}
                        disabled={!canAfford || routes.length === 0}
                      >
                        <Link2 className="w-3.5 h-3.5 mr-1" aria-hidden="true" />
                        Connect All
                      </Button>
                    </div>
                  </motion.div>
                </DialogPrimitive.Content>
              </motion.div>
            </DialogPrimitive.Overlay>
          </DialogPrimitive.Portal>
        )}
      </AnimatePresence>
    </DialogPrimitive.Root>
  );
}
