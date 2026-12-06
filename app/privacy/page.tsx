import type { Metadata } from "next";

import { AnalyticsChoice } from "@/components/analytics";
import { OfflineDataControl } from "@/components/pwa";
import { SitePage } from "@/components/site-page";
import {
  OFFLINE_DOC_MAX_AGE_DAYS,
  OFFLINE_MAX_DOCS,
} from "@/lib/offline/local-doc-store";
import { PRIVACY_RETENTION } from "@/lib/privacy-retention";
import { SHARE_ASSET_MAX_AGE_DAYS } from "@/lib/sharing/share-asset-db";
import {
  LIBRARY_HREF,
  PRIVACY_CONTACT,
  REPO_URL,
  SANDBOX_NOTICE,
  SITE_NAME,
} from "@/lib/site-config";

export const metadata: Metadata = {
  title: "Privacy",
  description:
    "What the TinyDocy sandbox, My documents and shared documents store, what Google Analytics sees with your consent, and how to opt out.",
  alternates: { canonical: "/privacy" },
};

function Contact() {
  const { controller, email } = PRIVACY_CONTACT;
  if (controller && email) {
    return (
      <p>
        The controller is {controller}. Contact:{" "}
        <a href={`mailto:${email}`}>{email}</a>.
      </p>
    );
  }
  return (
    <p>
      Questions or requests: open an issue on{" "}
      <a href={`${REPO_URL}/issues`} rel="noopener">
        GitHub
      </a>
      .
    </p>
  );
}

export default function PrivacyPage() {
  return (
    <SitePage>
      <article>
        <h1>Privacy</h1>

        <h2 id="sandbox">Sandbox documents are public</h2>
        <p className="site-page-notice">{SANDBOX_NOTICE}</p>
        <p>
          {SITE_NAME} is a public demo. What you type is sent to our server over
          a WebSocket and stored there so other visitors can see it.
        </p>

        <h2 id="my-documents">My documents</h2>
        <p>
          <a href={LIBRARY_HREF}>My documents</a> is different: the documents,
          folders, tags and images you keep there are stored only in this
          browser, on this device (IndexedDB). My documents never sends them to
          our server or to anyone else: it only loads its own pages and code
          from our server, which logs those requests like any other visit.
          Google Analytics never loads there. Images and media embedded from
          other websites still load from those websites (see Embedded media
          below).
        </p>
        <p>
          Anyone who can use this browser profile can read them. A private
          window deletes them when it closes, and a browser may clear them to
          free space unless you choose Keep my documents. Exporting a backup
          (Export all, or a backup folder) writes copies where you choose; we
          never see them.
        </p>
        <p>
          To delete them, use Delete my library from this browser… in the This
          browser menu, or clear this site&apos;s data in your browser&apos;s
          settings. Moving a document to Trash keeps it in this browser.
        </p>
        <p>
          For now My documents is served from the same address as the sandbox,
          tiny.docs.plus. Until it moves to an address of its own, scripts on
          the sandbox&apos;s pages at this address (including Google Analytics,
          if you allow it, and embedded posts) could technically read what it
          stores in this browser; we don&apos;t use them to. Documents a browser
          keeps for one address are not visible at another.
        </p>

        <h2 id="shared-documents">Shared documents</h2>
        <p>
          A shared document (a link starting <code>/s/</code>) is a live copy of
          one document on our server, so the people with its link can edit or
          read it together. Its text, comments and images are stored on our
          server as they are, not end-to-end encrypted, and the people who run
          the server can read them. The link&apos;s secret part (after the{" "}
          <code>#</code>) never reaches the server; it stores only hashes of the
          keys derived from it.
        </p>
        <p>
          Anyone with the link can open the document. An edit link lets them
          change it and comment; a view link lets them read it and its comments
          only. Forwarding a link gives the same access to whoever receives it.
        </p>
        <p>
          Comments are part of the shared document. Each comment stores the name
          and colour you chose (never checked against anything), when you wrote
          it and the text it is about. Your browser keeps a random key so your
          comments in one document carry the same author id, which is different
          in every document. You can delete your own comments; a deleted reply
          leaves a marker with its author and time.
        </p>
        <p>
          A shared document ends when the person who shared it stops sharing, or{" "}
          {PRIVACY_RETENTION.shareExpiryDays} days after its last edit. When it
          ends, its link stops working and its text and comments are deleted
          from the server, and its images within three days. An expired document
          stays on the server until someone next uses its link, which deletes
          it. Our server&apos;s database, shared documents included, is backed
          up daily, and each daily backup is kept for{" "}
          {PRIVACY_RETENTION.backupDays} days. We also keep one backup taken
          before shared documents existed, which holds none of them.
        </p>
        <p>
          When a document is shared, the server keeps a keyed hash of the
          sharer&apos;s IP address for {PRIVACY_RETENTION.shareIpHashDays} days,
          to limit abuse. Google Analytics never loads on shared documents.
          Images in a shared document are kept in your browser for up to{" "}
          {SHARE_ASSET_MAX_AGE_DAYS} days so it opens faster; Delete offline
          copies below removes them.
        </p>
        <p>
          Every shared document has a Report button. A report stores the reason,
          the comment it is about if you pick one, and an email address only if
          you give one, which is cleared after{" "}
          {PRIVACY_RETENTION.reportContactDays} days. It stores no IP address.
          We may remove a document or a comment that breaks the law or is
          abused, and keep a copy of what we removed, apart from the service, as
          evidence. To ask us to remove something or for anything else about a
          shared document, use the contact below.
        </p>

        <h2>Stored in your browser</h2>
        <p>
          Your display name and caret colour, the tab you last had open, your
          theme and your analytics choice are kept in this browser&apos;s local
          storage. Your name and caret colour are shown to other people editing
          the same document. None of this is sent to Google.
        </p>
        <p>
          To load faster and show a page when you are offline, a service worker
          keeps copies of {SITE_NAME}&apos;s own pages and code in this
          browser&apos;s cache. It does not touch the live editing connection.
        </p>
        <p>
          So you can keep working offline and reopen documents instantly, this
          browser also keeps a copy of the documents and the tab list you open
          (IndexedDB), for up to {OFFLINE_DOC_MAX_AGE_DAYS} days and at most{" "}
          {OFFLINE_MAX_DOCS} documents. Edits made offline are sent when you
          reconnect. A copy is removed when its tab is closed, and a document
          deleted on the server is never restored from it. The copies stay on
          this device; anyone using it can read them.
        </p>
        <OfflineDataControl />

        <h2>Embedded media</h2>
        <p>
          Anyone can embed images, audio, video and posts from other websites in
          a document. When you open that document, your browser loads them from
          those websites, which then see your IP address and browser details, as
          with any web page that embeds third-party content.
        </p>

        <h2>Server logs</h2>
        <p>
          To protect the service from abuse, the server logs your IP address and
          the document ID when a rate limit or safety check triggers.
        </p>

        <h2>Google Analytics (only if you allow it)</h2>
        <p>
          If this deployment has analytics enabled and you click Allow, Google
          Analytics 4 counts page visits (path only) and which features are
          used, such as creating a tab, inserting a diagram, or the provider of
          an embedded video. It never receives document text, titles, links or
          your name. Google sets the cookies <code>_ga</code> and{" "}
          <code>_ga_*</code> for up to 13 months, and advertising features are
          off. The legal basis is your consent. If your browser sends Global
          Privacy Control or Do Not Track, analytics never loads and you are not
          asked.
        </p>
        <AnalyticsChoice />

        <h2>Contact</h2>
        <Contact />
      </article>
    </SitePage>
  );
}
