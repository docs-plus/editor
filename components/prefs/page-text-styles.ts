/**
 * The document text's page rules (`styles/_page-text.scss`), loaded with
 * the editor instead of with the page: the editor's loader imports this
 * module next to the editor and renders once `ready()` resolves
 * (`editor-app.tsx`). Any other host that mounts `DocumentEditor` loads it
 * the same way.
 */
import "@/styles/_page-text.scss";
// The bundled page fonts (preferences design §5.13): `@font-face` rules
// only. A browser fetches a face when document text uses its family and
// range, so a page that never picks a font downloads nothing; the files
// are hashed into `/_next/static/media`, cached offline by the service
// worker and shipped in the desktop export. Sans is Inter (`next/font`).
import "@fontsource-variable/source-serif-4/wght.css";
import "@fontsource-variable/source-serif-4/wght-italic.css";
import "@fontsource-variable/jetbrains-mono/wght.css";
import "@fontsource-variable/jetbrains-mono/wght-italic.css";
import "@fontsource-variable/atkinson-hyperlegible-next/wght.css";
import "@fontsource-variable/atkinson-hyperlegible-next/wght-italic.css";
// Their Arabic-script and Hebrew fallbacks (Vazirmatn, Noto Naskh Arabic,
// Noto Sans and Serif Hebrew): only those subsets, fetched when such text
// renders.
import "@/styles/_page-script-fonts.scss";

/**
 * Safari can apply a lazy stylesheet a moment after its import resolved:
 * waits until every loaded `<link rel=stylesheet>` applies, for at most
 * 1.5 s. The same check as `lib/styles-applied.ts`, kept apart on purpose:
 * a module this chunk and the editor's both import is split into a chunk
 * of its own, which costs the editor chunk bytes.
 */
export const ready = (): Promise<void> =>
  new Promise((resolve) => {
    const start = performance.now();
    const check = () => {
      const active = Array.from(document.styleSheets);
      const applied = Array.from(
        document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'),
      ).every(({ sheet }) => !sheet || active.includes(sheet));
      if (applied || performance.now() - start > 1500) resolve();
      else requestAnimationFrame(check);
    };
    check();
  });
