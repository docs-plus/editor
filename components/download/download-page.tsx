import { SitePage } from "@/components/site-page";
import { PrivacyLink } from "@/components/site-page/privacy-link";
import {
  compareFiles,
  type DesktopRelease,
  type DesktopReleaseFile,
} from "@/lib/desktop-release";
import { formatBytes } from "@/lib/download-detect";
import {
  DOWNLOAD_HEADLINE,
  DOWNLOAD_SUBHEAD,
  LIBRARY_SITE_URL,
  LIBRARY_TO_DESKTOP,
  PRIVACY_PROMISE,
  PRODUCT_OPERATING_SYSTEMS,
  REPO_URL,
  SITE_NAME,
  SITE_URL,
} from "@/lib/site-config";

import { CopyChecksum } from "./copy-checksum";
import { DownloadHero } from "./download-hero";
import {
  buildLabel,
  buildNote,
  downloadLinkName,
  isBeta,
  primaryFile,
  releaseDay,
  signingOf,
} from "./download-words";
import { feedHostOf } from "./read-release";

import "./download.scss";

/**
 * `/download` (brand design §4.2, OB4 = Q16): the product landing page.
 * Server-rendered from the release record; only the hero's OS detection
 * and the copy buttons run in the browser. Without a release record it
 * says the app isn't out yet and points to the browser library.
 */
export function DownloadPage({ release }: { release: DesktopRelease | null }) {
  const host = new URL(SITE_URL).host;
  return (
    <SitePage>
      <article className="dl-page">
        {release?.notice ? (
          <p className="dl-notice" role="note">
            {release.notice}
          </p>
        ) : null}
        <Hero release={release} />
        <Proof />
        <StaysHere />
        {release ? <AllDownloads release={release} host={host} /> : null}
        <FirstLaunch release={release} />
        <Requirements release={release} />
        <Faq />
      </article>
    </SitePage>
  );
}

function Hero({ release }: { release: DesktopRelease | null }) {
  const primary = release ? primaryFile(release, "mac", "arm64") : null;
  return (
    <header className="dl-hero">
      <p className="dl-lockup">
        <span className="dl-wordmark">{SITE_NAME}</span>{" "}
        <span className="dl-by">by docs.plus</span>
      </p>
      <h1>{DOWNLOAD_HEADLINE}</h1>
      <p className="dl-sub">{DOWNLOAD_SUBHEAD}</p>
      {release ? (
        <>
          <DownloadHero release={release} libraryUrl={LIBRARY_SITE_URL} />
          <p className="dl-meta">
            {isBeta(release) ? <span className="dl-badge">Beta</span> : null}
            <span>Version {release.version}</span>
            <span>{releaseDay(release.date)}</span>
            {primary ? <span>{formatBytes(primary.bytes)}</span> : null}
            <a href={release.notesUrl}>Release notes</a>
          </p>
        </>
      ) : (
        <p className="dl-soon">
          {"The desktop app isn't out yet. Until then, "}
          <a href={LIBRARY_SITE_URL}>My documents</a> keeps your documents in
          your browser.
        </p>
      )}
    </header>
  );
}

function Proof() {
  return (
    <section aria-labelledby="dl-proof" className="dl-proof">
      <h2 id="dl-proof" className="sr-only">
        Why TinyDocy
      </h2>
      <div>
        <h3>Stays on your computer</h3>
        <p>
          {
            "Your documents live in TinyDocy's library on your computer, with a readable copy of each one, as Markdown and as a TinyDocy file, in the TinyDocy Backups folder."
          }
        </p>
      </div>
      <div>
        <h3>Works offline</h3>
        <p>
          Write, organise and find your documents with no connection. Nothing
          waits on a server.
        </p>
      </div>
      <div>
        <h3>Share when you choose</h3>
        <p>
          Send a live link to one document, and stop sharing at any time. The
          server deletes a shared document after 30 days without edits.
        </p>
      </div>
    </section>
  );
}

function StaysHere() {
  return (
    <section aria-labelledby="dl-stays">
      <h2 id="dl-stays">What stays on your computer</h2>
      <table className="dl-table">
        <tbody>
          <tr>
            <th scope="row">Your documents</th>
            <td>
              {
                "In the library, in TinyDocy's data folder. Readable backups go to "
              }
              <code>~/TinyDocy Backups</code>, or the folder you choose.
            </td>
          </tr>
          <tr>
            <th scope="row">The one automatic request</th>
            <td>
              The update check, which sends only the app version and your
              system. You can turn it off in Settings › Updates.
            </td>
          </tr>
          <tr>
            <th scope="row">Sharing</th>
            <td>
              Only when you share a document does it go to the docs.plus share
              server. See <PrivacyLink />.
            </td>
          </tr>
          <tr>
            <th scope="row">Report a Problem</th>
            <td>Opens your email app. It sends nothing by itself.</td>
          </tr>
          <tr>
            <th scope="row">Spellcheck and the Playground</th>
            <td>Make no network requests.</td>
          </tr>
        </tbody>
      </table>
      <p>{PRIVACY_PROMISE}</p>
    </section>
  );
}

