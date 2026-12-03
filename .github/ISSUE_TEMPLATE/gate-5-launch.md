---
name: Gate 5 launch (desktop public beta)
about: The public launch checklist and announcement draft. Owner only.
title: "Gate 5: TinyDocy <version> public beta"
labels: ["desktop-release"]
---

<!--
Brand design §4.8 and test and release strategy §5.3 (Gate 5) and §5.8.
The release itself is a desktop-release issue; this one covers the website,
the claims and the announcement. Every claim the announcement makes must be
a "backed" row in brand/press/claims.md.
-->

**Release:** `desktop-v<version>` (release issue #<n>) · **Notes:** tiny.docs.plus/releases#<anchor>

## Website

- [ ] `NEXT_PUBLIC_PRODUCT_PAGES=1` in `deploy/production.env`, deployed: `/releases`, its feed, the desktop JSON-LD node and the `llms.txt` section are live
- [ ] `/download` live; every link downloads; checksums verified on a second machine against `SHA256SUMS`
- [ ] `/releases` shows `<version>`; the in-app What's New matches it
- [ ] `/privacy` (all sections) and `/terms` live; controller and contact filled
- [ ] OG previews checked for `/download` and `/` (both registers)
- [ ] JSON-LD validated (Rich Results Test); sitemap resubmitted in Search Console; `llms.txt` updated
- [ ] axe and keyboard pass on `/download`, `/releases`, `/privacy`; the video transcript is present
- [ ] README Download section links `/download`

## Claims

- [ ] Every row of `brand/press/claims.md` is **backed** on this release's CI run, or its claim is cut from the copy (`lib/site-config.ts`, the press kit, this announcement)
- [ ] The announcement uses the privacy sentence as written, never a stronger one

## Press and community

- [ ] Press kit (`brand/press/`): the mark (plated, unplated), lockups, three screenshots, the blurb, the pronunciation line
- [ ] Halt rehearsed; the feedback alias watched for the first 72 hours
- [ ] Defensive domain redirect live (if registered)
- [ ] Posted on Discord, the docs.plus site and GitHub (Hacker News or Product Hunt only if the owner chooses)

## Announcement draft

<!-- Plain, short, sentence case; no "secure", "encrypted", "forever", no
     exclamation marks, no competitor names (brand design §3.5). -->

> **TinyDocy for your computer is in public beta.**
>
> TinyDocy is a free, open-source document editor for Mac, Windows and
> Linux that keeps your documents on your computer. It works offline and
> needs no account. Nothing you write leaves this computer unless you share
> it or keep backups in a cloud folder. Update checks send only the app
> version and your system.
>
> Documents start with a title, and their sections fold, drag and filter
> from an outline beside the page. A Library with folders, tags and Quick
> Open keeps them in reach.
>
> Download it at tiny.docs.plus/download. What's in this release:
> tiny.docs.plus/releases. TinyDocy is made by docs.plus.
