import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts";
import * as NodeCrypto from "node:crypto";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Electron from "electron";
import { vi } from "vite-plus/test";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import { savePreviewCredentialBroker } from "../ipc/methods/previewCredentialBroker.ts";
import * as DesktopPreviewCredentialBroker from "./DesktopPreviewCredentialBroker.ts";

const environmentId = EnvironmentId.make("environment-1");
const SENTINEL_USERNAME = "T3_PROXY_USERNAME_SENTINEL_9b7f";
const SENTINEL_PASSWORD = "T3_PROXY_PASSWORD_SENTINEL_2d6c";
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

const TEST_CA = `-----BEGIN CERTIFICATE-----
MIIDGTCCAgGgAwIBAgIUAW4r6o/Kr6LdkYNziDgwG+OeqLgwDQYJKoZIhvcNAQEL
BQAwHDEaMBgGA1UEAwwRVDMgQnJva2VyIFRlc3QgQ0EwHhcNMjYwODE5MTA0NTI3
WhcNMzYwODE2MTA0NTI3WjAcMRowGAYDVQQDDBFUMyBCcm9rZXIgVGVzdCBDQTCC
ASIwDQYJKoZIhvcNAQEBBQADggEPADCCAQoCggEBAIT5IogPca1Qx81nc6A0W7hE
Ecy5ykE0U3jTz7bIM0TQkVekB8FCGHY3vgw/ZqkQO0wf0W+IAbShqQE8alseNRGM
Lhf5YvkNOF6r0KDyLPYuPYOYRVcfoJ7VEDLJHNeyPPbptjz9yN+CNrrsfhM2qx7S
UWJMMZDeJcTI0Ms9CnCrjECZyo5IXuKjTNA4z70BtRKzlgRb2cT55vF8HhW5e42W
fCAp77k4spdgQ11HyEC4ZaGxBdq8RxPQKe2+hxEcY4adlCuG2Ump1VuBasPoLuv3
+/Or0U2jRBq/Liq2cF6CvzfTRWLIb3EDEom4E44FTZjLXLOQyUPpAE0roEtr1wUC
AwEAAaNTMFEwHQYDVR0OBBYEFIxUdVmXGA2blqhjynV8ldVzsdy7MB8GA1UdIwQY
MBaAFIxUdVmXGA2blqhjynV8ldVzsdy7MA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZI
hvcNAQELBQADggEBADEKbR7xC1JL9qrgXXMObfuCGkmb0xqxWqk2XNqp6Qhblx7D
4itoMHvnVerN7SU7VBtsawCen6fagOtXez74G/jQAkFKRabITGhGdSsBnIncaDNq
LfRmzHL5pYzkk0FvHuPh9ArkI8rmh3VwPOqzSORF3Pjbs0iktuCxhERDWOeylIfr
7E2gQwlN2vJMBtSkuBIewVROTevm7FfSZk/dUnATY8qBJiA9X/TarUl0iAB1xmvE
swZkUbolgz6yTkml+iQ1qJMZ8z/14od1icObFQr/9XJVaPYyIuZJ8tI+alcnmg+c
26UnGY9K37K73Vdmk/04YS9O5CcFCqN2oElwt5Y=
-----END CERTIFICATE-----`;

type LoginListener = (
  event: Electron.Event,
  webContents: Electron.WebContents | undefined,
  details: Electron.AuthenticationResponseDetails,
  authInfo: Electron.AuthInfo,
  callback: (username?: string, password?: string) => void,
) => void;

const makeSafeStorageLayer = (backend?: string) =>
  Layer.succeed(
    ElectronSafeStorage.ElectronSafeStorage,
    ElectronSafeStorage.ElectronSafeStorage.of({
      isEncryptionAvailable: Effect.succeed(true),
      encryptString: (value) =>
        Effect.succeed(textEncoder.encode([...value].toReversed().join(""))),
      decryptString: (value) =>
        Effect.succeed([...textDecoder.decode(value)].toReversed().join("")),
      selectedStorageBackend: Effect.succeed(Option.fromNullishOr(backend)),
    }),
  );

const makeLayer = (baseDir: string, listeners: Map<string, (...args: never[]) => void>) => {
  const environmentLayer = DesktopEnvironment.layer({
    dirname: "/repo/apps/desktop/src",
    homeDirectory: baseDir,
    platform: "darwin",
    processArch: "arm64",
    appVersion: "1.2.3",
    appPath: "/repo",
    isPackaged: true,
    resourcesPath: "/missing/resources",
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: baseDir })),
    ),
  );
  const electronAppLayer = Layer.succeed(
    ElectronApp.ElectronApp,
    ElectronApp.ElectronApp.of({
      ...ElectronApp.make,
      on: (eventName, listener) =>
        Effect.acquireRelease(
          Effect.sync(() => {
            listeners.set(eventName, listener as unknown as (...args: never[]) => void);
          }),
          () => Effect.sync(() => void listeners.delete(eventName)),
        ),
    }),
  );
  return DesktopPreviewCredentialBroker.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        environmentLayer,
        electronAppLayer,
        makeSafeStorageLayer(),
        NodeServices.layer,
      ),
    ),
  );
};

