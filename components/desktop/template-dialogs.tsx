"use client";

/**
 * The template dialogs (onboarding design §3.4, §3.6, §2.5, §5.3; TM1), one
 * lazy desktop chunk:
 * - **New from Template**: a filter (a combobox over a listbox, focus never
 *   leaves it), Your templates and Starters, and a read-only preview of the
 *   selected template with its variables filled for today. No editor is
 *   mounted.
 * - **Save as Template**: the name, what is copied, "Enter a name." inline.
 * - **Manage Templates**: your templates, to open or move to the Trash.
 */
import type { JSONContent } from "@tiptap/core";
import { useEffect, useId, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import type { DocumentEntry } from "@/lib/platform/document-index";
import { pickSelected } from "@/lib/templates/recent";
import { STARTERS } from "@/lib/templates/starters";
import { instantiateTemplate } from "@/lib/templates/variables";

import { renderPreview } from "./file-actions";
import type { TemplateSource } from "./templates";

type Row = {
  key: string;
  label: string;
  group: "yours" | "starters";
  source: TemplateSource;
};

/** Lower case without accents (the same folding as Quick Open). */
const fold = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();

export function TemplatePicker({
  templates,
  recent,
  loadContent,
  onCreate,
  onEditCopy,
  onManage,
  onClose,
}: {
  templates: readonly DocumentEntry[];
  /** Recently used keys (`recentTemplates`), first selected when present. */
  recent: readonly string[];
  loadContent: (source: TemplateSource) => Promise<JSONContent | null>;
  onCreate: (source: TemplateSource) => void;
  onEditCopy: (starterId: string) => void;
  onManage: () => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const listId = useId();
  const rows = useMemo<Row[]>(
    () => [
      ...templates.map(
        (template): Row => ({
          key: template.id,
          label: template.title || "Untitled",
          group: "yours",
          source: { kind: "template", id: template.id },
        }),
      ),
      ...STARTERS.map(
        (starter): Row => ({
          key: `starter:${starter.id}`,
          label: starter.name,
          group: "starters",
          source: { kind: "starter", id: starter.id },
        }),
      ),
    ],
    [templates],
  );
  const visible = useMemo(() => {
    const needle = fold(query.trim());
    return needle
      ? rows.filter((row) => fold(row.label).includes(needle))
      : rows;
  }, [rows, query]);
  const [active, setActive] = useState<string | null>(null);
  const selected = pickSelected(visible, recent, active);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const at = selected ? visible.indexOf(selected) : -1;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (visible.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = visible[(at + step + visible.length) % visible.length];
      setActive(next.key);
    } else if (event.key === "Enter" && selected) {
      event.preventDefault();
      onCreate(selected.source);
    }
  };

  const optionId = (row: Row) => `${listId}-${row.key.replace(/[^\w-]/g, "")}`;
  const yours = visible.filter((row) => row.group === "yours");
  const starters = visible.filter((row) => row.group === "starters");

  const option = (row: Row) => (
    // biome-ignore lint/a11y/useKeyWithClickEvents: the filter combobox owns the keys (aria-activedescendant, §5.3).
    <div
      key={row.key}
      id={optionId(row)}
      role="option"
      tabIndex={-1}
      aria-selected={row.key === selected?.key}
      className="dk-tpl-option"
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => setActive(row.key)}
      onDoubleClick={() => onCreate(row.source)}
    >
      <bdi dir="auto">{row.label}</bdi>
    </div>
  );

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="lib-dialog dk-tpl-picker"
        showCloseButton={false}
        data-testid="template-picker"
      >
        <DialogTitle>New from Template</DialogTitle>
        <div className="dk-tpl-body">
          <div className="dk-tpl-side">
            <input
              className="dk-tpl-filter"
              role="combobox"
              aria-expanded="true"
              aria-controls={listId}
              aria-activedescendant={selected ? optionId(selected) : undefined}
              aria-label="Filter templates"
              placeholder="Filter templates"
              // biome-ignore lint/a11y/noAutofocus: focus starts in the filter (§3.4).
              autoFocus
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setActive(null);
              }}
              onKeyDown={onKeyDown}
            />
            <div
              id={listId}
              role="listbox"
              aria-label="Templates"
              className="dk-tpl-list"
            >
              {visible.length === 0 ? (
                <p className="dk-tpl-empty">
                  No templates match “{query.trim()}”.
                </p>
              ) : null}
              {query.trim() === "" || yours.length > 0 ? (
                <div role="group" aria-label="Your templates">
                  <p className="dk-tpl-group" aria-hidden="true">
                    Your templates
                  </p>
                  {yours.length > 0 ? (
                    yours.map(option)
                  ) : (
                    <p className="dk-tpl-empty">
                      Save any document as a template with Document › Save as
                      Template….
                    </p>
                  )}
                </div>
              ) : null}
              {starters.length > 0 ? (
                <div role="group" aria-label="Starters">
                  <p className="dk-tpl-group" aria-hidden="true">
                    Starters
                  </p>
                  {starters.map(option)}
                </div>
              ) : null}
            </div>
          </div>
          <TemplatePreview
            source={selected?.source ?? null}
            load={loadContent}
          />
        </div>
        <DialogFooter className="lib-dialog-footer">
          <Button
            variant="ghost"
            className="lib-footer-start"
            onClick={onManage}
          >
            Manage Templates…
          </Button>
          <Button
            variant="outline"
            disabled={selected?.source.kind !== "starter"}
            onClick={() => {
              if (selected?.source.kind === "starter")
                onEditCopy(selected.source.id);
            }}
          >
            Edit a Copy
          </Button>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!selected}
            onClick={() => selected && onCreate(selected.source)}
          >
            Create
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The selected template, filled for today, as static HTML (no editor). */
function TemplatePreview({
  source,
  load,
}: {
  source: TemplateSource | null;
  load: (source: TemplateSource) => Promise<JSONContent | null>;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // The source and loader of this render; the effect runs per template.
  const latest = useRef({ source, load });
  latest.current = { source, load };
  const key = source ? `${source.kind}:${source.id}` : "";
  useEffect(() => {
    let cancelled = false;
    const container = ref.current;
    const { source: current, load: read } = latest.current;
    if (!container || !key || !current) {
      container?.replaceChildren();
      return;
    }
    void read(current)
      .then((json) => {
        if (cancelled || !ref.current) return;
        if (json)
          renderPreview(instantiateTemplate(json, new Date()), ref.current);
        else ref.current.replaceChildren();
      })
      .catch(() => {
        // A template that can't be read or drawn shows no preview.
        if (!cancelled) ref.current?.replaceChildren();
      });
    return () => {
      cancelled = true;
    };
  }, [key]);
  return (
    <div
      ref={ref}
      className="dk-snap-preview dk-tpl-preview tiptap"
      data-testid="template-preview"
      aria-hidden="true"
    />
  );
}

export function SaveTemplateDialog({
  title,
  onSave,
  onClose,
}: {
  /** The document's title, the name's starting value. */
  title: string;
  onSave: (name: string) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(title);
  const [error, setError] = useState(false);
  const errorId = useId();
  const save = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError(true);
      return;
    }
    onClose();
    onSave(trimmed);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="lib-dialog dk-tpl-save"
        showCloseButton={false}
        data-testid="save-template"
      >
        <DialogTitle>
          <bdi dir="auto">{`Save “${title || "Untitled"}” as a template?`}</bdi>
        </DialogTitle>
        <form
          className="dk-tpl-form"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <label className="dk-tpl-name">
            <span>Name</span>
            <input
              // biome-ignore lint/a11y/noAutofocus: the sheet's one field.
              autoFocus
              value={name}
              dir="auto"
              aria-invalid={error || undefined}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => {
                setName(event.target.value);
                setError(false);
              }}
            />
          </label>
          {error ? (
            <p id={errorId} className="dk-tpl-error" role="alert">
              Enter a name.
            </p>
          ) : null}
          <DialogDescription>
            Type {"{{date}}"} or {"{{time}}"} in a template to fill in the date
            or time each time you use it.
          </DialogDescription>
          <p className="dk-tpl-note">
            {"Text, images and tags are copied. Comments aren't."}
          </p>
          <DialogFooter className="lib-dialog-footer">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit">Save Template</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ManageTemplatesDialog({
  templates,
  selectedId,
  onOpen,
  onTrash,
  onClose,
}: {
  templates: readonly DocumentEntry[];
  /** Selected on open (the pill's Show). */
  selectedId?: string | null;
  onOpen: (id: string) => void;
  onTrash: (id: string) => void;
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
        className="lib-dialog dk-tpl-manage"
        showCloseButton={false}
        data-testid="manage-templates"
      >
        <DialogTitle>Templates</DialogTitle>
        {templates.length === 0 ? (
          <div className="dk-tpl-manage-empty">
            <p className="dk-tpl-manage-title">No templates yet</p>
            <DialogDescription>
              Save any document as a template, and it appears here. Starter
              templates are always in New from Template.
            </DialogDescription>
          </div>
        ) : (
          <ul className="dk-tpl-manage-list" aria-label="Your templates">
            {templates.map((template) => (
              <li
                key={template.id}
                data-selected={template.id === selectedId ? "" : undefined}
              >
                <bdi dir="auto" className="dk-tpl-manage-name">
                  {template.title || "Untitled"}
                </bdi>
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`Open “${template.title || "Untitled"}”`}
                  onClick={() => onOpen(template.id)}
                >
                  Open
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={`Move “${template.title || "Untitled"}” to Trash`}
                  onClick={() => onTrash(template.id)}
                >
                  Move to Trash
                </Button>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter className="lib-dialog-footer">
          <Button
            // biome-ignore lint/a11y/noAutofocus: the dialog's way out.
            autoFocus
            onClick={onClose}
          >
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
