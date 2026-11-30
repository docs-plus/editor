import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { Metadata } from "next";

import { SitePage } from "@/components/site-page";
import { FONT_NOTICES } from "@/lib/font-notices";
import { REPO_URL } from "@/lib/site-config";

export const metadata: Metadata = {
  title: "Third-party notices",
  description:
    "The licences of the fonts TinyDocy bundles for the page's Font setting and its Arabic and Hebrew text.",
  alternates: { canonical: "/licenses" },
};

/**
 * Read at build time: a static page, never part of the editor's load.
 * Literal paths, so the server bundle traces these files only;
 * `licenses.test.ts` checks every font of `FONT_NOTICES` is here.
 */
const NOTICE_TEXTS: Record<string, string> = {
  "LICENSE.source-serif-4": readFileSync(
    join(process.cwd(), "desktop/resources/fonts/LICENSE.source-serif-4"),
    "utf8",
  ),
  "LICENSE.jetbrains-mono": readFileSync(
    join(process.cwd(), "desktop/resources/fonts/LICENSE.jetbrains-mono"),
    "utf8",
  ),
  "LICENSE.atkinson-hyperlegible-next": readFileSync(
    join(
      process.cwd(),
      "desktop/resources/fonts/LICENSE.atkinson-hyperlegible-next",
    ),
    "utf8",
  ),
  "LICENSE.vazirmatn": readFileSync(
    join(process.cwd(), "desktop/resources/fonts/LICENSE.vazirmatn"),
    "utf8",
  ),
  "LICENSE.noto-naskh-arabic": readFileSync(
    join(process.cwd(), "desktop/resources/fonts/LICENSE.noto-naskh-arabic"),
    "utf8",
  ),
  "LICENSE.noto-sans-hebrew": readFileSync(
    join(process.cwd(), "desktop/resources/fonts/LICENSE.noto-sans-hebrew"),
    "utf8",
  ),
  "LICENSE.noto-serif-hebrew": readFileSync(
    join(process.cwd(), "desktop/resources/fonts/LICENSE.noto-serif-hebrew"),
    "utf8",
  ),
};

function notices() {
  return FONT_NOTICES.map((font) => ({
    ...font,
    text: NOTICE_TEXTS[font.file] ?? "",
  }));
}

/**
 * Third-party notices (preferences design §5.13; #218 review): the OFL
 * texts of the page fonts TinyDocy bundles. The desktop app ships the same
 * files in its `licenses` folder, and Settings › About links here.
 */
export default function LicensesPage() {
  return (
    <SitePage>
      <article>
        <h1>Third-party notices</h1>
        <p>
          TinyDocy&apos;s own code is{" "}
          <a href={REPO_URL} rel="noopener">
            MIT-licensed
          </a>
          . For the page&apos;s Font setting, and for Arabic-script and Hebrew
          text in the page, it bundles these fonts, each under the SIL Open Font
          License 1.1, whose text follows.
        </p>
        {notices().map(({ name, pkg, text }) => (
          <section key={pkg}>
            <h2>{name}</h2>
            <p className="site-page-meta">
              From <code>{pkg}</code>.
            </p>
            <pre className="site-page-notice">{text}</pre>
          </section>
        ))}
      </article>
    </SitePage>
  );
}
