import type { IconComponent } from "@/lib/editor-actions/types";
import { t } from "@/lib/i18n/t-core";
import {
  CopyIcon,
  FileDownIcon,
  FileTextIcon,
  GlobeIcon,
  ShareIcon,
} from "@/lib/icons";
import type { SendCopyKind } from "@/lib/platform/send-copy";

/** Send a Copy's icons, by item (P2.8+): ⋯'s submenu and the phone sheet. */
export const SEND_COPY_ICONS: Record<SendCopyKind, IconComponent> = {
  md: FileTextIcon,
  html: GlobeIcon,
  tinydoc: FileDownIcon,
  copyMarkdown: CopyIcon,
  share: ShareIcon,
};

/** Send a Copy's item labels (details spec §8.1). */
export function sendCopyLabel(kind: SendCopyKind): string {
  switch (kind) {
    case "md":
      return t("menus.sendCopy.markdown", "Markdown (.md)…");
    case "html":
      return t("menus.sendCopy.html", "Web Page (.html)…");
    case "tinydoc":
      return t("menus.sendCopy.tinydoc", "TinyDocy Document (.tinydoc)…");
    case "copyMarkdown":
      return t("menus.sendCopy.copyMarkdown", "Copy as Markdown");
    case "share":
      return t("menus.sendCopy.share", "Share…");
  }
}

export const sendCopyTitle = () => t("menus.sendCopy.title", "Send a Copy");
/** The phone sheet's section heading (sentence case, as its others). */
export const sendCopySection = () => t("menus.sendCopy.section", "Send a copy");
export const sendCopyPrint = () =>
  t("menus.sendCopy.print", "Print or Save as PDF…");
/** The note under the items: a copy is a snapshot. */
export const sendCopyNote = () =>
  t("menus.sendCopy.note", "A copy won't get your later changes.");
