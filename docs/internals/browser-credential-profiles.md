# Browser credential profiles

Status: experimental contribution prototype

## Goal

Let an agent authenticate a development or staging preview without allowing the
agent, the T3 server, MCP, or ordinary browser diagnostics to observe the
credential value.

The first version is desktop-only and local-first. Profile metadata and
encrypted values live on the desktop browser host. No hosted service or external
secret manager is required.

## Trust boundary

```text
agent -> MCP server -> preview broker -> desktop renderer -> desktop main -> webview
          profile id + canonical project id only       secret resolves here
```

- The orchestration layer binds the canonical project id to the MCP credential.
- The agent can list redacted profiles for that project and request a named use.
- The renderer forwards only an opaque profile id, project id, field name, and
  semantic locator to the desktop main process.
- The main process authorizes the project, environment classification, live
  origin, expiry, and requested operation before decrypting the value.
- Password use is one protected operation: resolve, locate, recheck origin,
  fill, submit, wait for the password field to clear or the document to
  navigate, and clear before releasing the tab lock.
- Secret URLs are fetched by the trusted host session to consume cookies and
  redirects. The URL is never loaded into the webview or returned to the
  renderer; the webview is navigated only to the profile's public destination.

## Stored data

Safe metadata:

- opaque profile id and label
- canonical project id
- development or staging classification
- public login URL and exact allowed HTTPS origins
- optional username and role label
- available field names and purposes
- consent, expiry, timestamps, and coarse last-use result

Encrypted data:

- password fields
- secret URLs and tokens

Values are encrypted using Electron `safeStorage`. Linux is supported only when
Electron reports a protected backend; plaintext fallback is rejected. There is
no export or cross-device synchronization.

## Security invariants

1. Credential operations never accept or return a literal secret.
2. The browser host rejects a profile belonging to another project.
3. Development and staging are the only accepted environment classes.
4. Origins are normalized exact origins. Wildcards, credentials in URLs,
   non-HTTPS public origins, and unapproved frames are rejected.
5. Authorization is rechecked against the live top-level document immediately
   before injection.
6. Credential use is serialized with every other agent operation for the tab
   and, conservatively in version one, with credential use in every other tab.
7. Snapshots and evaluation are held behind the tab lock. Screenshots,
   recording frames, picture-in-picture frames, console capture, and network
   diagnostics are suppressed during the protected interval.
8. Timeline and audit events contain identifiers and coarse results only.
9. Older hosts fail closed through operation capability negotiation.
10. Provider, vault, redirect, and page errors are mapped to bounded redacted
    states; raw error objects and response bodies are not returned.

## Version-one limits

- Desktop host only; web and mobile cannot create or update values.
- No production profiles or override.
- No MFA, TOTP, passkeys, captchas, SSO scripting, iframe filling, or automatic
  provider adapters.
- One password field plus an optional submit locator per use. The agent remains
  responsible for public navigation, username entry, and intermediate clicks.
- Localhost HTTP is allowed only when explicitly listed; other origins require
  HTTPS.
- Profiles do not sync between machines.

## Provider seam

The vault implementation is internal for this prototype. The browser operation
depends on a narrow resolver contract that returns secret bytes for one
authorized use. Infisical, 1Password, Bitwarden, or another provider can later
implement that contract without changing MCP or preview operation schemas. A
public plugin API is intentionally deferred until adapter signing and permission
isolation have a reviewed design.

## Prototype findings and unresolved rollout work

The vertical slice deliberately exposes the places where a production design
still needs maintainer decisions:

- Electron `safeStorage` accepts and returns JavaScript strings. The prototype
  drops references promptly but JavaScript cannot guarantee memory zeroization.
- Profile setup is manual in Browser Settings. An agent receives a redacted
  empty list; it does not yet trigger a trusted setup prompt automatically.
- Version one implements only `always-for-project`. The `once` and
  `ask-each-time` contract values fail closed until host-local consent UX exists.
- Usernames are ordinary profile metadata. A future private-username option
  needs another protected field purpose and fill operation.
- "Production denied" is structural: production is not an accepted profile
  class. T3 cannot safely infer that an arbitrary origin is production, so an
  organization-level deny policy remains an upstream design question.
- Audit persistence is limited to last-use time and coarse result. A bounded
  local event ledger and orphan cleanup UI are not implemented.
- The native provider boundary is internal. Adding external adapters still
  requires a reviewed provider registry, installation trust, and permission
  model, but does not require changing agent or preview contracts.
- The protected-URL path relies on Electron session fetches applying response
  cookies to the target preview partition. That behavior needs packaged-app
  integration tests against a disposable redirect/cookie fixture before
  release.
- Existing provider sessions created before the project-binding contract have
  no project id and therefore lose browser capability until restarted. This is
  the intended fail-closed migration behavior.
- Cross-device sync, web/mobile setup, headless mode, MFA, passkeys, captchas,
  and production authentication remain out of scope.

## Negative assurance

Tests use sentinel secrets to verify encrypted-at-rest storage, redacted profile
lists, bounded IPC schema failures, redacted CDP failures, sanitized result
URLs, protected-URL consumption without browser navigation, exact origin and
project rejection, unavailable-vault failure, and cross-tab credential
serialization. Packaged Electron integration, cookie persistence, delayed
diagnostic events, crash reporting, and telemetry capture need dedicated release
assurance before the feature can move out of experimental status.
