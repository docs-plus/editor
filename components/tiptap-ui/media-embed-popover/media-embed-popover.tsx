"use client";

import type { Editor } from "@tiptap/react";
import { useId, useState } from "react";

// --- Tiptap UI ---
import {
  mediaEmbedHint,
  resolveMediaType,
  useMediaEmbed,
} from "@/components/tiptap-ui/media-embed-popover/use-media-embed";
// --- UI ---
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ToolbarButton } from "@/components/ui/toolbar-button";
import { t } from "@/lib/i18n/t-core";
// --- Icons ---
import { MediaEmbedIcon } from "@/lib/icons";

export interface MediaEmbedPopoverProps {
  editor?: Editor | null;
}

export interface MediaEmbedFormProps {
  /** Embeds `url`; returns false when the link is refused. */
  onEmbed: (url: string) => boolean;
  /** Called after a successful embed. */
  onDone: () => void;
}

/** The link field + Embed button, shared by this popover and Insert ▾. */
export function MediaEmbedForm({ onEmbed, onDone }: MediaEmbedFormProps) {
  const [url, setUrl] = useState("");
  const [hasError, setHasError] = useState(false);
  const hintId = useId();

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!resolveMediaType(url) || !onEmbed(url)) {
      setHasError(true);
      return;
    }
    onDone();
  };

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-2">
      <div className="flex items-center gap-1.5">
        <Input
          type="url"
          inputMode="url"
          autoFocus
          autoComplete="off"
          placeholder={t("insert.media.placeholder", "Paste a media link…")}
          aria-label={t("insert.media.url", "Media URL")}
          aria-describedby={hintId}
          aria-invalid={hasError || undefined}
          value={url}
          onChange={(event) => {
            setUrl(event.target.value);
            setHasError(false);
          }}
        />
        <Button type="submit" size="sm" disabled={!url.trim()}>
          {t("insert.media.embed", "Embed")}
        </Button>
      </div>
      <p
        id={hintId}
        className={
          hasError
            ? "m-0 text-xs text-destructive"
            : "m-0 text-xs text-muted-foreground"
        }
      >
        {hasError
          ? t("insert.media.unsupported", "Unsupported link. Use: {hint}.", {
              hint: mediaEmbedHint(),
            })
          : mediaEmbedHint()}
      </p>
    </form>
  );
}

/**
 * Toolbar popover that turns a media URL into an embed node. Pasting the
 * same URL into the document works too; this makes it discoverable.
 */
export function MediaEmbedPopover({
  editor: providedEditor,
}: MediaEmbedPopoverProps) {
  const { isVisible, canEmbed, handleEmbed, label } =
    useMediaEmbed(providedEditor);
  const [isOpen, setIsOpen] = useState(false);

  if (!isVisible) return null;

  return (
    <Popover open={isOpen} onOpenChange={setIsOpen}>
      <PopoverTrigger
        render={
          <ToolbarButton
            type="button"
            disabled={!canEmbed}
            aria-label={label}
            tooltip={label}
            tabIndex={-1}
          />
        }
      >
        <MediaEmbedIcon />
      </PopoverTrigger>
      <PopoverContent aria-label={label} className="w-80">
        <MediaEmbedForm onEmbed={handleEmbed} onDone={() => setIsOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}
