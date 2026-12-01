import type { IconComponent } from "@/lib/editor-actions/types";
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
