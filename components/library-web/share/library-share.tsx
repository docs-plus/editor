"use client";

/**
 * Sharing an open document from My documents (W10; web library §8): one
 * lazy chunk, loaded only while `NEXT_PUBLIC_LIBRARY_SHARING=1`.
 *
 * - **Writer tab only:** the share runs in the tab that edits the document
 *   (the lease's writer, or every tab without Web Locks). A mirror shows
 *   nothing and syncs through the writer, so two tabs never hold two
 *   sockets for one document.
 * - The flow is desktop's (`useLiveShare`), over the in-page share host.
 * - Consent is a dialog here; the host waits for its answer.
 */
import "./share.css";

import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";

import { useLiveShare } from "@/components/desktop/share/use-live-share";
import { sandboxOrigin } from "@/lib/library/copy-protocol";
import type { LibrarySharing } from "@/lib/platform/web/library/library-sharing";
import { detectEngine } from "@/lib/platform/web/library/storage-health";
import type {
  LeaseRole,
  WebDocSession,
} from "@/lib/platform/web/library/web-doc-session";
import type { WebConsentDetails } from "@/lib/platform/web/library/web-share-host";
import type { JoinTarget } from "@/lib/sharing/library-join";

import { isStandalone } from "../standalone";
import { joinFailure, stopWithKeyOutcome } from "./share-copy";
import {
  JoinDialog,
  SaveStopKeyDialog,
  ShareConsentDialog,
  StopWithKeyDialog,
} from "./share-dialogs";
import { WebShareControl } from "./web-share-control";

const noop = () => () => {};

/** This tab's lease role for the document, or null before it's open. */
function useLeaseRole(session: WebDocSession, docId: string): LeaseRole | null {
  const [lease, setLease] = useState<ReturnType<WebDocSession["lease"]>>(null);
  useEffect(() => {
    const handle = session.open(docId);
    setLease(session.lease(docId));
    return () => {
      setLease(null);
      handle.release();
    };
  }, [session, docId]);
  return useSyncExternalStore(
    lease?.subscribe ?? noop,
    () => lease?.getState().role ?? null,
    () => null,
  );
}

/** A Safari tab (not the installed app): §8.3's 7-day line applies. */
function safariTab(): boolean {
  return detectEngine(navigator.userAgent) === "webkit" && !isStandalone();
}

type Asking = { details: WebConsentDetails; answer: (ok: boolean) => void };

export function LibraryShare({
  sharing,
  session,
  docId,
  title,
  phone,
  onOpen,
  onJoinCancelled,
}: {
  sharing: LibrarySharing;
  session: WebDocSession;
  docId: string;
  title: string;
  phone: boolean;
  onOpen: (id: string) => void;
  onJoinCancelled?: (id: string) => void;
}) {
  const role = useLeaseRole(session, docId);
  const writes = role === "writer" || role === "solo";
  return writes ? (
    <WriterShare
      sharing={sharing}
      session={session}
      docId={docId}
      title={title}
      phone={phone}
      onOpen={onOpen}
      onJoinCancelled={onJoinCancelled}
    />
  ) : null;
}

function WriterShare({
  sharing,
  session,
  docId,
  title,
  phone,
  onOpen,
  onJoinCancelled,
}: {
  sharing: LibrarySharing;
  session: WebDocSession;
  docId: string;
  title: string;
  phone: boolean;
  onOpen: (id: string) => void;
  onJoinCancelled?: (id: string) => void;
}) {
  const { host, live: liveAssets } = sharing;
  const live = useLiveShare(
    host,
    session,
    docId,
    onOpen,
    liveAssets,
    onJoinCancelled,
  );
  const [asking, setAsking] = useState<Asking | null>(null);
  const [keyOpen, setKeyOpen] = useState(false);
  const [terms] = useState(() => {
    const origin = sandboxOrigin();
    return origin ? `${origin}/privacy` : null;
  });

  useEffect(() => {
    let pending: Asking | null = null;
    host.setConsent(
      (details) =>
        new Promise<boolean>((resolve) => {
          pending = {
            details,
            answer: (ok) => {
              pending = null;
              setAsking(null);
              resolve(ok);
            },
          };
          setAsking(pending);
        }),
    );
    return () => {
      host.setConsent(null);
      // Unmounted while asking: nothing is shared.
      pending?.answer(false);
    };
  }, [host]);

  const readKey = useCallback(() => host.stopKey(docId), [host, docId]);
  const stopKey = useMemo(
    () => ({
      state: () => host.stopKeyState(docId),
      open: () => setKeyOpen(true),
      dismiss: () => host.setStopKeyState(docId, null),
    }),
    [host, docId],
  );

  return (
    <>
      <WebShareControl
        live={live}
        title={title}
        phone={phone}
        stopKey={stopKey}
      />
      <ShareConsentDialog
        details={asking?.details ?? null}
        safariTab={asking ? safariTab() : false}
        termsHref={terms}
        onAnswer={(ok) => asking?.answer(ok)}
      />
      <SaveStopKeyDialog
        open={keyOpen}
        title={title}
        readKey={readKey}
        onSaved={() => void host.setStopKeyState(docId, "saved")}
        onClose={() => setKeyOpen(false)}
      />
    </>
  );
}

/** "Stop a link with a key…" (Q2 = a), from the This browser card. */
export function LibraryStopWithKey({
  sharing,
  open,
  onClose,
}: {
  sharing: LibrarySharing;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <StopWithKeyDialog
      open={open}
      onClose={onClose}
      onStop={async (text) =>
        stopWithKeyOutcome(await sharing.host.stopWithKey(text))
      }
    />
  );
}

/**
 * Join (W10, §8.1): the link the library page read from its fragment,
 * asked about before anything is stored. Add records the share and opens
 * the document, which then syncs from the server (Joining).
 */
export function LibraryJoin({
  sharing,
  link,
  onJoined,
  onClose,
}: {
  sharing: LibrarySharing;
  link: JoinTarget;
  onJoined: (docId: string) => void;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const add = async () => {
    setBusy(true);
    setError(null);
    try {
      const joined = await sharing.host.join(link);
      if (joined.ok) {
        onJoined(joined.value.docId);
        onClose();
      } else setError(joinFailure(joined.error.code));
    } catch {
      setError(joinFailure("server_error"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <JoinDialog
      role={link.role}
      busy={busy}
      error={error}
      onAdd={() => void add()}
      onCancel={onClose}
    />
  );
}
