import {
  PreviewCredentialBrokerMetadata,
  type PreviewCredentialBrokerScopeInput,
  type PreviewCredentialBrokerWriteInput,
} from "@t3tools/contracts";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as NodeCrypto from "node:crypto";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Encoding from "effect/Encoding";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Electron from "electron";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";

const REGISTRY_VERSION = 1;
const REGISTRY_FILE = "preview-credential-brokers.json";

const StoredConnection = Schema.Struct({
  ...PreviewCredentialBrokerMetadata.fields,
  encryptedUsername: Schema.String,
  encryptedPassword: Schema.String,
});
type StoredConnection = typeof StoredConnection.Type;

const RegistryDocument = Schema.Struct({
  version: Schema.optionalKey(Schema.Number),
  connections: Schema.optionalKey(Schema.Array(StoredConnection)),
});
const RegistryJson = fromLenientJson(RegistryDocument);
const decodeRegistry = Schema.decodeEffect(RegistryJson);
const encodeRegistry = Schema.encodeEffect(RegistryJson);

const BrokerOperation = Schema.Literals([
  "read",
  "decode",
  "write",
  "vault-unavailable",
  "encrypt",
  "decrypt",
  "invalid-configuration",
  "credentials-required",
  "electron-configuration-failed",
]);

/** Bounded by design: native, provider, certificate, and secret-bearing errors never cross IPC. */
export class DesktopPreviewCredentialBrokerError extends Schema.TaggedErrorClass<DesktopPreviewCredentialBrokerError>()(
  "DesktopPreviewCredentialBrokerError",
  { operation: BrokerOperation },
) {
  override get message(): string {
    return `Preview credential broker operation failed: ${this.operation}.`;
  }
}

type BrowserSession = Pick<
  Electron.Session,
  "closeAllConnections" | "setCertificateVerifyProc" | "setProxy"
>;

export class DesktopPreviewCredentialBroker extends Context.Service<
  DesktopPreviewCredentialBroker,
  {
    readonly get: (
      input: PreviewCredentialBrokerScopeInput,
    ) => Effect.Effect<PreviewCredentialBrokerMetadata | null, DesktopPreviewCredentialBrokerError>;
    readonly save: (
      input: PreviewCredentialBrokerWriteInput,
    ) => Effect.Effect<PreviewCredentialBrokerMetadata, DesktopPreviewCredentialBrokerError>;
    readonly remove: (
      input: PreviewCredentialBrokerScopeInput,
    ) => Effect.Effect<void, DesktopPreviewCredentialBrokerError>;
    readonly configureSession: (
      environmentId: string,
      browserSession: BrowserSession,
    ) => Effect.Effect<boolean, DesktopPreviewCredentialBrokerError>;
  }
>()("@t3tools/desktop/settings/DesktopPreviewCredentialBroker") {}

const publicMetadata = (connection: StoredConnection): PreviewCredentialBrokerMetadata => ({
  environmentId: connection.environmentId,
  label: connection.label,
  proxyUrl: connection.proxyUrl,
  allowedOrigins: connection.allowedOrigins,
  caFingerprint256: connection.caFingerprint256,
  updatedAt: connection.updatedAt,
});

const exactOrigin = (raw: string): string | null => {
  try {
    const url = new URL(raw);
    if (url.username || url.password) return null;
    if (url.protocol === "https:") return url.origin;
    if (
      url.protocol === "http:" &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]")
    ) {
      return url.origin;
    }
    return null;
  } catch {
    return null;
  }
};

