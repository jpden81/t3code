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

## External credential-broker experiment

[Infisical Agent Vault](https://github.com/Infisical/agent-vault) is a close
provider-neutral match for the external-provider use case. It is an open-source
vault and HTTP credential proxy: an agent sends a request without the real
credential, and Agent Vault injects the credential at the proxy boundary. Its
vault can use Agent Vault's encrypted local store or an external credential
store such as Infisical. This avoids adding Infisical retrieval logic to T3.

The desktop prototype now has a host-local connection broker in Browser
Settings. A trusted user supplies:

- a credential-free HTTPS proxy endpoint
- a Basic-auth username/token and password/vault scope
- the interception root CA certificate
- exact origins that may use the proxy

Only ciphertext from Electron `safeStorage`, the endpoint, an interception-CA
fingerprint, and the origin allowlist are persisted. The trusted desktop
settings renderer holds setup values only while the local form is open and
sends them over desktop IPC to the main process. The main process answers an
exact Electron proxy-authentication challenge for the matching preview session;
the preview renderer, T3 server, coding provider, agent tools, and child-process
environment receive neither proxy credential. Removing a connection resets the
session to direct networking and drops pooled connections.

An environment-local PAC endpoint routes only the configured origins through
the broker. Other origins stay direct. The PAC source contains public routing
metadata only. T3 rechecks the target origin, proxy host and port, Basic scheme,
preview session, and first authentication attempt before decrypting the proxy
credential. The browser session accepts the normal Chromium certificate result,
or an otherwise unknown chain only when it reaches the pinned interception CA
for the proxy or an allowed origin.

Agent Vault's transparent proxy currently speaks plain HTTP and carries its
session token in hop-by-hop `Proxy-Authorization`. T3 deliberately does not send
that credential over a non-TLS remote link. A direct Agent Vault deployment
therefore needs a trusted-network/localhost exception that has not been accepted
for this prototype, or an HTTPS transport wrapper in front of the proxy. The
outer endpoint should use a publicly trusted certificate; the CA entered in T3
is the Agent Vault interception root used for brokered target certificates.

The control plane is not integrated. T3 does not mint sessions, call the Agent
Vault SDK, fetch a CA, rotate tokens, or read credentials. An operator currently
creates a vault-scoped session outside T3 and enters the proxy connection once
in the trusted desktop form. Agent Vault documents scoped sessions with a
configurable five-minute to seven-day lifetime; expiry therefore needs an
update/reconnect flow before this can be considered finished.

For strict isolation, Agent Vault recommends running the vault on a separate
machine from the agent. A same-host deployment does not protect vault storage
from an unsandboxed process with the same filesystem authority. In either case,
the Agent Vault vault should deny unmatched hosts; T3's exact-origin PAC is a
second, independent routing boundary rather than a replacement for broker
policy.

The earlier environment-proxy experiment remains as a narrow compatibility
seam. T3 ignores ordinary proxy environment variables unless
`T3CODE_PREVIEW_USE_ENV_PROXY=1` is present, rejects credential-bearing proxy
URLs, and applies the proxy only to an environment-scoped preview partition.
It proves placeholder substitution but is not a safe way to pass Agent Vault or
Infisical authentication into T3.

Current external-broker limits:

- Setup values transiently exist as JavaScript strings in the trusted desktop
  settings renderer and its local IPC call. They are excluded from server/RPC
  and preview contracts, but cannot be zeroed reliably; a main-process-owned
  native prompt would be a stricter future boundary.
- The authorization unit is a T3 environment/preview partition, not yet a
  canonical project. Every project using that environment shares the same
  browser host and broker policy.
- Setup and rotation are desktop-local and manual. Web and mobile can use the
  resulting preview session but cannot read or change broker authentication.
- Only one interception CA fingerprint is stored. An HTTPS wrapper using a
  private CA distinct from the interception CA is not supported.
- Exact-origin routing does not express path-level policy. Agent Vault service
  rules must enforce host, path, method, credential, and unmatched-host policy.
- This path brokers HTTP requests. A website password can be substituted only
  when the broker has an appropriate service rule for that request shape;
  multipart, compressed, client-encrypted, or non-HTTP authentication needs
  separate verification.
- Production denial, project consent, local audit persistence, session expiry,
  and provider health are not yet represented in this broker connection model.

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
serialization.

The proxy experiments additionally have disposable Electron assurance harnesses:

```bash
pnpm --filter @t3tools/desktop assure:preview-proxy
pnpm --filter @t3tools/desktop assure:preview-authenticated-proxy
```

The first holds an obvious sentinel secret only in a fake local proxy, runs the
actual T3 `BrowserSession` service inside Electron, and gives that browser only
a placeholder. It proves password-body substitution, query substitution, cookie
persistence, sanitized redirects, and absence of the sentinel from captured
browser state, browser history, and child output.

The second runs the real host-local connection broker against a fake
authenticated TLS proxy. It proves OS-vault ciphertext persistence, Basic proxy
challenge handling, pinned interception-CA trust, exact-origin PAC routing,
direct routing for an unapproved origin, placeholder transport, and absence of
the proxy username/password from browser capture, registry plaintext, and child
output. Both use unique temporary Electron user-data/state directories and
remove only those directories after exit.

Live Agent Vault with an Infisical credential store, the required HTTPS transport
wrapper, packaged T3 integration, delayed diagnostic events, crash reporting,
and telemetry capture still need dedicated release assurance before either
delivery mode can move out of experimental status.
