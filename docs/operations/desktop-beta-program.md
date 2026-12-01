# Desktop Beta Program

How the 10 testers get TinyDocy desktop builds, what they're asked each week,
how their feedback reaches the repository without anyone needing an account,
and when the beta ends. Releases themselves (cadence, checklist, rollout,
halt) are in the [desktop release runbook](desktop-release-runbook.md).

Design background: the [test and release strategy](../superpowers/specs/2026-11-16-test-release-strategy.md)
§4 (this runbook is part of its Q13), owner decisions D0, D31 and D32 in the
[desktop plan](../superpowers/specs/2026-11-15-desktop-local-first-design.md).

**Owner actions before Gate 3:**

- [ ] Create the feedback alias (D31) and set it as `TINYDOCY_FEEDBACK_EMAIL`
      for desktop release builds (Help › Report a Problem mails it).
- [ ] Enable GitHub private vulnerability reporting (`SECURITY.md`) and fill
      in its contact placeholder.
- [ ] Create the labels `desktop`, `beta-feedback`, `desktop-release`, `S0`,
      `S1`, `S2`, `S3` (the issue templates apply some of them).
- [ ] Recruit and name the testers (below), and pick one Windows and one
      Linux release-check volunteer.
- [ ] Approve the [privacy draft](privacy-desktop-draft.md) (the `/privacy`
      `#desktop` section goes live before Gate 3) and the
      [install help draft](desktop-install-help-draft.md), whose page the
      onboarding email links.

## Who

| | |
|---|---|
| **Testers** | 10, by OS (D32): 4 macOS (at least one Intel), 4 Windows 11, 2 Linux (one GNOME on Wayland, for input methods). From D36, 3 phone testers join for the web library. |
| **IDs** | T01–T10. Only the owner holds the ID-to-name map, offline, never in the repository or an issue. |
| **Builds** | Gate 2: unsigned `0.1.0-internal.N` for the owner and 2 technical testers who accept the Gatekeeper and SmartScreen steps. Gate 3: signed `0.2.0-beta.N` for all 10. |

## Distribution

