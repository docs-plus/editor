import "./library-web.css";

import type { ReactNode } from "react";

/**
 * The library page's first paint (web library §7.3, W4): the sidebar's
 * frame and an empty main area, server-rendered, so nothing jumps when
 * `LibraryRoot` arrives. No storage, no script of its own.
 */
export function LibrarySkeleton({ children }: { children?: ReactNode }) {
  return (
    <div className="lw-shell" data-library-skeleton="">
      <nav className="lw-sidebar" aria-label="My documents">
        <div className="lw-sidebar-head">
          <p className="lw-heading">My documents</p>
          <p className="lw-muted">Stored in this browser</p>
        </div>
      </nav>
      <main className="lw-main">{children}</main>
    </div>
  );
}
