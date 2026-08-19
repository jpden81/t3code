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

## Credential-brokering experiment

Infisical Agent Proxy provides a second provider-neutral delivery mode worth
testing before T3 grows provider adapters. Instead of resolving a password into
the browser, the agent types a non-secret placeholder with the existing preview
tools. The proxy substitutes the real value in the outgoing request body or
query string after it leaves Electron. The page, agent, T3 server, and browser
history never receive the real value.

Desktop preview sessions can explicitly opt into a credential-free HTTP proxy
from the process environment. The seam is intentionally generic and is covered
by the disposable assurance harness below. It is not yet a supported Infisical
launch recipe.

An initially attractive local launch shape was:

```bash
infisical secrets agent-proxy run \
  --projectId=<project-id> \
  --env=dev \
  --path=/browser-tests \
  --set-env T3CODE_PREVIEW_USE_ENV_PROXY=1 \
  -- pnpm dev:desktop
```

Do not use that command with real credentials. Infisical local `run` gives its
child a loopback proxy address, CA trust configuration, and placeholders, but no
Infisical token or real secret. On macOS, however, its Seatbelt hard fence allows
outbound TCP only to the Agent Proxy port. A launched T3 desktop process also
needs outbound localhost access to its own server WebSocket, so wrapping the
whole desktop application cannot currently preserve normal T3 connectivity. The
same integration remains unproven on Linux, where the hard fence uses a separate
network namespace.

T3 ignores ordinary proxy environment variables unless the explicit opt-in is
present. When opted in, only the environment-scoped preview partition is
configured through Electron `session.setProxy`; existing pooled connections are
closed immediately after configuration. This proves the browser-side seam, not
compatibility with Infisical's process sandbox.

The experiment deliberately rejects proxy URLs containing credentials.
Infisical's standalone `start` plus `connect` mode encodes the project, folder
scope, and a short-lived agent token in HTTP Basic proxy credentials. Supporting
that mode safely requires a host-local credential broker and an exact
proxy-authentication challenge handler; accepting the credential-bearing URL
directly would make the token available to child processes and diagnostics.

Other current limits:

- Local Agent Proxy cannot safely wrap the whole T3 desktop process on macOS
  while its hard fence admits only the proxy port. Disabling the sandbox is not
  an acceptable workaround because the child could then reach local credential
  stores and proxy configuration.
- Standalone Agent Proxy is the likely next integration target. It requires a
  host-local broker for its scoped, short-lived proxy credential, an exact
  Electron proxy-authentication challenge handler, CA trust/pinning, lifecycle
  handling, and tests proving that neither the endpoint credential nor resolved
  values reach child environments or diagnostics.
- Electron must trust the Agent Proxy MITM CA. Infisical local mode installs a
  persistent trusted root on macOS after a one-time user confirmation. Remote
  standalone mode needs a separate reviewed trust path because Electron does
  not consume Node's CA environment variables automatically.
- Substitution depends on the website's request representation. JSON,
  form-urlencoded bodies, headers, paths, and query strings are supported by
  Agent Proxy service rules; multipart or compressed bodies need explicit
  verification before use.
- Exact host and path matching, environment scope, secret rotation, and broker
  activity records remain Infisical policy. T3's project authorization and
  production deny policy are still separate controls.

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

The broker experiment additionally has a disposable Electron assurance harness:

```bash
pnpm --filter @t3tools/desktop assure:preview-proxy
```

It holds an obvious sentinel secret only in a fake local proxy, runs the actual
T3 `BrowserSession` service inside Electron, and gives that browser only a
placeholder. The harness proves password-body substitution, query substitution,
cookie persistence, sanitized redirects, and absence of the sentinel from
captured browser state, browser history, and child output. It uses a unique
temporary Electron user-data directory and removes only that directory after
exit.

Real Infisical integration, packaged T3 integration, delayed diagnostic events,
crash reporting, and telemetry capture still need dedicated release assurance
before either delivery mode can move out of experimental status.