- **Signed builds on the update feed's `beta` channel** from Gate 3
  (electron-builder's generic provider on the owner-controlled host, P3.3).
  The tester installs once from a direct link in the onboarding email; updates
  arrive in the app. Update files are never on a GitHub Release.
- **The channel follows the installed build.** A build with a prerelease
  suffix (`-beta.N`) defaults to Beta; a plain version defaults to Stable. The
  default is computed, never stored, so a tester on a beta build keeps
  getting betas; a choice the tester makes in Settings › Updates always wins.
  The stable feed stays empty until 1.0.0.
- **Checksums.** The release job writes `SHA256SUMS` beside the files
  (#234) and attests their provenance (#230). The onboarding email carries
  the link and the sums (strategy §5.8); see the release runbook's
  "Verifying a release file".
- **Live features before Gate 4 point at staging.** Beta builds read the
  staging URL at build time; a tester never shares through production before
  Gate 4.

## Onboarding (week 0)

One email per tester from the owner (template below), then a 20-minute call,
or a written walkthrough if they prefer: install, Where Are My Documents?
(Help), Backup and Restore, Report a Problem, Copy Diagnostics.

### Onboarding email template

```text
Subject: TinyDocy beta: your download

Hi <first name>,

Thanks for testing TinyDocy. Your tester ID is T<nn>; use it if you write to
us, so we never need your name in a bug report.

Download (pick yours):
  macOS (Apple silicon): <link>
  macOS (Intel):         <link>
  Windows 11:            <link>
  Linux (.deb):          <link>
  Linux (AppImage):      <link>

Check the download (optional): SHA-256 sums are in SHA256SUMS: <link>.
  macOS/Linux: shasum -a 256 <file>    Windows: Get-FileHash <file>
  With a GitHub account you can also check who built it:
  gh attestation verify <file> --repo docs-plus/editor --signer-workflow docs-plus/editor/.github/workflows/release-desktop.yml --source-ref refs/tags/desktop-v<version>

Installing: <install help link>. On Windows, if SmartScreen says "Windows
protected your PC", choose More info, then Run anyway.

What this beta is: private documents on your computer. They work offline,
and nothing leaves your machine unless you share a document.

What to expect: an update most weeks (it installs when you quit), one
5-minute check-in email each Monday, and one small task a week.

Something wrong? Help › Report a Problem… in the app emails us
(<feedback alias>). No account needed. Please never paste document text
unless you want us to see it.

Privacy: no telemetry and no usage data. The app checks for updates (it sends
its version and OS; you can turn that off in Settings › Updates). Crash
reports stay on your computer unless you attach one to an email.

Leaving: tell us, then uninstall. Uninstalling never deletes your documents;
Help › Where Are My Documents? shows the folder.

Thanks,
<owner>
```

## The weekly focus task

One task of 15–30 minutes a week; otherwise testers use the app for real
work. It goes out with the week's beta train.

| Week | Focus task | Proves |
|---|---|---|
| 1 | Install. Move 5 real documents in (import, or Download from the web sandbox). Make folders and tags. | First run, import (P2.8, P2.10), the sidebar |
| 2 | Work offline for a day (Wi-Fi off). Use Quick Open and Find. | No network dependency |
| 3 | Restore drill: Restore from Backup…, then Restore from a daily snapshot. Then Undo. | D-A6, D-A7, P2.9b |
| 4 | Let an update install with documents open. Force-quit once while typing, then reopen. | T4 in the wild; quit flush; `quick_check` |
| 5 | A long document (over 1 MB) with 10 or more pasted images. Print it. | The image store, P2.6c, the print stylesheet |
| 6 | Page preferences: a style, text size, per-document width, reading mode. A Persian or RTL document if you write one. | P2.9c, P2.13 |
| 7 | Export all, then move to a second machine or account if you have one (Help › Moving Computers). | Export round trip, golden import |
| 8 | Free use, plus the exit survey | The D0 bar |
| From Gate 4 | Pairs share a document on staging, comment, and reset the link. Then a 3-person session across Mac, Windows and Linux. | Live rows, comments, T12–T14 in the wild |

## Weekly check-in

A plain-text email each Monday. Testers can answer in one line each.

```text
TinyDocy beta, week N. About 5 minutes, reply inline.

1. Version (Settings › About › Copy Version Info):
2. On how many days this week did you write or edit in TinyDocy? (0–7)
3. Roughly how many documents do you have in it now?
4. Did anything go missing, look wrong, or fail to save? (yes/no; if yes, a line,
   and Copy Diagnostics if you can)
5. This week's task (<focus task>): done / skipped / stuck where?
6. The one thing that annoyed you most:
7. Would you keep using it if the beta ended today? (yes / maybe / no)
```

The owner copies the answers into a private spreadsheet keyed by tester ID.
Only aggregates go into a gate issue ("6 of 10 edited on 3 or more days").

## Feedback without accounts

**Help › Report a Problem…** opens a small native dialog:

1. **Email (default).** Opens the mail app with the subject
   `TinyDocy <version> problem` and a short template: what you did, what you
   expected, what happened, and whether a document is missing or wrong. One
   line asks for Copy Diagnostics. It goes to the feedback alias (D31). No
   account needed, and nothing is attached: no document text, no files.
2. **GitHub** (needs an account). Opens the `desktop-bug` issue form, which
   has a field for diagnostics and the reminder "Don't paste document text."

**Copy Diagnostics** carries only what desktop architecture §9 allows:
versions, channel, `format_version`; library counts and sizes; the last 200
log entries (codes and hashed ids only); crash dumps listed, and attached
only after a second consent. Any new field must be a count, an enum or a
hashed id; the privacy e2e test checks that.

## From feedback to issues

1. **Read the inbox twice a week** (Tuesday and Friday), and the same day for
   any message that says a document is missing or wrong.
2. **File each report as a GitHub issue,** sanitised: the tester ID only, no
   document text, diagnostics with hashed ids. Labels: `beta-feedback`, a
   severity, an area (`desktop` for the app).
3. **Severity and response:**

   | Sev | Meaning | Response |
   |---|---|---|
   | **S0** | Data loss or corruption, a document visible to others without consent, a security issue | **Reply within 2 working days** (plan P3.4); the same day if possible. Halt the rollout the same day if the report is plausible. Fix PR with a regression test that fails on `main` first. Hotfix. |
   | **S1** | Crash at launch, can't open the library, an update fails, can't type | Reply in 2 working days; fix in the next train or a hotfix |
   | **S2** | A feature is broken but has a workaround | Next train |
   | **S3** | Polish and copy | Batched into design-review follow-ups |

4. **Every fix PR links the issue** and carries a CHANGELOG entry (with a
   `Desktop:` line if the app changes). When it ships, reply to the tester
   with the version that fixes it.
5. **No fix is done until a test covers it,** at the lowest layer that can
   reproduce it.

A security report that arrives at the feedback alias is handled under
[`SECURITY.md`](../../SECURITY.md) instead: file it as a private advisory,
never as a public issue.

## Owner hours (Gate 3 → Gate 5)

| Task | Hours a week |
|---|---|
| Inbox and issue filing (twice a week, plus same-day S0 reads) | 1.0 |
| Weekly check-in: send, read, aggregate | 0.5 |
| Beta train: approve the release job, edit the feed, install on own Mac | 0.75 |
| Real-machine checks on Windows and Linux | 1.0 (less if the volunteers cover them) |
| Replies to testers, onboarding stragglers | 0.5 |
| Design reviews for beta fixes | 0.5–1.5 |
| From Gate 4: staging sessions and the 3-OS live check | +0.5–1.0 |
| **Normal week** | **about 4–6** |
| **A week with an S0 report** | **up to 10** |

## Success bar (D0) and exit to Gate 5

**D0 bar,** from check-ins only (no telemetry), checked at Gate 3 + 4 weeks
and again before Gate 5:

- At least 5 of 10 testers edited on 1 or more days a week in each of weeks 3
  and 4.
- At least 3 of 10 answer "yes" to question 7 in week 4.
- Zero unresolved S0 reports, and every S0 has a regression test.
- Every tester installed a signed build without help, or the install guide
  was fixed after the first one who needed it.

**Exit from the beta to Gate 5:**

- [ ] The D0 bar is met in two consecutive check-in rounds.
- [ ] At least 2 auto-update cycles completed on the beta channel by every
      active tester, with no manual reinstall.
- [ ] No S0 in the last 4 weeks. No open S1.
- [ ] From Gate 4: at least 4 testers used sharing and comments on staging
      for 2 weeks, and the 3-OS session passed.
- [ ] The plan §10 Gate 5 checklist and the strategy's §6 evidence table are
      complete.
- [ ] An exit survey (5 questions, by the same email channel) is collected
      from at least 7 testers.
