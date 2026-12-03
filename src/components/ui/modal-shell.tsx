'use client';

/**
 * ModalShell — accessible modal frame shared by game and admin overlays.
 *
 * Thin wrapper over Radix Dialog primitives that keeps each modal's own
 * visual classes while providing:
 *   - focus moved into the modal on open and trapped while open
 *   - focus returned to the trigger on close
 *   - Escape and outside-click close via `onClose`
 *   - body scroll lock + inert background for screen readers
 *
 * The overlay doubles as the positioning container (Radix supports a
 * Content nested inside Overlay), so existing "fixed inset-0 flex
 * items-center" layouts carry over unchanged.
 *
 * Consumers must label the dialog with <ModalTitle asChild> around their
 * visible heading, or render <ModalTitle className="sr-only">.
 */
import type { ComponentProps, ReactNode } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';

export const ModalTitle = DialogPrimitive.Title;
export const ModalClose = DialogPrimitive.Close;

export interface ModalShellProps {
  open: boolean;
  onClose: () => void;
  /** Classes for the full-screen backdrop / positioning container. */
  overlayClassName: string;
  /** Classes for the modal panel itself. */
  contentClassName: string;
  /** Override initial focus (e.g. focus a search input). */
  onOpenAutoFocus?: ComponentProps<typeof DialogPrimitive.Content>['onOpenAutoFocus'];
  children: ReactNode;
}

export function ModalShell({
  open,
  onClose,
  overlayClassName,
  contentClassName,
  onOpenAutoFocus,
  children,
}: ModalShellProps) {
  return (
    <DialogPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className={overlayClassName}>
          <DialogPrimitive.Content
            aria-describedby={undefined}
            className={contentClassName}
            onOpenAutoFocus={onOpenAutoFocus}
          >
            {children}
          </DialogPrimitive.Content>
        </DialogPrimitive.Overlay>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