const normalizeProxyUrl = (raw: string): URL | null => {
  try {
    const url = new URL(raw);
    if (
      url.protocol !== "https:" ||
      url.username ||
      url.password ||
      !url.hostname ||
      (url.pathname !== "" && url.pathname !== "/") ||
      url.search ||
      url.hash
    ) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
};

const normalizeFingerprint = (value: string): string => value.replaceAll(":", "").toUpperCase();

const storedConnectionIsValid = (connection: StoredConnection): boolean => {
  const proxyUrl = normalizeProxyUrl(connection.proxyUrl);
  return (
    proxyUrl?.origin === connection.proxyUrl &&
    connection.allowedOrigins.length > 0 &&
    connection.allowedOrigins.every((origin) => exactOrigin(origin) === origin) &&
    /^[A-F0-9]{64}$/.test(connection.caFingerprint256)
  );
};

const rootFingerprint = (pem: string): string | null => {
  try {
    const certificate = new NodeCrypto.X509Certificate(pem);
    if (!certificate.ca) return null;
    return normalizeFingerprint(certificate.fingerprint256);
  } catch {
    return null;
  }
};

export const certificateChainIncludesFingerprint = (
  certificate: Electron.Certificate,
  expectedFingerprint: string,
): boolean => {
  const seen = new Set<string>();
  let current: Electron.Certificate | undefined = certificate;
  for (let depth = 0; current && depth < 16; depth += 1) {
    let fingerprint: string;
    try {
      fingerprint = normalizeFingerprint(
        new NodeCrypto.X509Certificate(current.data).fingerprint256,
      );
    } catch {
      return false;
    }
    if (fingerprint === expectedFingerprint) return true;
    if (seen.has(fingerprint)) return false;
    seen.add(fingerprint);
    current = current.issuerCert;
  }
  return false;
};

const challengeOriginAllowed = (
  details: Electron.AuthenticationResponseDetails,
  connection: StoredConnection,
): boolean => {
  const origin = exactOrigin(details.url);
  return (
    origin !== null &&
    (origin === new URL(connection.proxyUrl).origin || connection.allowedOrigins.includes(origin))
  );
};

export const buildBrokerPacScript = (connection: {
  readonly proxyUrl: string;
  readonly allowedOrigins: readonly string[];
}): string => {
  const proxyUrl = new URL(connection.proxyUrl);
  const proxyAuthority = proxyUrl.port
    ? `${proxyUrl.hostname}:${proxyUrl.port}`
    : proxyUrl.hostname;
  const conditions = connection.allowedOrigins.map((origin) => {
    const normalized = `${new URL(origin).origin}/`;
    return `(url === ${JSON.stringify(normalized)} || url.indexOf(${JSON.stringify(normalized)}) === 0)`;
  });
  const source = [
    "function FindProxyForURL(url, host) {",
    `  if (${conditions.join(" || ")}) return ${JSON.stringify(`HTTPS ${proxyAuthority}`)};`,
    '  return "DIRECT";',
    "}",
  ].join("\n");
  return source;
};

export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const electronApp = yield* ElectronApp.ElectronApp;
  const safeStorage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const crypto = yield* Crypto.Crypto;
  const NodeHttp = yield* Effect.promise(() => import("node:http"));
  const semaphore = yield* Semaphore.make(1);
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);
  const registryPath = path.join(environment.stateDir, REGISTRY_FILE);
  const activeSessions = new Map<
    BrowserSession,
    { readonly environmentId: string; readonly connection: StoredConnection | null }
  >();
  const pacScripts = new Map<string, string>();
  const pacRoute = (environmentId: string) =>
    `/preview-credential-broker-${NodeCrypto.createHash("sha256").update(environmentId).digest("hex").slice(0, 20)}.pac`;
  let pacServer: ReturnType<typeof NodeHttp.createServer> | null = null;
  let pacServerPort: number | null = null;
  yield* Effect.addFinalizer(() =>
    pacServer === null
      ? Effect.void
      : Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              pacServer?.close(() => resolve());
            }),
        ),
  );
  const ensurePacServer = Effect.fn("desktop.previewCredentialBroker.ensurePacServer")(
    function* () {
      if (pacServerPort !== null) return pacServerPort;
      const server = NodeHttp.createServer((request, response) => {
        const script = request.method === "GET" ? pacScripts.get(request.url ?? "") : undefined;
        if (script === undefined) {
          response.writeHead(404, { "cache-control": "no-store" });
          response.end();
          return;
        }
        response.writeHead(200, {
          "cache-control": "no-store",
          "content-type": "application/x-ns-proxy-autoconfig",
        });
        response.end(script);
      });
      const port = yield* Effect.tryPromise({
        try: () =>
          new Promise<number>((resolve, reject) => {
            const onError = (cause: Error) => {
              server.removeListener("listening", onListening);
              reject(cause);
            };
            const onListening = () => {
              server.removeListener("error", onError);
              const address = server.address();
              if (!address || typeof address === "string") {
                reject(new Error("PAC server did not expose a TCP port"));
                return;
              }
              resolve(address.port);
            };
            server.once("error", onError);
            server.once("listening", onListening);
            server.listen(0, "127.0.0.1");
          }),
        catch: () =>
          new DesktopPreviewCredentialBrokerError({
            operation: "electron-configuration-failed",
          }),
      });
      pacServer = server;
      pacServerPort = port;
      return port;
    },
  );

  const requireVault = Effect.fn("desktop.previewCredentialBroker.requireVault")(function* () {
    const available = yield* safeStorage.isEncryptionAvailable.pipe(
      Effect.mapError(
        () => new DesktopPreviewCredentialBrokerError({ operation: "vault-unavailable" }),
      ),
    );
    const backend = yield* safeStorage.selectedStorageBackend;
    if (!available || Option.getOrUndefined(backend) === "basic_text") {
      return yield* new DesktopPreviewCredentialBrokerError({ operation: "vault-unavailable" });
    }
  });

  const read = Effect.fn("desktop.previewCredentialBroker.read")(function* () {
    const raw = yield* fileSystem
      .readFileString(registryPath)
      .pipe(
        Effect.catch((error) =>
          error.reason._tag === "NotFound"
            ? Effect.succeed<string | null>(null)
            : Effect.fail(new DesktopPreviewCredentialBrokerError({ operation: "read" })),
        ),
      );
    if (raw === null) return [] as readonly StoredConnection[];
    const document = yield* decodeRegistry(raw).pipe(
      Effect.mapError(() => new DesktopPreviewCredentialBrokerError({ operation: "decode" })),
    );
    const connections = document.connections ?? [];
    if (!connections.every(storedConnectionIsValid)) {
      return yield* new DesktopPreviewCredentialBrokerError({ operation: "decode" });
    }
    return connections;
  });

  const write = Effect.fn("desktop.previewCredentialBroker.write")(
    function* (connections: readonly StoredConnection[]) {
      const encoded = yield* encodeRegistry({ version: REGISTRY_VERSION, connections });
      yield* fileSystem.makeDirectory(path.dirname(registryPath), { recursive: true });
      const temporaryPath = `${registryPath}.${yield* crypto.randomUUIDv4}.tmp`;
      yield* fileSystem.writeFileString(temporaryPath, `${encoded}\n`, { mode: 0o600 });
      yield* fileSystem.rename(temporaryPath, registryPath);
    },
    Effect.mapError(() => new DesktopPreviewCredentialBrokerError({ operation: "write" })),
  );

  const readConnection = Effect.fn("desktop.previewCredentialBroker.readConnection")(function* (
    environmentId: string,
  ) {
    return (yield* read()).find((connection) => connection.environmentId === environmentId) ?? null;
  });

  const decryptAuthentication = Effect.fn("desktop.previewCredentialBroker.decryptAuthentication")(
    function* (connection: StoredConnection) {
      yield* requireVault();
      const usernameBytes = yield* Effect.fromResult(
        Encoding.decodeBase64(connection.encryptedUsername),
      ).pipe(
        Effect.mapError(() => new DesktopPreviewCredentialBrokerError({ operation: "decrypt" })),
      );
      const passwordBytes = yield* Effect.fromResult(
        Encoding.decodeBase64(connection.encryptedPassword),
      ).pipe(
        Effect.mapError(() => new DesktopPreviewCredentialBrokerError({ operation: "decrypt" })),
      );
      const [username, password] = yield* Effect.all([
        safeStorage.decryptString(usernameBytes),
        safeStorage.decryptString(passwordBytes),
      ]).pipe(
        Effect.mapError(() => new DesktopPreviewCredentialBrokerError({ operation: "decrypt" })),
      );
      return { username, password };
    },
  );

  const applyConnection = Effect.fn("desktop.previewCredentialBroker.applyConnection")(function* (
    browserSession: BrowserSession,
    environmentId: string,
    connection: StoredConnection | null,
  ) {
    if (connection === null) {
      activeSessions.set(browserSession, { environmentId, connection: null });
      browserSession.setCertificateVerifyProc(null);
      yield* Effect.tryPromise({
        try: async () => {
          await browserSession.setProxy({ mode: "direct" });
          await browserSession.closeAllConnections();
        },
        catch: () =>
          new DesktopPreviewCredentialBrokerError({
            operation: "electron-configuration-failed",
          }),
      });
      return false;
    }

    const proxyUrl = new URL(connection.proxyUrl);
    const pinnedHostnames = new Set([
      proxyUrl.hostname,
      ...connection.allowedOrigins.map((origin) => new URL(origin).hostname),
    ]);
    browserSession.setCertificateVerifyProc((request, callback) => {
      if (request.verificationResult === "OK") {
        callback(-3);
        return;
      }
      const isUnknownAuthority = request.verificationResult === "net::ERR_CERT_AUTHORITY_INVALID";
      callback(
        isUnknownAuthority &&
          pinnedHostnames.has(request.hostname) &&
          certificateChainIncludesFingerprint(request.certificate, connection.caFingerprint256)
          ? 0
          : -2,
      );
    });
    pacScripts.set(pacRoute(connection.environmentId), buildBrokerPacScript(connection));
    const port = yield* ensurePacServer();
    activeSessions.set(browserSession, { environmentId, connection });
    yield* Effect.tryPromise({
      try: async () => {
        await browserSession.setProxy({
          mode: "pac_script",
          pacScript: `http://127.0.0.1:${port}${pacRoute(connection.environmentId)}`,
        });
        await browserSession.closeAllConnections();
      },
      catch: () => {
        activeSessions.delete(browserSession);
        browserSession.setCertificateVerifyProc(null);
        return new DesktopPreviewCredentialBrokerError({
          operation: "electron-configuration-failed",
        });
      },
    });
    return true;
  });

  const configureSession: DesktopPreviewCredentialBroker["Service"]["configureSession"] = (
    environmentId,
    browserSession,
  ) =>
    readConnection(environmentId).pipe(
      Effect.flatMap((connection) =>
        connection === null
          ? Effect.sync(() => {
              activeSessions.set(browserSession, { environmentId, connection: null });
              return false;
            })
          : applyConnection(browserSession, environmentId, connection),
      ),
      (effect) => semaphore.withPermit(effect),
    );

  const get: DesktopPreviewCredentialBroker["Service"]["get"] = ({ environmentId }) =>
    readConnection(environmentId).pipe(
      Effect.map((connection) => (connection === null ? null : publicMetadata(connection))),
      (effect) => semaphore.withPermit(effect),
    );

  const saveUnlocked = Effect.fn("desktop.previewCredentialBroker.save")(function* (
    input: PreviewCredentialBrokerWriteInput,
  ) {
    const proxyUrl = normalizeProxyUrl(input.proxyUrl);
    const allowedOrigins = [...new Set(input.allowedOrigins.map(exactOrigin))];
    if (proxyUrl === null || allowedOrigins.length === 0 || allowedOrigins.includes(null)) {
      return yield* new DesktopPreviewCredentialBrokerError({
        operation: "invalid-configuration",
      });
    }
    yield* requireVault();
    const connections = yield* read();
    const existing = connections.find(
      (connection) => connection.environmentId === input.environmentId,
    );
    if ((!input.username || !input.password) && !existing) {
      return yield* new DesktopPreviewCredentialBrokerError({ operation: "credentials-required" });
    }
    const fingerprint =
      input.caCertificatePem === undefined
        ? existing?.caFingerprint256
        : rootFingerprint(input.caCertificatePem);
    if (!fingerprint) {
      return yield* new DesktopPreviewCredentialBrokerError({
        operation: "invalid-configuration",
      });
    }
    const encrypt = (value: string) =>
      safeStorage.encryptString(value).pipe(
        Effect.map(Encoding.encodeBase64),
        Effect.mapError(() => new DesktopPreviewCredentialBrokerError({ operation: "encrypt" })),
      );
    const encryptedUsername = input.username
      ? yield* encrypt(input.username)
      : existing!.encryptedUsername;
    const encryptedPassword = input.password
      ? yield* encrypt(input.password)
      : existing!.encryptedPassword;
    const next: StoredConnection = {
      environmentId: input.environmentId,
      label: input.label,
      proxyUrl: proxyUrl.origin,
      allowedOrigins: allowedOrigins as string[],
      caFingerprint256: fingerprint,
      encryptedUsername,
      encryptedPassword,
      updatedAt: DateTime.formatIso(yield* DateTime.now),
    };
    yield* write([
      ...connections.filter((connection) => connection.environmentId !== input.environmentId),
      next,
    ]);
    yield* Effect.all(
      [...activeSessions.entries()]
        .filter(([, state]) => state.environmentId === input.environmentId)
        .map(([browserSession]) => applyConnection(browserSession, input.environmentId, next)),
      { concurrency: 1, discard: true },
    );
    return publicMetadata(next);
  });
  const save: DesktopPreviewCredentialBroker["Service"]["save"] = (input) =>
    semaphore.withPermit(saveUnlocked(input));

  const removeUnlocked = Effect.fn("desktop.previewCredentialBroker.remove")(function* ({
    environmentId,
  }: PreviewCredentialBrokerScopeInput) {
    const connections = yield* read();
    yield* write(connections.filter((connection) => connection.environmentId !== environmentId));
    yield* Effect.all(
      [...activeSessions.entries()]
        .filter(([, state]) => state.environmentId === environmentId)
        .map(([browserSession]) => applyConnection(browserSession, environmentId, null)),
      { concurrency: 1, discard: true },
    );
    pacScripts.delete(pacRoute(environmentId));
  });
  const remove: DesktopPreviewCredentialBroker["Service"]["remove"] = (input) =>
    semaphore.withPermit(removeUnlocked(input));

  yield* electronApp.on<
    [
      Electron.Event,
      Electron.WebContents | undefined,
      Electron.AuthenticationResponseDetails,
      Electron.AuthInfo,
      (username?: string, password?: string) => void,
    ]
  >("login", (event, webContents, details, authInfo, callback) => {
    if (!webContents) return;
    const active = activeSessions.get(webContents.session);
    const connection = active?.connection;
    if (!active || !connection) return;
    const proxyUrl = new URL(connection.proxyUrl);
    if (
      !authInfo.isProxy ||
      authInfo.host !== proxyUrl.hostname ||
      authInfo.port !== Number(proxyUrl.port || "443")
    ) {
      return;
    }

    event.preventDefault();
    const firstAuthAttempt = (
      details as Electron.AuthenticationResponseDetails & {
        firstAuthAttempt?: boolean;
      }
    ).firstAuthAttempt;
    void runPromise(
      semaphore.withPermit(
        Effect.gen(function* () {
          if (
            activeSessions.get(webContents.session) !== active ||
            authInfo.scheme.toLowerCase() !== "basic" ||
            firstAuthAttempt === false ||
            !challengeOriginAllowed(details, connection)
          ) {
            callback();
            return;
          }
          const authentication = yield* decryptAuthentication(connection);
          callback(authentication.username, authentication.password);
        }).pipe(Effect.catch(() => Effect.sync(() => callback()))),
      ),
    );
  });

  return DesktopPreviewCredentialBroker.of({ get, save, remove, configureSession });
});

export const layer = Layer.effect(DesktopPreviewCredentialBroker, make);
