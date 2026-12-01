"use client";

/**
 * One surface for the library's dialogs (phones and tablets §4.5, M21): a
 * centred dialog on wide screens, a sheet on phones. Both are Base UI
 * dialogs, so focus trapping, Esc, the backdrop and focus return are the
 * same; the sheet adds a visible title, a 44 px close button, swipe-down
 * and the safe-area padding, and rides the on-screen keyboard when it
 * holds a field (§4.6).
 *
 * - `bottom`: a bottom sheet (Move to…, a row's menu, rename).
 * - `full`: a full-screen sheet with its field at the top (Quick Open).
 */
import type { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type { ReactNode, RefObject } from "react";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { CloseIcon } from "@/lib/icons";
import { cn } from "@/lib/utils";

export interface LibrarySurfaceProps {
  /** Render as a phone sheet. */
  phone: boolean;
  kind?: "bottom" | "full";
  title: ReactNode;
  /** The dialog's title is for screen readers only (a sheet always shows it). */
  titleHidden?: boolean;
  /** Classes for both forms. */
  className?: string;
  /** False for a sheet with no field: it doesn't ride the keyboard. */
  keyboard?: boolean;
  initialFocus?: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
  /** Extra props for the popup (labels, test ids). */
  popupProps?: Omit<DialogPrimitive.Popup.Props, "className" | "children">;
}

export function LibrarySurface({
  phone,
  kind = "bottom",
  title,
  titleHidden = false,
  className,
  keyboard = true,
  initialFocus,
  onClose,
  children,
  popupProps,
}: LibrarySurfaceProps) {
  const onOpenChange = (open: boolean) => {
    if (!open) onClose();
  };
  if (!phone) {
    return (
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent
          className={className}
          showCloseButton={false}
          initialFocus={initialFocus}
          {...popupProps}
        >
          <DialogTitle className={titleHidden ? "sr-only" : undefined}>
            {title}
          </DialogTitle>
          {children}
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <Sheet open onOpenChange={onOpenChange}>
      <SheetContent
        keyboard={keyboard}
        initialFocus={initialFocus}
        data-phone-sheet={kind}
        // Plain CSS (`library.css`): Tailwind doesn't scan this folder.
        className={cn("lib-phone-sheet", className)}
        {...popupProps}
      >
        <SheetHeader className="lib-sheet-head">
          <SheetTitle className="lib-sheet-title">{title}</SheetTitle>
          <SheetClose className="lib-sheet-close" aria-label="Close">
            <CloseIcon aria-hidden="true" />
          </SheetClose>
        </SheetHeader>
        {children}
      </SheetContent>
    </Sheet>
  );
}
