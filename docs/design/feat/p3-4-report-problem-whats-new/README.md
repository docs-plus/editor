# Design review: Report a Problem and What's New (P3.4, Q14)

## What's New window

Help › What's New, and Settings › About › Release notes. One window, 600 ×
640 at 100 % interface zoom, no preload. Shot from the desktop renderer
(`NEXT_PUBLIC_APP_TARGET=desktop`) in Chromium.

| File | State |
|---|---|
| `whats-new-desktop-light.png`, `whats-new-desktop-dark.png` | One release, at the window's width. The notes are a **sample** written for the shot (no desktop release exists yet); the repository ships no notes file. |
| `whats-new-390-light.png`, `whats-new-390-dark.png` | The same at 390 px, the narrowest the page lays out for. |
| `whats-new-empty-desktop-light.png`, `whats-new-empty-desktop-dark.png` | No notes yet: what this PR's build shows. |

Links are underlined in the body colour: the brand orange is under 4.5:1 on
the dark background.

## Report a Problem dialog

The dialog is drawn by the OS (`dialog.showMessageBox`), so it isn't
screenshotted here; it looks like any native alert on each OS. Its strings
(pinned by `tests/unit/desktop/shell/report-problem.test.ts`):

- **Title:** Report a Problem (Windows and Linux show it; macOS doesn't)
- **Message:** Report a problem
- **Detail, with the alias:** Email opens your mail app with a short form to
  fill in. No account needed. / GitHub needs an account, and the report is
  public. / Nothing from your documents is included. Add a screenshot or text
  only if you choose to.
- **Buttons:** **Email…** (default) · GitHub… · Cancel
- **Without the alias:** GitHub opens a short form in your browser. It needs
  an account, and the report is public. / (the same privacy line). Buttons:
  **GitHub…** · Cancel

The mail it opens:

```text
To: <TINYDOCY_FEEDBACK_EMAIL>
Subject: TinyDocy 0.2.0-beta.1 problem

What did you do?


What did you expect?


What happened instead?


Is a document missing or wrong? (yes / no)


Diagnostics (optional): if your version has Help › Copy Diagnostics, paste them here.
Please don't paste document text unless you want us to read it.

--
TinyDocy 0.2.0-beta.1
macOS 15.2 (arm64)
```