function AllDownloads({
  release,
  host,
}: {
  release: DesktopRelease;
  host: string;
}) {
  const files = [...release.files].sort(compareFiles);
  const feed = feedHostOf(release);
  const signing = signingOf(release);
  return (
    <section aria-labelledby="all-downloads">
      <h2 id="all-downloads">All downloads</h2>
      <div className="dl-table-wrap">
        <table className="dl-table dl-files">
          <thead>
            <tr>
              <th scope="col">Build</th>
              <th scope="col">Size</th>
              <th scope="col">SHA-256</th>
            </tr>
          </thead>
          <tbody>
            {files.map((file) => (
              <FileRow key={file.name} file={file} />
            ))}
          </tbody>
        </table>
      </div>
      <h2 id="verify">Verify your download</h2>
      <p>Compare the SHA-256 with the one above:</p>
      <ul>
        <li>
          macOS: <code>shasum -a 256 {"<file>"}</code>
        </li>
        <li>
          Windows (PowerShell): <code>Get-FileHash {"<file>"}</code>
        </li>
        <li>
          Linux: <code>sha256sum {"<file>"}</code>
        </li>
        <li>
          Build provenance:{" "}
          <code>gh attestation verify {"<file>"} --repo docs-plus/editor</code>
        </li>
      </ul>
      <ul>
        <li>
          {signing.mac
            ? `macOS: signed by “${signing.mac}” and notarized by Apple.`
            : "macOS: this release isn't signed yet."}
        </li>
        <li>
          {signing.windows
            ? `Windows: the publisher is “${signing.windows}”.`
            : "Windows: this release isn't signed yet."}
        </li>
      </ul>
      <p>
        <strong>
          Official downloads come only from {host}/download and {feed}.
        </strong>
      </p>
    </section>
  );
}

function FileRow({ file }: { file: DesktopReleaseFile }) {
  const note = buildNote(file);
  return (
    <tr>
      <th scope="row">
        <a href={file.url} aria-label={downloadLinkName(file)}>
          {buildLabel(file)}
        </a>
        {note ? <span className="dl-note">{note}</span> : null}
        <span className="dl-note">
          <code>{file.name}</code>
        </span>
      </th>
      <td>{formatBytes(file.bytes)}</td>
      <td>
        <code className="dl-sha">{file.sha256}</code>
        <CopyChecksum name={file.name} sha256={file.sha256} />
      </td>
    </tr>
  );
}

function FirstLaunch({ release }: { release: DesktopRelease | null }) {
  const deb = release?.files.find((file) => file.format === "deb")?.name;
  const signing = release ? signingOf(release) : { mac: null, windows: null };
  return (
    <section aria-labelledby="dl-first-launch">
      <h2 id="dl-first-launch">First launch</h2>
      <details>
        <summary>Windows</summary>
        <p>
          {signing.windows
            ? `Windows may show “Windows protected your PC” for a new version during its first days. Check that the publisher is ${signing.windows}, then choose More info › Run anyway.`
            : "This release isn't signed yet, so Windows shows “Windows protected your PC” and names no publisher. Install it only if you downloaded it from this page: choose More info › Run anyway."}
        </p>
      </details>
      <details>
        <summary>Linux</summary>
        <p>
          The <code>.deb</code> is recommended on Ubuntu 24.04 and later:{" "}
          <code>
            sudo apt install ./{deb ?? "TinyDocy_<version>_amd64.deb"}
          </code>
          . For the AppImage, install <code>libfuse2t64</code> (Ubuntu) or FUSE
          2, make the file executable, then run it.
        </p>
      </details>
      <details>
        <summary>macOS</summary>
        <p>
          {signing.mac
            ? "Nothing to do: the app is signed and notarized."
            : "This release isn't signed yet, so macOS won't open it with a double-click the first time. In Applications, Control-click TinyDocy, choose Open, then Open again."}{" "}
          On a Mac with Apple silicon, choose the Apple Silicon download; the
          Intel build would run, and keep updating, under Rosetta.
        </p>
      </details>
    </section>
  );
}

function Requirements({ release }: { release: DesktopRelease | null }) {
  const req = release?.requirements;
  return (
    <section aria-labelledby="dl-requirements">
      <h2 id="dl-requirements">System requirements</h2>
      {req ? (
        <ul>
          <li>macOS {req.macos} or later</li>
          <li>Windows {req.windows}</li>
          <li>Linux, 64-bit. Tested on {req.linuxTested.join(", ")}</li>
        </ul>
      ) : (
        <p>{PRODUCT_OPERATING_SYSTEMS}.</p>
      )}
    </section>
  );
}

function Faq() {
  return (
    <section aria-labelledby="dl-faq">
      <h2 id="dl-faq">Questions</h2>
      <h3>Is it free?</h3>
      <p>
        Yes. TinyDocy is free and open source under the MIT licence.{" "}
        <a href={REPO_URL} rel="noopener">
          The source is on GitHub
        </a>
        .
      </p>
      <h3>Is my data sent anywhere?</h3>
      <p>{PRIVACY_PROMISE}</p>
      <h3>I use My documents in my browser. How do I move?</h3>
      <p>{LIBRARY_TO_DESKTOP}</p>
      <h3>Is there a phone app?</h3>
      <p>
        No. <a href={LIBRARY_SITE_URL}>My documents</a> works in a phone
        browser.
      </p>
      <h3>How do I say TinyDocy?</h3>
      <p>“Tiny-docky”: tiny, then dock-ee.</p>
    </section>
  );
}
