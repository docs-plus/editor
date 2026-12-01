/**
 * The bundled page fonts' licence notices (preferences design §5.13; #218
 * review). Each is its fontsource package's `LICENSE` (OFL 1.1), copied
 * word for word into `desktop/resources/fonts/` (a unit test compares
 * them). The desktop ships them in `<resources>/licenses/fonts/`
 * (`desktop/build/licenses.ts`), and `/licenses` shows them on the web and
 * in the desktop app. Data only: no imports.
 */
export const FONT_NOTICES = [
  {
    name: "Source Serif 4",
    pkg: "@fontsource-variable/source-serif-4",
    file: "LICENSE.source-serif-4",
  },
  {
    name: "JetBrains Mono",
    pkg: "@fontsource-variable/jetbrains-mono",
    file: "LICENSE.jetbrains-mono",
  },
  {
    name: "Atkinson Hyperlegible Next",
    pkg: "@fontsource-variable/atkinson-hyperlegible-next",
    file: "LICENSE.atkinson-hyperlegible-next",
  },
  // The Arabic-script and Hebrew fallbacks (§5.13 "Script fallbacks").
  {
    name: "Vazirmatn",
    pkg: "@fontsource-variable/vazirmatn",
    file: "LICENSE.vazirmatn",
  },
  {
    name: "Noto Naskh Arabic",
    pkg: "@fontsource-variable/noto-naskh-arabic",
    file: "LICENSE.noto-naskh-arabic",
  },
  {
    name: "Noto Sans Hebrew",
    pkg: "@fontsource-variable/noto-sans-hebrew",
    file: "LICENSE.noto-sans-hebrew",
  },
  {
    name: "Noto Serif Hebrew",
    pkg: "@fontsource-variable/noto-serif-hebrew",
    file: "LICENSE.noto-serif-hebrew",
  },
] as const;

/** Where the notices live in the repo. */
export const FONT_NOTICES_DIR = "desktop/resources/fonts";
