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
 *
 * Phones (below 768 px, M26; phones design §2): the row collapses to one
 * avatar and a count, a 44 px target, and the People list opens in a
 * bottom sheet with 44 px Go to buttons.
 */
import "./presence.css";

import type { Editor } from "@tiptap/core";
import {
  type ReactNode,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";

import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import { announce } from "@/lib/announce";
import { EyeIcon } from "@/lib/icons";
import { goToPerson } from "@/lib/presence/go-to-person";
import { avatarRow, initial, rowLabel } from "@/lib/presence/people";
import {
  createPresenceStore,
  type PresenceSnapshot,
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

/** The phone bar's boundary (phones design §4): the row collapses below it. */
const PHONE = "(max-width: 767.98px)";

function subscribePhone(onChange: () => void): () => void {
  const query = window.matchMedia?.(PHONE);
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

function usePhone(): boolean {
  return useSyncExternalStore(
    subscribePhone,
    () => window.matchMedia?.(PHONE).matches ?? false,
    () => false,
  );
}

/** You first, then everyone else with Go to or "Viewer" (§8.2). */
function PeopleList({
  presence,
  goTo,
}: {
  presence: PresenceSnapshot;
  goTo: (clientId: number, label: string) => void;
}) {
  return (
    <>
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
    </>
  );
}

/**
 * While the sheet is open the page behind it is inert (the sheet is
 * portalled to `body`), as the phone bar's sheets do: Tab and screen
 * readers stay in it.
 */
function usePageInert(editor: Editor | null, open: boolean) {
  useEffect(() => {
    if (!open || !editor || editor.isDestroyed) return;
    const dom = editor.view.dom as HTMLElement;
    const page = dom.closest<HTMLElement>(".app-shell") ?? dom;
    page.inert = true;
    return () => {
      page.inert = false;
    };
  }, [editor, open]);
}

/**
 * Phones: one avatar and the count of everyone else, opening the People
 * sheet. The sheet holds no field, so it doesn't ride the keyboard.
 */
function PhonePeople({
  presence,
  total,
  open,
  setOpen,
  list,
  editor,
}: {
  presence: PresenceSnapshot;
  total: number;
  open: boolean;
  setOpen: (open: boolean) => void;
  list: ReactNode;
  editor: Editor | null;
}) {
  usePageInert(editor, open);
  const first = presence.people[0];
  const others = total - 1;
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      {/* The trigger carries aria-expanded and aria-haspopup. */}
      <SheetTrigger
        render={
          <button
            type="button"
            className="presence-row presence-row--phone"
            aria-label={`${rowLabel(presence)}. Show people`}
          />
        }
      >
        {first ? (
          <Avatar name={first.name} color={first.color} viewer={first.viewer} />
        ) : null}
        {others > 0 ? (
          <span className="presence-more" aria-hidden="true">
            +{others}
          </span>
        ) : null}
      </SheetTrigger>
      <SheetContent keyboard={false} className="presence-sheet">
        <SheetHeader>
          <SheetTitle className="presence-sheet-title">People</SheetTitle>
          <SheetClose className="presence-sheet-done">Done</SheetClose>
        </SheetHeader>
        <div className="presence-sheet-body">
          <SheetDescription className="presence-note">
            Names aren&apos;t verified.
          </SheetDescription>
          {list}
        </div>
      </SheetContent>
    </Sheet>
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
  const phone = usePhone();
  const surface = phone ? "sheet" : "popover";
  // Open on one surface. Never reopens by itself (#370 review): the list
  // closes when everyone leaves (the bar renders nothing) or the window
  // crosses the phone boundary, so the next joiner can't pop a modal
  // sheet open and take focus.
  const [openOn, setOpenOn] = useState<typeof surface | null>(null);
  const { shown, overflow } = avatarRow(presence);
  const total = presence.people.length + presence.more;
  if (openOn && (openOn !== surface || total === 0)) setOpenOn(null);
  const open = openOn === surface;
  const setOpen = (next: boolean) => setOpenOn(next ? surface : null);

  if (total === 0 && !presence.readOnly) return null;

  const goTo = (clientId: number, label: string) => {
    if (editor && goToPerson(editor, source.awareness, clientId)) {
      setOpen(false);
      return;
    }
    announce(`${label}'s cursor isn't in the document right now.`);
  };

  const list = <PeopleList presence={presence} goTo={goTo} />;

  return (
    <div
      className="presence-bar"
      data-presence=""
      data-phone={phone ? "" : undefined}
    >
      {presence.readOnly ? (
        <span className="presence-view-only">
          <EyeIcon aria-hidden="true" />
          View only
        </span>
      ) : null}
      {total > 0 && phone ? (
        <PhonePeople
          presence={presence}
          total={total}
          open={open}
          setOpen={setOpen}
          list={list}
          editor={editor}
        />
      ) : null}
      {total > 0 && !phone ? (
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
            {list}
          </PopoverContent>
        </Popover>
      ) : null}
    </div>
  );
}
