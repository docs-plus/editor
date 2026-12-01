# Draft: installing TinyDocy (help pages)

**Status: draft for the owner's review. Not published.** This is the copy for
the install help pages Gate 3 testers need (brand design §5 item 10: "Install
help pages (Gatekeeper none, SmartScreen, Linux)", owned by P3.4). The same
text feeds the onboarding email (`desktop-beta-program.md`) and, at Gate 5,
the `/download` page (brand design §4.2, OB4). Where the pages finally live
(bundled Help, P2.9b, or a web page linked from the tester email) is the
owner's call; the copy doesn't change.

Facts come from the S3 packaging spike
([write-up](../research/2026-11-16-spike-s3-packaging-updates.md)), brand
design §4.2–§4.3 and the release runbook. Version numbers and file names
below are examples.

**Rules for this copy:** never tell anyone to pass `--no-sandbox` or to turn
off Gatekeeper, SmartScreen or Defender; say what the person sees, in the
system's own words, then the one action to take.

---

## Install TinyDocy on a Mac

**You need** macOS 13 Ventura or later. *(Electron 44 and later need macOS
13; check against the Electron version of the build.)*

1. Download the file for your Mac:
   - **Apple silicon** (M1 and later): `tinydocy-<version>-arm64.dmg`
   - **Intel processor**: `tinydocy-<version>-x64.dmg`

   Not sure? Apple menu  › About This Mac: "Chip" means Apple silicon,
   "Processor" means Intel.
2. Open the downloaded file and drag **TinyDocy** to **Applications**.
3. Open TinyDocy from Applications. The first time, macOS asks: *"TinyDocy"
   is an app downloaded from the Internet. Are you sure you want to open
   it?* Choose **Open**.

That's all: TinyDocy is signed and notarized by Apple, so macOS doesn't block
it. Updates install by themselves when you quit the app. *(Install on quit
and the macOS `zip` update target are P3.3, #240.)*

**If macOS says it can't check the app for malicious software**, or that it
"cannot be opened": you have an early test build that isn't signed (Gate 2
testers only). Choose **Done**, then open **System Settings › Privacy &
Security**, scroll to Security, and choose **Open Anyway** next to the
TinyDocy message. Confirm with your password. You only do this once. If you
didn't expect an unsigned build, don't open it: write to us first.

**Intel build on an Apple silicon Mac?** It works, through Rosetta, but more
slowly, and updates keep the Intel build. Download the Apple silicon file and
install it over the old one; your documents stay where they are.

---

## Install TinyDocy on Windows

**You need** Windows 10 or 11, 64-bit (x64). Windows on Arm isn't supported
yet.

1. Download `tinydocy-<version>-setup.exe`.
2. Open it. TinyDocy installs for your account (no administrator password)
   and opens.

**If Windows says "Windows protected your PC"** (Microsoft Defender
SmartScreen): this appears for new apps and new versions until enough
people have installed them. Choose **More info**, check that the publisher
is **[publisher name from signing]**, then choose **Run anyway**. If the
publisher is missing or different, don't run it: write to us.

**If Microsoft Defender removes the file or says it found a threat**, don't
restore it yourself. Write to us with the detection name from Windows
Security › Protection history. We check the file against our published
checksum and ask Microsoft to correct the detection (see the release
runbook's Defender steps), then tell you when to download again.

**Uninstalling:** Settings › Apps › Installed apps › TinyDocy › Uninstall.
Your documents stay in `%LOCALAPPDATA%\TinyDocy\library`.

---

## Install TinyDocy on Linux

**You need** a 64-bit (x64) Linux desktop. Tested on **[the testers'
distributions, e.g. Ubuntu 24.04 LTS (GNOME, Wayland)]**.

### Ubuntu, Debian and similar: the `.deb` (recommended)

1. Download `tinydocy_<version>_amd64.deb`.
2. In a terminal, in the download folder:

   ```sh
   sudo apt install ./tinydocy_<version>_amd64.deb
   ```

3. Open TinyDocy from your applications.

On Ubuntu 24.04 and later, use the `.deb`: it installs the security profile
Ubuntu needs to run TinyDocy with its sandbox on. `.tinydoc` files and
`tinydocy://` links open in the app.

### Other distributions: the AppImage

1. Download `tinydocy-<version>-x86_64.AppImage`.
2. Make it executable: right-click › Properties › allow executing it as a
   program, or `chmod +x tinydocy-<version>-x86_64.AppImage`.
3. Double-click it, or run `./tinydocy-<version>-x86_64.AppImage`.

**If nothing happens, or you see an error about FUSE or `libfuse.so.2`**,
install FUSE 2. On Ubuntu 24.04 and later: `sudo apt install libfuse2t64`;
on Ubuntu 22.04: `sudo apt install libfuse2`. Then try again.

On Ubuntu 24.04 and later, the AppImage runs without Chromium's sandbox
(its launcher turns it off, because Ubuntu restricts what the sandbox needs).
Use the `.deb` there instead.

### Updates on Linux

**[Owner decision pending, S3 / P3.3:]** the AppImage updates itself when you
quit. For the `.deb`, either the app asks for your password to install an
update, or it shows **Download update** and you install the new `.deb` as
above.

---

## Check your download (optional)

Each release publishes SHA-256 checksums in `SHA256SUMS` beside the files
(the release job writes it, #234), and beta testers get the sums by email
with their download links (strategy §5.8). Compare yours:

- macOS and Linux: `shasum -a 256 <file>` (or `sha256sum <file>`)
- Windows (PowerShell): `Get-FileHash <file>`

The value must match the one listed for that file exactly.

With a GitHub account you can also check that our release workflow built the
file from that version's tag:

```sh
gh attestation verify <file> --repo docs-plus/editor \
  --signer-workflow docs-plus/editor/.github/workflows/release-desktop.yml \
  --source-ref refs/tags/desktop-v<version>
```

## Where are my documents?

| | Library folder |
|---|---|
| macOS | `~/Library/Application Support/TinyDocy/library` |
| Windows | `%LOCALAPPDATA%\TinyDocy\library` |
| Linux | `~/.config/TinyDocy/library` |

Uninstalling never deletes it. Help › Where Are My Documents? opens it.

## Still stuck?

Write to **[feedback address]** (no account needed), or open an issue with
the "Desktop app problem" form on GitHub. Tell us your system and what you
saw on screen; a screenshot helps.

---

## Notes for the owner

- **Gatekeeper wording** is macOS 15+ (the right-click › Open bypass is
  gone; Open Anyway is in Privacy & Security). Re-check the exact dialog text
  on the Gate 3 Mac before publishing.
- **Publisher name** (SmartScreen, Settings › Apps) comes from D35's signing
  identity.
- **The `.deb` update path** is open (S3 conclusion 3): in-app `pkexec dpkg
  -i` or Download update. The Linux "Updates" paragraph waits on it.
- **File names** come from `artifactName` in
  `desktop/build/electron-builder.yml` (`${name}` is `tinydocy`) and match
  S3's artifacts (`tinydocy_0.0.2_amd64.deb`, `tinydocy-0.0.4-x86_64.AppImage`);
  update this page if P3.1 renames them.
- **Updates on quit** (macOS, Windows, the AppImage) depend on P3.3 (#240)
  shipping in the same build; until then testers install each build from
  its link.
- **"Uninstalling never deletes it"** is to verify on the Gate 3 real
  machines (the release checklist's uninstall-and-reinstall row), on each
  OS, before publishing.
- **Help › Where Are My Documents?** is planned with the bundled Help
  (P2.9b); until then point testers at Settings › Storage.
