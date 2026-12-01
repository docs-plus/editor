import Link from "next/link";

import {
  LIBRARY_SITE_URL,
  PARENT_ORG,
  PRODUCT_PAGES,
  REPO_URL,
  SANDBOX_NOTICE,
  SITE_ANSWER,
  SITE_FEATURES,
  SITE_HEADLINE,
} from "@/lib/site-config";

/**
 * Server-rendered intro shown in the skeleton's page card until the live
 * editor connects. Every user agent gets the same HTML (crawlers, no-JS
 * visitors, users whose WebSocket fails), so it is not cloaking. Avoids
 * `.tiptap`, `.app-shell` and `data-tab-id`, which the e2e helpers wait on.
 */
export function SiteIntro() {
  return (
    <article className="site-intro">
      <h1>{SITE_HEADLINE}</h1>
      <p>{SITE_ANSWER}</p>
      <h2>What you can do</h2>
      <ul>
        {SITE_FEATURES.map((feature) => (
          <li key={feature}>{feature}</li>
        ))}
      </ul>
      <p className="site-intro-notice">{SANDBOX_NOTICE}</p>
      {PRODUCT_PAGES ? <PrivateOptions /> : null}
      <p>
        <Link href="/about">What is TinyDocy?</Link> ·{" "}
        <a href={REPO_URL}>Source code on GitHub</a> ·{" "}
        <a href={PARENT_ORG.url}>docs.plus, the production editor</a>
      </p>
      <p className="site-intro-status" role="status">
        Connecting to the live editor…
      </p>
      <noscript>
        <p>Enable JavaScript to open the live editor.</p>
      </noscript>
    </article>
  );
}

/**
 * `PRIVATE_OPTIONS` (OB4, onboarding design §1.6) with its two places as
 * links; `site-intro.test.ts` keeps the text equal to the constant.
 */
export function PrivateOptions() {
  return (
    <p className="site-intro-private" data-private-options="">
      For private documents, use <a href={LIBRARY_SITE_URL}>My documents</a> in
      your browser, or <Link href="/download">the TinyDocy desktop app</Link>,
      which keeps everything on your computer.
    </p>
  );
}
