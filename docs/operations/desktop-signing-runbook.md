# Desktop Signing Runbook

How a desktop release gets signed (plan P3.2, D35): what the owner sets up
once, what `release-desktop.yml` does with it, and how to check a signed
build by hand. The release itself (tags, cadence, halt, renewals, key
compromise) is in the desktop release runbook (P3.4); this file is its
signing section.

## What runs where

`release-desktop.yml` builds the installers in `package` (macOS, Linux)
and `package-windows`, with no secrets.
Three signing jobs run in the `desktop-release` environment, each after the
owner approves it:
- `sign-mac`;
- `sign-windows-app`;
- `sign-installer`, which comes later, after `installer-windows` builds the
  Windows installer with no secrets.

None of them checks out code or installs anything of its own.

**What the signing jobs trust, and what they catch.** The build jobs
(`package`, `package-windows`, `installer-windows`) are trusted builds: they
install dependencies with `bun install --frozen-lockfile`, and a compromised
dependency there could build a malicious app that then gets signed. The
signing jobs don't defend against that; the lockfile, `bun audit`,
`minimumReleaseAge` and the SBOM do. What the signing jobs do catch is a
file swapped or added between a build and its signing (an overwritten
artifact, or a later job tampering with it):
- each Windows build reports the SHA-256 of what it hands on as a **job
  output**, outside the artifact, and the next job recomputes it before
  doing anything;
- `sign-windows-app` also checks the harvest is exactly `elevate.exe` and
  one uninstaller, matching their recorded hashes;
- `sign-installer` also checks there is exactly one `*-<version>-setup.exe`.

So a stray `payload.exe` is never signed with the publisher's certificate.

- **macOS** (`sign-mac`) uses only the runner's own tools:
  1. It imports the Developer ID Application certificate into a temporary
     keychain and checks there is exactly one identity for `APPLE_TEAM_ID`.
     `security import` takes the `.p12` password only as a command-line
     argument. The runner is single-use and the value is masked in the log.
     The `.p12` file is deleted when the step ends, and the keychain is
     deleted even if the import fails.
  2. For each DMG it makes a writable copy and signs the app inside out:
     every Mach-O file, then each framework and helper, then the app. Every
     signature carries the hardened runtime and a secure timestamp, and the
     app and its helpers get `desktop/build/entitlements.mac.plist`
     (`allow-jit` only; the file says why).
  3. It converts the DMG back, keeping its window layout, and signs the DMG.
  4. `xcrun notarytool submit --wait` with the App Store Connect API key,
     then `stapler staple` and `stapler validate`.
  5. It rebuilds the update zip (P3.3) from the notarized app, stapled.
  6. It verifies: `codesign --verify --deep --strict`, the Team ID, the
     hardened runtime, and `spctl` must report "Notarized Developer ID" for
     the app and accept the DMG.
  7. It deletes the keychain, even on failure.
- **Windows** signs in **two passes**, so the installer and everything it
  installs are signed. electron-builder never runs in a job that can sign:
  1. `package-windows` builds the unpacked app. A throwaway NSIS build on a
     copy of it then *harvests* the two binaries NSIS adds and would sign
     mid-build: `elevate.exe` and the uninstaller. electron-builder's sign
     hook (`desktop/build/windows-sign-hook.mjs`) copies them out and
     records their SHA-256. The job reports a hash over all of it as an
     output.
  2. `sign-windows-app` signs every `.exe` and `.dll` of the unpacked app
     that isn't validly signed yet (`TinyDocy.exe` and Electron's DLLs;
     Microsoft's own keep their signatures), plus the two harvested
     binaries.
  3. `installer-windows` (no secrets) builds the NSIS installer from that
     signed folder with `--prepackaged`. NSIS makes `elevate.exe` and the
     uninstaller again, byte-identical, since NSIS output doesn't depend on
     the app payload (checked 2026-11-30). The sign hook swaps in the signed
     copies, and refuses any file whose bytes differ from the harvest. The
     job then installs the result and checks that every installed `.exe`
     and `.dll`, the uninstaller included, is validly signed. It also
     checks the fuses and licence notices. On unsigned runs (every dry run)
     it builds once more from a changed copy of the app, discarded, to
     prove on Windows that NSIS output doesn't depend on the payload.
  4. `sign-installer` signs `*-setup.exe`.

  Without Windows credentials, step 2 passes the app through unsigned,
  step 4 is skipped, and the run says "windows: unsigned".

  Both signing steps use Azure Artifact Signing over OIDC with the runner's
  own `signtool`:
  1. **Before any credential exists**, it downloads Microsoft's signing
     client (the NuGet package `Microsoft.ArtifactSigning.Client`, which
     holds the signtool "dlib"). The version and SHA-256 are pinned in the
     workflow, and the DLL must carry Microsoft's valid Authenticode
     signature. Nothing is installed: the package is unzipped into the
     runner's temp folder.
  2. `azure/login` exchanges the job's OIDC token for an Azure CLI session.
     Besides artifact upload and download, it's the only action a job with
     secrets may use (`workflow-permissions.test.ts`). No Windows secret is
     stored.
  3. `signtool sign /dlib … /dmdf metadata.json` signs and timestamps
     (`timestamp.acs.microsoft.com`). The dlib reads the CLI session.
  4. The job checks that each signature is valid and timestamped, and that
     its certificate CN is exactly `WINDOWS_PUBLISHER_NAME`.

  Not `azure/artifact-signing-action`: it installs a PowerShell module and
  NuGet tools at run time, after the login, which the secrets-job rule
  forbids.
