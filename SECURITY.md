# Security Policy

TinyDocy is a collaborative editor with a public web sandbox at
[tiny.docs.plus](https://tiny.docs.plus) and a desktop app (in beta). We take
reports about either seriously and will credit you if you'd like.

## Reporting a vulnerability

**Please don't open a public issue, pull request or discussion for a security
problem.** Report it privately instead:

1. **GitHub (preferred):** use [Report a vulnerability](https://github.com/docs-plus/editor/security/advisories/new)
   on this repository's Security tab. It needs a GitHub account and keeps the
   report private between you and the maintainers.
2. **Email:** `SECURITY CONTACT: the owner fills this in before Gate 3`
   <!-- OWNER: replace the line above with the security contact address,
        e.g. a security@ alias on the docs.plus domain. Until then, use the
        GitHub route above. -->
3. **If neither works** (the GitHub form isn't enabled yet and the email line
   above is still a placeholder), open a public issue that says only "I have a
   security report, please give me a private contact", with no details.

Please include:

- what is affected (the web app, the collaboration server, or the desktop app
  with its version from Settings › About › Copy Version Info) and on which OS;
- the steps to reproduce, or a proof of concept;
- what an attacker could do with it.

Never include other people's documents. If your proof of concept needs a
document, use one you made for it.

## What happens next

| When | What |
|---|---|
| Within 1 working day | We acknowledge the report and start triage. |
| Within 7 days of confirming it | A fix ships: the web app deploys continuously; a desktop fix reaches 100% of the stable channel through a security release (see the [desktop release runbook](docs/operations/desktop-release-runbook.md#security-releases-within-7-days)). If a fix needs longer, we tell you why and when. |
| After the fix is out | We publish an advisory and a CHANGELOG entry, crediting you unless you'd rather not be named. |

Please give us that time before you disclose publicly.

## Scope

In scope:

- this repository's code: the web app, the Hocuspocus collaboration server
  and its guardrails, and the desktop app (Electron shell, IPC, storage);
- the hosted instance at tiny.docs.plus and its sync endpoint;
- desktop builds we publish (signatures, the update feed, installers).

Not a vulnerability by itself:

- **The public sandbox is public by design.** Everyone who opens
  tiny.docs.plus sees and edits the same documents, as the site says. Reading
  or changing sandbox content is not a finding; getting around a limit (size,
  rate, tombstones, origin checks) or reaching another user's private desktop
  or library data is.
- Reports from automated scanners without a demonstrated impact.
- Missing hardening headers on pages that carry no user data, unless you show
  an exploit.

## Testing rules

- **Test locally, not against tiny.docs.plus.** The README's Quick start runs
  the whole stack on your machine. Don't run scanners, fuzzers or load tests
  against the hosted sandbox, and don't try to deny service to it.
- Don't access, change or delete documents you didn't make.
- Stop and report as soon as you've confirmed a problem.

## Supported versions

| Product | Supported |
|---|---|
| Web app and server | The current deployment of `main` (tiny.docs.plus). |
| Desktop app | The latest release on each channel (beta, and stable from 1.0.0). Older builds get fixes by updating. |
