"use client";

/**
 * The desktop's onboarding dialogs (OB1), one lazy chunk:
 * - **Welcome** (onboarding design §1.1, amending UX §5.1): where documents
 *   live, before the person writes one. One sheet, no steps. Start Writing
 *   has focus; Esc is Explore the Playground.
 * - **Reset the Playground?** (UX §5.3, onboarding §5.2).
 */
import type { TeachingPlatform } from "@/components/document-editor/playground-teaching";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";

/**
 * Where readable backups go (D-A7), as the sheet shows it until the
 * backup folder setting can move it (P2.9b's mirror).
 */
export function backupFolderLabel(platform: TeachingPlatform): string {
  return platform === "win32"
    ? "%USERPROFILE%\\TinyDocy Backups"
    : "~/TinyDocy Backups";
}

export function WelcomeSheet({
  platform,
  onStartWriting,
  onExplore,
  onChangeBackups,
}: {
  platform: TeachingPlatform;
  onStartWriting: () => void;
  onExplore: () => void;
  onChangeBackups: () => void;
}) {
  return (
    <Dialog
      open
      disablePointerDismissal
      onOpenChange={(open) => {
        // Esc is the same as Explore the Playground (§1.1).
        if (!open) onExplore();
      }}
    >
      <DialogContent
        className="lib-dialog dk-welcome"
        showCloseButton={false}
        // The shell places the caret itself (Start Writing: the new title;
        // Explore: the first section), so focus never returns to the page.
        finalFocus={false}
        data-testid="welcome-sheet"
      >
        <DialogTitle>Welcome to TinyDocy</DialogTitle>
        <DialogDescription>
          {
            "Your documents are kept in TinyDocy's library on this computer. A readable copy of each document you change goes to the TinyDocy Backups folder in your home folder. Uninstalling TinyDocy doesn't delete either."
          }
        </DialogDescription>
        <div className="dk-welcome-folder">
          <span>
            Backups: <bdi dir="ltr">{backupFolderLabel(platform)}</bdi>
          </span>
          <Button variant="outline" size="sm" onClick={onChangeBackups}>
            Change…
          </Button>
        </div>
        <p className="dk-welcome-privacy">
          Nothing you write leaves this computer unless you share it or keep
          backups in a cloud folder. Update checks send only the app version and
          your system.
        </p>
        <DialogFooter className="lib-dialog-footer">
          <Button variant="outline" onClick={onExplore}>
            Explore the Playground
          </Button>
          <Button autoFocus onClick={onStartWriting}>
            Start Writing
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ResetPlaygroundDialog({
  onReset,
  onClose,
}: {
  onReset: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="lib-dialog"
        showCloseButton={false}
        data-testid="reset-playground"
      >
        <DialogTitle>Reset the Playground?</DialogTitle>
        <DialogDescription>
          Your changes to it will be replaced with the original.
        </DialogDescription>
        <DialogFooter className="lib-dialog-footer">
          <Button variant="outline" autoFocus onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={() => {
              onClose();
              onReset();
            }}
          >
            Reset
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
