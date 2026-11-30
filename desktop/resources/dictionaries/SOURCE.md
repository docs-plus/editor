# Bundled spellcheck dictionaries (Linux)

On Linux, Electron checks spelling with Hunspell and, by default, downloads
each language's dictionary from Google (`redirector.gvt1.com`) at startup
(#100). The desktop app ships the dictionary instead: before `ready`, main
copies it into `<userData>/Dictionaries/`, where Chromium looks first, and
points the download URL at a closed loopback port (`desktop/main/spellcheck.ts`,
`desktop/main/dictionaries.ts`). macOS and Windows use the OS spellchecker
and never read these files.

## Files

| File | Bytes | SHA-256 |
|------|-------|---------|
| `en-US-10-2.bdic` | 451,982 | `b0d80e6b6c5491879365e176ecbd98074602a663429bcfcfb0a5a8375c051f13` |

- **Source:** Chromium's Hunspell dictionaries,
  <https://chromium.googlesource.com/chromium/deps/hunspell_dictionaries>,
  commit `00f6e69c905b30fdf701cdcef6a517582d7e0028` (2026-10-25), file
  `en-US-10-2.bdic`, unchanged. It is byte-identical to the file Electron
  45.3.2 downloads from Google (`en-us-10-2.bdic`, checked on 2026-11-30).
- **Licence:** the word list is the en_US Hunspell dictionary from SCOWL
  (Kevin Atkinson and others), under the permissive notices in
  `README_en_US.txt`, which must ship with it. Chromium's own additions
  (`en_US.dic_delta`) are covered by the repository's `LICENSE`, copied here
  as `LICENSE.chromium-hunspell-dictionaries`; `README.chromium` is the
  repository's licence metadata. All three are copied verbatim from the
  same commit. The repository has no `NOTICE` file (checked at that commit),
  so Apache-2.0 §4(d) adds nothing to ship.
- **Where they ship:** only the `.bdic` goes into `app.asar`. These notices
  go outside it, into `<resources>/licenses/hunspell-dictionaries/`
  (electron-builder.yml `extraResources`), where users can read them
  (`TinyDocy.app/Contents/Resources/` on macOS, `resources/` beside the
  executable on Windows and Linux). CI checks every installed app for them
  (`desktop/build/check-licenses.ts`).

## Updating

The file name carries Chromium's dictionary version (`-10-2`). When an
Electron upgrade changes it, Chromium no longer finds the bundled file and
tries the (closed) download URL instead: the `electron` specs on Linux fail
(no `spellcheck_dictionary_ready`, a `spellcheck_download_begin`). Then:

1. Start the new Electron on Linux once with the default download URL and
   note the file it fetches (the net-log URL, or `<userData>/Dictionaries`).
2. Take that file from the commit of the repository above that has it,
   check it is byte-identical to the download, and replace it here.
3. Update `BUNDLED_DICTIONARIES` in `desktop/main/dictionaries.ts` (name,
   bytes, SHA-256) and the table above.