const withBroker = <A, E, R>(
  effect: (
    listeners: Map<string, (...args: never[]) => void>,
  ) => Effect.Effect<A, E, R | DesktopPreviewCredentialBroker.DesktopPreviewCredentialBroker>,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-preview-credential-broker-test-",
    });
    const listeners = new Map<string, (...args: never[]) => void>();
    return yield* effect(listeners).pipe(Effect.provide(makeLayer(baseDir, listeners)));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const input = {
  environmentId,
  label: "Agent Vault Dev",
  proxyUrl: "https://127.0.0.1:14322",
  allowedOrigins: ["https://dev.example.com", "https://identity.example.com"],
  username: SENTINEL_USERNAME,
  password: SENTINEL_PASSWORD,
  caCertificatePem: TEST_CA,
};

describe("DesktopPreviewCredentialBroker", () => {
  it.effect("stores encrypted authentication and configures only the preview session", () =>
    withBroker(() =>
      Effect.gen(function* () {
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const broker = yield* DesktopPreviewCredentialBroker.DesktopPreviewCredentialBroker;
        const saved = yield* broker.save(input);
        const browserSession = {
          closeAllConnections: vi.fn(() => Promise.resolve()),
          setCertificateVerifyProc: vi.fn(),
          setProxy: vi.fn(() => Promise.resolve()),
        };
        assert.isTrue(yield* broker.configureSession(environmentId, browserSession));
        const raw = yield* fileSystem.readFileString(
          environment.path.join(environment.stateDir, "preview-credential-brokers.json"),
        );

        assert.notInclude(encodeUnknownJson(saved), SENTINEL_USERNAME);
        assert.notInclude(encodeUnknownJson(saved), SENTINEL_PASSWORD);
        assert.notInclude(raw, SENTINEL_USERNAME);
        assert.notInclude(raw, SENTINEL_PASSWORD);
        const proxyCalls = browserSession.setProxy.mock.calls as unknown as Array<
          [Electron.ProxyConfig]
        >;
        const proxyConfiguration = proxyCalls[0]?.[0];
        assert.strictEqual(proxyConfiguration?.mode, "pac_script");
        assert.match(proxyConfiguration?.pacScript ?? "", /^http:\/\/127\.0\.0\.1:/);
        const pacSource = DesktopPreviewCredentialBroker.buildBrokerPacScript(input);
        assert.include(pacSource, 'return "HTTPS 127.0.0.1:14322"');
        assert.include(pacSource, 'url === "https://dev.example.com/"');
        assert.include(pacSource, 'url === "https://identity.example.com/"');
        assert.include(pacSource, 'return "DIRECT"');
        assert.strictEqual(browserSession.setCertificateVerifyProc.mock.calls.length, 1);
        const verifyCertificate = browserSession.setCertificateVerifyProc.mock.calls[0]?.[0];
        const verificationResults: number[] = [];
        verifyCertificate(
          {
            hostname: "dev.example.com",
            certificate: { data: TEST_CA },
            verificationResult: "net::ERR_CERT_AUTHORITY_INVALID",
          },
          (result: number) => verificationResults.push(result),
        );
        verifyCertificate(
          {
            hostname: "lookalike.example.net",
            certificate: { data: TEST_CA },
            verificationResult: "net::ERR_CERT_AUTHORITY_INVALID",
          },
          (result: number) => verificationResults.push(result),
        );
        verifyCertificate(
          {
            hostname: "dev.example.com",
            certificate: { data: TEST_CA },
            verificationResult: "net::ERR_CERT_DATE_INVALID",
          },
          (result: number) => verificationResults.push(result),
        );
        verifyCertificate(
          { hostname: "dev.example.com", certificate: { data: TEST_CA }, verificationResult: "OK" },
          (result: number) => verificationResults.push(result),
        );
        assert.deepEqual(verificationResults, [0, -2, -2, -3]);
        assert.strictEqual(browserSession.closeAllConnections.mock.calls.length, 1);
      }),
    ),
  );

  it.effect("answers only the exact first proxy challenge for an allowed origin", () =>
    withBroker((listeners) =>
      Effect.gen(function* () {
        const broker = yield* DesktopPreviewCredentialBroker.DesktopPreviewCredentialBroker;
        yield* broker.save(input);
        const browserSession = {
          closeAllConnections: vi.fn(() => Promise.resolve()),
          setCertificateVerifyProc: vi.fn(),
          setProxy: vi.fn(() => Promise.resolve()),
        };
        yield* broker.configureSession(environmentId, browserSession);
        const listener = listeners.get("login") as LoginListener;
        assert.isFunction(listener);

        const invoke = (url: string, authInfo: Electron.AuthInfo, firstAuthAttempt = true) =>
          new Promise<readonly [string | undefined, string | undefined]>((resolve) => {
            listener(
              { preventDefault: vi.fn() } as unknown as Electron.Event,
              { session: browserSession } as unknown as Electron.WebContents,
              { url, pid: 1, firstAuthAttempt } as Electron.AuthenticationResponseDetails,
              authInfo,
              (username, password) => resolve([username, password]),
            );
          });
        const validAuth = {
          isProxy: true,
          scheme: "basic",
          host: "127.0.0.1",
          port: 14322,
          realm: "Agent Vault",
        };

        assert.deepEqual(
          yield* Effect.promise(() => invoke("https://dev.example.com/login", validAuth)),
          [SENTINEL_USERNAME, SENTINEL_PASSWORD],
        );
        assert.deepEqual(
          yield* Effect.promise(() => invoke("https://lookalike.example.net/login", validAuth)),
          [undefined, undefined],
        );
        assert.deepEqual(
          yield* Effect.promise(() => invoke("https://dev.example.com/login", validAuth, false)),
          [undefined, undefined],
        );
        for (const unrelatedAuth of [
          { ...validAuth, host: "proxy.example.net" },
          { ...validAuth, isProxy: false },
        ]) {
          const preventDefault = vi.fn();
          const callback = vi.fn();
          listener(
            { preventDefault } as unknown as Electron.Event,
            { session: browserSession } as unknown as Electron.WebContents,
            {
              url: "https://dev.example.com/login",
              pid: 1,
              firstAuthAttempt: true,
            } as Electron.AuthenticationResponseDetails,
            unrelatedAuth,
            callback,
          );
          assert.strictEqual(preventDefault.mock.calls.length, 0);
          assert.strictEqual(callback.mock.calls.length, 0);
        }
      }),
    ),
  );

  it.effect("retains authentication during metadata edits and resets sessions on removal", () =>
    withBroker(() =>
      Effect.gen(function* () {
        const broker = yield* DesktopPreviewCredentialBroker.DesktopPreviewCredentialBroker;
        yield* broker.save(input);
        const browserSession = {
          closeAllConnections: vi.fn(() => Promise.resolve()),
          setCertificateVerifyProc: vi.fn(),
          setProxy: vi.fn(() => Promise.resolve()),
        };
        yield* broker.configureSession(environmentId, browserSession);
        yield* broker.save({
          environmentId,
          label: "Renamed broker",
          proxyUrl: input.proxyUrl,
          allowedOrigins: input.allowedOrigins,
        });
        yield* broker.remove({ environmentId });

        assert.isNull(yield* broker.get({ environmentId }));
        assert.deepEqual(browserSession.setProxy.mock.calls.at(-1), [{ mode: "direct" }]);
        assert.deepEqual(browserSession.setCertificateVerifyProc.mock.calls.at(-1), [null]);
      }),
    ),
  );

  it.effect("applies a new connection to an already-created preview session", () =>
    withBroker(() =>
      Effect.gen(function* () {
        const broker = yield* DesktopPreviewCredentialBroker.DesktopPreviewCredentialBroker;
        const browserSession = {
          closeAllConnections: vi.fn(() => Promise.resolve()),
          setCertificateVerifyProc: vi.fn(),
          setProxy: vi.fn(() => Promise.resolve()),
        };

        assert.isFalse(yield* broker.configureSession(environmentId, browserSession));
        assert.strictEqual(browserSession.setProxy.mock.calls.length, 0);
        yield* broker.save(input);

        const proxyCalls = browserSession.setProxy.mock.calls as unknown as Array<
          [Electron.ProxyConfig]
        >;
        assert.strictEqual(proxyCalls.length, 1);
        assert.strictEqual(proxyCalls[0]?.[0].mode, "pac_script");
      }),
    ),
  );

  it.effect("rejects insecure endpoints and redacts secret-bearing IPC failures", () =>
    withBroker(() =>
      Effect.gen(function* () {
        const broker = yield* DesktopPreviewCredentialBroker.DesktopPreviewCredentialBroker;
        const insecure = yield* Effect.exit(
          broker.save({ ...input, proxyUrl: "http://127.0.0.1:14322" }),
        );
        const malformed = yield* Effect.exit(
          savePreviewCredentialBroker.handler({ ...input, label: "" }),
        );

        assert.isTrue(insecure._tag === "Failure");
        assert.isTrue(malformed._tag === "Failure");
        assert.notInclude(encodeUnknownJson(insecure), SENTINEL_USERNAME);
        assert.notInclude(encodeUnknownJson(insecure), SENTINEL_PASSWORD);
        assert.notInclude(encodeUnknownJson(malformed), SENTINEL_USERNAME);
        assert.notInclude(encodeUnknownJson(malformed), SENTINEL_PASSWORD);
      }),
    ),
  );

  it("matches only the pinned certificate", () => {
    const certificate = { data: TEST_CA } as Electron.Certificate;
    const fingerprint = new NodeCrypto.X509Certificate(TEST_CA).fingerprint256.replaceAll(":", "");
    assert.isTrue(
      DesktopPreviewCredentialBroker.certificateChainIncludesFingerprint(certificate, fingerprint),
    );
    assert.isFalse(
      DesktopPreviewCredentialBroker.certificateChainIncludesFingerprint(
        certificate,
        "00".repeat(32),
      ),
    );
  });
});
