# Draft: privacy policy, desktop app section

**Status: draft for the owner's sign-off. Not published.** The live
`/privacy` page (`app/privacy/page.tsx`) is unchanged. Privacy text is
legal text and owner-only (plan P3.5): once the owner approves this draft and
fills in the open items, a follow-up PR (brand design B4) moves it into
`/privacy` with the page's new structure. It must be live before the first
signed Gate 3 build (test and release strategy §5.3).

Sources: plan P3.5 ("update checks, no telemetry, local storage"), the brand
design §4.5 (the `/privacy` structure and the `#desktop` section's contents),
test and release strategy §4.2 and §4.5, and the code as of 2026-11-30.

## How to use this draft

1. Read the [proposed text](#proposed-text) as a user would.
2. Check each claim against [What each sentence rests on](#what-each-sentence-rests-on).
   A claim marked **planned** depends on a PR that hasn't merged yet; keep
   it only if that PR ships in the same build, or reword it.
3. Answer the [open items](#open-items-for-the-owner).
4. Ask for the B4 PR, or edit `app/privacy/page.tsx` yourself.

## Proposed text

The text below is what would appear on `/privacy`. Placeholders the owner
fills are in **[brackets]**.

### Summary (top of the page)

| Where you use TinyDocy | Where your documents live | What reaches a server |
|---|---|---|
| **The public sandbox** (tiny.docs.plus) | On our server, visible to everyone | Everything you type, so others can see it |
| **The desktop app** | On your computer, in your TinyDocy library | Nothing from your documents. The app checks for updates. A problem report goes only if you send it yourself, from your own mail app or browser. |
| **This website** | (no documents) | Google Analytics, only if you agree to it |

*(Rows for My documents and shared documents are added at Gate 5 and Gate 4.)*

### The desktop app (anchor `#desktop`)

**Your documents stay on your computer.** The TinyDocy desktop app keeps your
documents, their images and your settings in a library folder on your
computer:

- macOS: `~/Library/Application Support/TinyDocy/library`
- Windows: `%LOCALAPPDATA%\TinyDocy\library`
- Linux: `~/.config/TinyDocy/library`

Help › Where Are My Documents? opens it. The app also keeps daily snapshots
of your library inside that folder, and, if you turn on backups, a copy in
the backup folder you choose. Uninstalling the app doesn't delete your
library or your backups. You don't need an account, and we never see your
documents.

**No usage data.** The app sends no analytics, no telemetry and no usage
statistics. It doesn't track which features you use.

**Update checks.** To keep you up to date, the app asks our update server
whether a newer version exists, when it starts and about once a day after
that. Like any web request, this tells the server your IP address, the
app's version, your operating system and whether you use the beta or stable
updates. It doesn't include anything about your documents. The update
server keeps request logs for **[N days]**. You can turn update checks off in
Settings › Updates.

**When the app goes online.** Apart from update checks, the app contacts
another site only when you ask it to:

- opening a link from a document opens it in your web browser;
- a document can contain an embedded video or audio player (YouTube, Vimeo
  and similar). It shows as a card naming the service, and loads only when
  you choose **Load**; that player's site then sees your IP address;
- a document can contain images from other websites. They show as a
  placeholder and load only when you choose **Load** on one, or **Load
  Images** for that document; those sites then see your IP address;
- Report a Problem (below).

Spelling is checked on your computer. Fonts and help pages are built into
the app.

**Crash reports.** When the app crashes, it saves a crash report on your
computer, in its own data folder. It never sends one. A crash report can
contain parts of what was open at the time, including document text, so it
leaves your computer only if you attach it to an email yourself. The app
keeps at most the 10 newest crash reports and deletes any older than 30
days each time it starts. Uninstalling the app doesn't delete them; they
are in the app's data folder with your documents' folder. Your operating
system's own crash reporting follows your system settings.

**Reporting a problem.** Help › Report a Problem… opens an email to
**[feedback address]** in your own mail app, with a short form and the app
and system versions filled in. Nothing is sent until you send it, and it
never includes your documents unless you add them. You can also report on
GitHub instead, which needs a GitHub account and is public. We read reports
to fix problems, keep emails for **[N months]**, and file a summary on GitHub
without your name or your documents' text. Write to the same address to ask
us to delete your emails.

**Sharing.** This version of the app can't share documents, so nothing you
write reaches our servers. *(Replaced by a link to `#shared-documents` when
sharing ships, Gate 4.)*

## What each sentence rests on

| Claim | Where it's true | State |
|---|---|---|
| Library folder paths | `desktop/main/index.ts` `libraryDir()`: `%LOCALAPPDATA%\TinyDocy\library` on Windows, else `app.getPath("userData")/library` (`productName` TinyDocy) | built |
| Daily snapshots inside the library | storage worker daily copy (`daily/`, Settings › Storage) | built |
| Backups to a chosen folder | P2.9b readable backups / T5 mirror folder | **planned** (T5) |
| Help › Where Are My Documents? | UX spec Help menu, P2.9b Help pages | **planned**; today Settings › Storage shows the path |
| Uninstall keeps the library | the library is outside the app bundle; NSIS uninstall doesn't touch `%LOCALAPPDATA%\TinyDocy\library` (check on Gate 3 real machines, release checklist row "uninstall and reinstall") | verify |
| No analytics or telemetry | GA4 is web-only; the desktop export check fails if an analytics ID reaches `out/` (CI's `G-DESKTOPOF1` decoy); main's diagnostics ring never leaves the machine (`desktop/main/diagnostics.ts`) | built |
| Update checks: when, what is sent, the off switch, the channel | P3.3, #240 (electron-updater generic provider; the request carries the IP and a user agent with the app and OS versions; the channel is the feed file name). Off switch: Settings › Updates | in this batch (#240): confirm the timing ("at start and about once a day") and the off switch against it |
| Links open in the browser | `desktop/main/session-hardening.ts` (`openExternally`, https only) | built |
| Embeds show a card and load only on Load | OF2: `extensions/hyper-multimedia/remote-media-gate.ts` (CHANGELOG "embeds and remote images wait for a click") | built |
| Remote images load only after Load or Load Images | OF2 draws the placeholder and loads nothing (built); per-image **Load** and the per-document **Load Images** consent are #242. Until #242 merges, images from other sites aren't loaded at all, which the text above still covers | placeholder built; Load is **planned** (#242) |
| Spelling on the computer | macOS and Windows use the OS spellchecker; Linux uses bundled dictionaries with downloads off (#100, `desktop/main/spellcheck.ts`) | built |
| Fonts built in | P2.9c-2: bundled fonts, no network request on desktop | built |
| Help pages built in | P2.9b bundled Help | **planned**; today Help opens the README on GitHub, which *does* go online when chosen |
| Crash reports are saved on the computer and never sent | `desktop/main/crash-reports.ts`: `crashReporter.start({ uploadToServer: false })` with no `submitURL` (strategy §4.6); minidumps go to `app.getPath('crashDumps')`, the `Crashpad` folder in `userData`, except on Windows, where they stay in the local `%LOCALAPPDATA%\TinyDocy\Crashpad`, never the roaming profile. Retention: each start keeps the newest 10 and deletes any older than 30 days (`pruneCrashDumps()`). Evidence: `tests/electron/crash-reports.spec.ts` (a crash's dump in `userData` with uploads off, and the pruning, on every OS; the Windows `%LOCALAPPDATA%` folder on the Windows runner) and `tests/unit/desktop/shell/crash-reports.test.ts`. A minidump holds process memory, so it can contain document text. The OS's own crash reporting (Apple, Windows Error Reporting, distribution tools) is outside the app | built |
| Report a Problem | `desktop/main/report-problem.ts`: a `mailto:` with versions only, or the GitHub form (#239) | built |
| No sharing yet | **No longer true from the release that turns sharing on (#469):** release builds share by default through `wss://ws.tiny.docs.plus`. Nothing reaches the server until the person shares a document (Share asks `/api/info`, then uploads it) or opens a share link; a live document's content then syncs with the server. The Sharing paragraph must become the `#shared-documents` link before that build (open item 5) | **changes** |

## Open items for the owner

1. **Controller and contact** (`PRIVACY_CONTACT`, brand design §4.5 item 7):
   the legal name and an email address. Required before Gate 3.
2. **The feedback address** (D31): create it, then put it in the text and in
   `TINYDOCY_FEEDBACK_EMAIL`.
3. **Retention:** how long the update server keeps request logs, and how
   long feedback emails are kept.
4. **The update host:** who operates it (plan §8.3, the owner-controlled
   host), and whether its provider is a processor to name.
5. **Shared documents:** desktop sharing is on in release builds (#469), so
   the "Sharing" paragraph and the "Nothing from your documents" summary
   cell are wrong for a build with it. Write the `#shared-documents`
   section (what a live document sends, who can read it, retention and the
   report path) before the first release with sharing on.
6. **Lawful basis** (GDPR Art. 13), if the owner's counsel wants it stated:
   legitimate interest for update checks and security logs; the person's
   own request for problem reports.
7. **Planned claims:** keep, reword or drop each **planned** row above
   depending on what ships in the Gate 3 build.
8. **Children, transfers and changes to this policy:** whatever the rest of
   the page says, so the desktop section doesn't need its own.