- **Afterwards, in `release` (no secrets):**
  - For every file in `latest*.yml` and `beta*.yml` whose bytes changed in
    signing, it rewrites `sha512` and `size` and drops its block map, so
    updaters download the signed files whole.
  - Unchanged files (Linux, any dry run) stay exactly as built.
  - Linux has nothing to sign: its update manifests are signed with the
    feed (P3.3).

**Credentials are all or nothing per OS:**

| What is set | Result |
|---|---|
| none | The files pass through unchanged; the run summary says "unsigned" and warns. |
| all | Signed, notarized (macOS), verified; the summary says "signed". |
| some | The job fails and names the missing ones. Nothing is published. |

The build learns its signer at build time, on tag runs only:
- the Windows publisher name, through `TINYDOCY_UPDATE_PUBLISHER_NAME`;
- the macOS Team ID, through `TINYDOCY_UPDATE_MAC_TEAM_ID`.

The updater (P3.3) installs updates only from that signer, and otherwise
offers Download update. That is why a half-configured OS fails instead of
shipping unsigned: such a build would refuse its own updates.

## Owner checklist

All names are exact. Repository variables live in Settings › Secrets and
variables › Actions › Variables. The others belong to the `desktop-release`
environment (Settings › Environments).

### macOS (Apple Developer Program, organisation enrolment, D35)

| Name | Kind, where | Value |
|---|---|---|
| `APPLE_TEAM_ID` | variable, **repository** | The 10-character Team ID (Membership details). It's public: it appears in every signature. |
| `APPLE_CERTIFICATE_P12` | secret, environment | A **Developer ID Application** certificate and its private key, exported from Keychain Access as `.p12`, then base64: `base64 -i cert.p12 \| pbcopy`. |
| `APPLE_CERTIFICATE_PASSWORD` | secret, environment | The `.p12` export password. |
| `APPLE_API_KEY_P8` | secret, environment | An App Store Connect API key (Users and Access › Integrations › Team Keys, role Developer), the `AuthKey_<id>.p8` file base64-encoded: `base64 -i AuthKey_XXXX.p8 \| pbcopy`. |
| `APPLE_API_KEY_ID` | secret, environment | That key's Key ID. |
| `APPLE_API_ISSUER` | secret, environment | The Issuer ID shown above the keys. |

The certificate's name, "Developer ID Application: <organisation> (<Team
ID>)", is the signer name that D33 locks at the first signed Gate 3 build.

### Windows (Azure Artifact Signing, formerly Trusted Signing)

1. In Azure, create an Artifact Signing account and complete **Public
   Trust** identity validation as the organisation (D35). Then create a
   certificate profile of type Public Trust.
2. Register an app (Microsoft Entra ID › App registrations) and give it the
   **Certificate Profile Signer** role on the account (listed as "Artifact
   Signing Certificate Profile Signer", or "Trusted Signing …" before the
   rename).
3. On the app, add a federated credential:
   - issuer `https://token.actions.githubusercontent.com`
   - subject `repo:docs-plus/editor:environment:desktop-release`
   - audience `api://AzureADTokenExchange`

| Name | Kind, where | Value |
|---|---|---|
| `WINDOWS_PUBLISHER_NAME` | variable, **repository** | The certificate subject's CN exactly as the profile issues it (the validated organisation name). The updater compares it character for character. |
| `AZURE_CLIENT_ID` | variable, environment | The app registration's Application (client) ID. |
| `AZURE_TENANT_ID` | variable, environment | The Directory (tenant) ID. |
| `AZURE_SUBSCRIPTION_ID` | variable, environment | The subscription that holds the signing account. |
| `AZURE_SIGNING_ENDPOINT` | variable, environment | The account's region endpoint, e.g. `https://eus.codesigning.azure.net/`. |
| `AZURE_SIGNING_ACCOUNT` | variable, environment | The Artifact Signing account name. |
| `AZURE_CERTIFICATE_PROFILE` | variable, environment | The certificate profile name. |

None of these is a secret: OIDC replaces the client secret, and the job can
sign only after the environment's approval.

