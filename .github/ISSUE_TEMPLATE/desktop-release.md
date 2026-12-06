---
name: Desktop release checklist
about: One per desktop build (beta, stable, hotfix or security). Owner and QA only.
title: "Desktop <version>"
labels: ["desktop-release"]
---

<!--
The release checklist (test and release strategy §4.4 and §5.3), filed for
every desktop build. QA prepares it, the owner signs it. Steps and
background: docs/operations/desktop-release-runbook.md. Never put a tester's
name here: tester IDs (T01–T10) only.
-->

**Version:** `desktop-v<version>` · **Kind:** weekly beta / gate release (Gate _) / stable promotion / hotfix / security
**Commit:** <sha on main> · **`IPC_BUILD`:** <sha> · **`format_version`:** <n> · **`DOC_SCHEMA`:** <n> · **`CLIENT_SCHEMA`:** <n>
**Notes:** `desktop/whats-new/<version>.md` (release-prep PR #<n>)

## Evidence

- [ ] **Gate release:** the nightly streak meets the gate (link the streak issue). **Weekly beta:** the train rule holds (CI green; the durability set passed the last 2 nights; no open S0). **Hotfix or security:** the hotfix evidence set is attached and the waiver recorded below.
- [ ] CI green on the tagged commit of `main`. No open S0 or S1 for this version.
- [ ] The release job is green: provenance, SBOM, signature and notarization verified; the artifacts contain no dev-bridge or test-hook marker.
- [ ] On real machines, at least one per OS: fresh install, N-1 → N update, uninstall and reinstall (library and backups survive), and a document over 1 MB with images.
  - [ ] macOS (owner)
  - [ ] Windows (T__)
  - [ ] Linux (T__)
- [ ] Gatekeeper shows no block. SmartScreen behaves as the install help page says.
- [ ] Startup and typing on the owner's M1 and a Windows laptop are within the architecture §10 targets.
- [ ] The release notes are reviewed, and Help › What's New shows the same notes.
- [ ] **Blocking while sharing is on (release builds since #469):** the published desktop privacy text describes shared documents (`docs/operations/privacy-desktop-draft.md` open item 5), not "Nothing from your documents". Don't tag until it does.
- [ ] The feed is edited for the rollout start, and the halt has been rehearsed on the beta channel this gate (date: ____).
- [ ] **Live releases only:** the `staging` project is green; the 3-OS live session ran; a share link survived a link-scanning mail service.

## Gate additions (delete the rows that don't apply)

- [ ] **Gate 2:** the internal build installs on all 3 OSes. T1–T8 and T16–T18: a 5-day streak. No open data-loss bug. The 10 testers named and onboarded.
- [ ] **Gate 3:** the plan §10 Local list. A 7-day streak. The release runbook followed once on a beta (its Dry runs table). The privacy page's summary and `#desktop` section, the Help pages and the feedback alias live. The halt rehearsed. The D33 trademark answer and D35 organisation signing in hand (this build locks the install identifiers).
- [ ] **Gate 5:** the plan §10 v1 list. A 7-day streak including T9–T15, T19 and `library-soak`. The beta exit. The download page and README live. The announcement drafted. The phones §9.4 real-device checklist; `#my-documents` live.
- [ ] **Stable v1.0 (and every stable promotion):** plan §10's Stable list. The schema-floor rehearsal recorded in the schema rollout runbook. The phones §9.4 checklist.

## Rollout

| Step | Channel | `stagingPercentage` | Date and time (UTC) | Inbox checked, no new S0/S1 |
|---|---|---|---|---|
| Start | | | | |
| | | | | |
| 100% | | | | |

## Waivers and follow-ups

- Waiver (hotfix or security only, never for a `format_version` change):
- `minimumReleaseAge` exception to remove after (date), PR:
- Defender or SmartScreen submissions (ID):

## Sign-off

- [ ] QA prepared it: ____
- [ ] Owner signed it: ____
