"use client";

/**
 * Presence (P4.7; details spec §8.2): the avatar row (up to 4, then "+N")
 * and its People list, with "Names aren't verified.", Go to and the
 * server's viewer marks. "View only" shows when you hold a view link.
 *
 * It reads the coarse presence store, never the editor's state: a caret
 * moving re-renders nothing here, and the toolbar never subscribes to it.
 * Names are cleaned by `lib/presence/people.ts` (F2) and rendered as text.
 * Joins and leaves aren't announced (§8.2).
 */
import "./presence.css";

import type { Editor } from "@tiptap/core";
import { useMemo, useState, useSyncExternalStore } from "react";

import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { announce } from "@/lib/announce";
import { EyeIcon } from "@/lib/icons";
import { goToPerson } from "@/lib/presence/go-to-person";
import { avatarRow, initial, rowLabel } from "@/lib/presence/people";
import {
  createPresenceStore,
  type PresenceSource,
} from "@/lib/presence/presence-store";

function Avatar({
  name,
  color,
  viewer = false,
}: {
  name: string;
  color: string;
  viewer?: boolean;
}) {
  return (
    <span
      className="presence-avatar"
      style={{ backgroundColor: color }}
      data-viewer={viewer ? "" : undefined}
      aria-hidden="true"
    >
      {initial(name)}
      {viewer ? <EyeIcon className="presence-avatar-badge" /> : null}
    </span>
  );
}

export function PresenceBar({
  source,
  editor,
  side = "bottom",
}: {
  source: PresenceSource;
  editor: Editor | null;
  /** Where the People list opens: below a title bar, above a status row. */
  side?: "top" | "bottom";
}) {
  // Listens to awareness only while subscribed (no teardown needed).
  const store = useMemo(() => createPresenceStore(source), [source]);
  const presence = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  const [open, setOpen] = useState(false);
  const { shown, overflow } = avatarRow(presence);
  const total = presence.people.length + presence.more;

  if (total === 0 && !presence.readOnly) return null;

  const goTo = (clientId: number, label: string) => {
    if (editor && goToPerson(editor, source.awareness, clientId)) {
      setOpen(false);
      return;
    }
    announce(`${label}'s cursor isn't in the document right now.`);
  };

  return (
    <div className="presence-bar" data-presence="">
      {presence.readOnly ? (
        <span className="presence-view-only">
          <EyeIcon aria-hidden="true" />
          View only
        </span>
      ) : null}
      {total > 0 ? (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger
            render={
              <button
                type="button"
                className="presence-row"
                aria-label={`${rowLabel(presence)}. Show people`}
              />
            }
          >
            {shown.map((person) => (
              <Avatar
                key={person.clientId}
                name={person.name}
                color={person.color}
                viewer={person.viewer}
              />
            ))}
            {overflow > 0 ? (
              <span className="presence-more" aria-hidden="true">
                +{overflow}
              </span>
            ) : null}
          </PopoverTrigger>
          <PopoverContent align="end" side={side} className="presence-popover">
            <PopoverHeader>
              <PopoverTitle>People</PopoverTitle>
              <PopoverDescription>
                Names aren&apos;t verified.
              </PopoverDescription>
            </PopoverHeader>
            <ul className="presence-list">
              <li className="presence-person">
                <Avatar
                  name={presence.selfLabel}
                  color={presence.selfColor}
                  viewer={presence.readOnly}
                />
                <span className="presence-name">
                  {presence.selfLabel}
                  <span className="presence-role"> (you)</span>
                </span>
              </li>
              {presence.people.map((person) => (
                <li
                  key={person.clientId}
                  className="presence-person"
                  data-viewer={person.viewer ? "" : undefined}
                >
                  <Avatar
                    name={person.name}
                    color={person.color}
                    viewer={person.viewer}
                  />
                  <span className="presence-name">{person.label}</span>
                  {person.viewer ? (
                    <span className="presence-role">Viewer</span>
                  ) : (
                    <button
                      type="button"
                      className="presence-go"
                      disabled={!person.hasCursor}
                      aria-label={`Go to ${person.label}`}
                      onClick={() => goTo(person.clientId, person.label)}
                    >
                      Go to
                    </button>
                  )}
                </li>
              ))}
            </ul>
            {presence.more > 0 ? (
              <p className="presence-note">And {presence.more} more.</p>
            ) : null}
          </PopoverContent>
        </Popover>
      ) : null}
    </div>
  );
}