**What limits the OIDC token to releases:**
- The federated credential trusts the environment
  (`environment:desktop-release`), not a ref.
- So the scoping rests on the environment allowing only tags `desktop-v*`,
  on the tag ruleset (only the owner creates those tags), and on the
  required approval.
- Only the two Windows signing jobs hold `id-token: write`; `sign-mac` has
  a read-only token.
- Want the ref in the trust as well? Customise the repository's OIDC
  subject claim to include `ref` (`gh api -X PUT
  repos/docs-plus/editor/actions/oidc/customization/sub`), then match
  `…:environment:desktop-release:ref:refs/tags/desktop-v…` in Azure. That's
  an owner choice; the defaults above already need the owner's tag and
  approval.

**Updating the signing client:**
1. Pick a newer `Microsoft.ArtifactSigning.Client` version (check its
   README's .NET requirement against the runner).
2. Download the `.nupkg` from `api.nuget.org/v3-flatcontainer/…`.
3. Check `bin/x64/Azure.CodeSigning.Dlib.dll` is signed by Microsoft.
4. Change `CLIENT_VERSION` and `CLIENT_SHA256` together in
   `release-desktop.yml`.

**If Azure validation isn't available for the organisation:** today an OV
certificate comes in a cloud HSM (CA/B Forum rules since June 2023, so
there is no `.pfx` to store). Its vendor's signing tool would be a new
allowlisted action, decided in its own PR.

### After setting them

1. Run a dry run (Actions › Release desktop › Run workflow). It never signs,
   but it proves the build still passes.
2. Push a `desktop-v…-beta.N` tag. Approve `sign-mac` and
   `sign-windows-app` (together), then `sign-installer` once
   `installer-windows` has passed. The run summary must say "mac: signed"
   and "windows: signed".
3. Check one download per OS by hand (below), then follow the release
   runbook.

## Checking a signed build by hand

**macOS:**

```bash
spctl --assess --type open --context context:primary-signature -vv TinyDocy-<v>-arm64.dmg
xcrun stapler validate TinyDocy-<v>-arm64.dmg
# after installing:
codesign --verify --deep --strict --verbose=2 /Applications/TinyDocy.app
codesign -dv --verbose=2 /Applications/TinyDocy.app 2>&1 | grep -E 'Authority|TeamIdentifier|flags'
spctl --assess --type execute -vv /Applications/TinyDocy.app   # source=Notarized Developer ID
```

Then **launch the app and open a document**: double-click a `.tinydoc`
file, or create a document in the library and type in it. That covers the
main process and a renderer under the hardened runtime. A fresh download
that opens with no Gatekeeper prompt beyond "downloaded from the internet"
meets the P3.2 exit criterion.

**How `allow-jit` alone was proven (2026-11-30):**
- The `0.2.0-beta.1` DMG was re-signed with the workflow's own signing
  step, ad hoc, with the hardened runtime and `allow-jit`.
- `desktop/build/release-smoke.ts` then passed: library opened, second
  instance handed over, no inspector, clean close. No renderer crash was
  reported.
- Ad hoc signatures carry no Team ID, so that run also needed
  `disable-library-validation`; without it dyld refuses Electron
  Framework. A real Developer ID gives every component the same Team ID,
  so the shipped entitlements leave it out.
- The first signed build is the check that this holds with the real
  identity: the launch above, on each Mac tester's machine at Gate 3.

**Windows (PowerShell):**

```powershell
Get-AuthenticodeSignature .\TinyDocy-<v>-setup.exe | Format-List Status, SignerCertificate, TimeStamperCertificate
# after installing: every binary, the uninstaller included
Get-ChildItem "$env:LOCALAPPDATA\Programs\TinyDocy" -Recurse -Include *.exe, *.dll |
  Get-AuthenticodeSignature | Format-Table Status, Path
```

`Status` is `Valid`, and the signer's CN is `WINDOWS_PUBLISHER_NAME`.
SmartScreen may still show "Windows protected your PC" for a new build: its
reputation is per file hash, so every release starts cold (brand design
§4.2). That's the documented note; it isn't a signing failure.

## Known gaps

- **Windows:** a release needs two approvals: `sign-mac` with
  `sign-windows-app`, then `sign-installer` about 10 minutes later. That's
  the price of signing the installed app, its uninstaller and
  `elevate.exe` without electron-builder ever running next to the signing
  credentials.
- **Windows, NSIS determinism:** if a future NSIS or electron-builder
  makes the second build's `elevate.exe` or uninstaller differ from the
  harvest, `installer-windows` fails with "<file> differs from the
  harvested build". Nothing unsigned ships. The fix is to find what made
  the output vary.
- **macOS:** the update zip exists once P3.3 adds the `zip` target; its app
  is stapled; the DMG's copy is notarized
  but not stapled inside the image, because Gatekeeper checks it online on
  first launch. Stapling it would change the notarized DMG.
