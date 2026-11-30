# Desktop Signing Runbook

How a desktop release gets signed (plan P3.2, D35): what the owner sets up
once, what `release-desktop.yml` does with it, and how to check a signed
build by hand. The release itself (tags, cadence, halt, renewals, key
compromise) is in the desktop release runbook (P3.4); this file is its
signing section.

## What runs where

`release-desktop.yml` builds the installers in `package`, with no secrets.
Then `sign` signs them in the `desktop-release` environment, after the owner
approves the run. `sign` checks out nothing and installs nothing of its own:

- **macOS** uses only the runner's own tools:
  1. It imports the Developer ID Application certificate into a temporary
     keychain and checks there is exactly one identity for `APPLE_TEAM_ID`.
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
- **Windows** signs `*-setup.exe` with Azure Artifact Signing over OIDC:
  `azure/login`, then `azure/artifact-signing-action`. These are the only
  actions a job with secrets may use besides artifact upload and download
  (`workflow-permissions.test.ts`). The signing action fetches Microsoft's
  pinned signing tools, never from the Actions cache. No Windows secret is
  stored. The job then checks that the signature is valid and timestamped,
  and that its certificate CN is exactly `WINDOWS_PUBLISHER_NAME`.
- **Both:** it rewrites `sha512` and `size` in every `latest*.yml` and
  `beta*.yml` for the re-signed files, and deletes their block maps, so
  updaters download the signed files whole. Linux has nothing to sign: its
  update manifests are signed with the feed (P3.3).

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

**If Azure validation isn't available for the organisation:** today an OV
certificate comes in a cloud HSM (CA/B Forum rules since June 2023, so
there is no `.pfx` to store). Its vendor's signing tool would be a new
allowlisted action, decided in its own PR.

### After setting them

1. Run a dry run (Actions › Release desktop › Run workflow). It never signs,
   but it proves the build still passes.
2. Push a `desktop-v…-beta.N` tag and approve both `sign` legs. The run
   summary must say "mac: signed" and "windows: signed".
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

A fresh download that opens with no Gatekeeper prompt beyond "downloaded
from the internet" meets the P3.2 exit criterion.

**Windows (PowerShell):**

```powershell
Get-AuthenticodeSignature .\TinyDocy-<v>-setup.exe | Format-List Status, SignerCertificate, TimeStamperCertificate
```

`Status` is `Valid`, and the signer's CN is `WINDOWS_PUBLISHER_NAME`.
SmartScreen may still show "Windows protected your PC" for a new build: its
reputation is per file hash, so every release starts cold (brand design
§4.2). That's the documented note; it isn't a signing failure.

## Known gaps

- **Windows:** only the NSIS installer is signed. The installed
  `TinyDocy.exe` and the uninstaller inside it aren't. The installer is what
  SmartScreen, Defender's download check and the updater verify. Signing
  the inner files needs a two-pass build: sign the unpacked app, then let
  NSIS pack it. That's a P3.2 follow-up, wanted before Smart App Control
  users (Windows 11) report blocks.
- **macOS:** the update zip exists once P3.3 adds the `zip` target; its app
  is stapled; the DMG's copy is notarized
  but not stapled inside the image, because Gatekeeper checks it online on
  first launch. Stapling it would change the notarized DMG.
