import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { app, BrowserWindow } from "electron";

const [proxyPort, targetOrigin, directOrigin, userDataPath, statePath, caPath] =
  process.argv.slice(2);
if (!proxyPort || !targetOrigin || !directOrigin || !userDataPath || !statePath || !caPath) {
  throw new Error("authenticated proxy assurance arguments are required");
}

const environmentId = "authenticated-proxy-assurance";
const placeholder = "T3_AUTHENTICATED_PROXY_PLACEHOLDER";
const proxyUsername = "T3_PROXY_AUTH_USERNAME_SENTINEL";
const proxyPassword = "T3_PROXY_AUTH_PASSWORD_SENTINEL";
const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

app.setName("T3 Authenticated Preview Proxy Assurance");
app.setPath("userData", userDataPath);

const waitForNavigation = (webContents) =>
  new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error("navigation timed out"));
    }, 10_000);
    const cleanup = () => {
      clearTimeout(timeout);
      webContents.removeListener("did-navigate", onNavigate);
      webContents.removeListener("did-fail-load", onFail);
    };
    const onNavigate = (_event, url) => {
      cleanup();
      resolve(url);
    };
    const onFail = (_event, code, description) => {
      cleanup();
      reject(new Error(`navigation failed (${code}: ${description})`));
    };
    webContents.once("did-navigate", onNavigate);
    webContents.once("did-fail-load", onFail);
  });

const run = async () => {
  await app.whenReady();
  delete process.env.T3CODE_PREVIEW_USE_ENV_PROXY;
  delete process.env.HTTPS_PROXY;
  delete process.env.https_proxy;
  delete process.env.HTTP_PROXY;
  delete process.env.http_proxy;

  const [
    NodeServices,
    HostProcess,
    Effect,
    Layer,
    Option,
    DesktopConfig,
    DesktopEnvironment,
    ElectronApp,
    ElectronSafeStorage,
    DesktopPreviewCredentialBroker,
    BrowserSession,
  ] = await Promise.all([
    import("@effect/platform-node/NodeServices"),
    import("@t3tools/shared/hostProcess"),
    import("effect/Effect"),
    import("effect/Layer"),
    import("effect/Option"),
    import(new URL("../src/app/DesktopConfig.ts", import.meta.url).href),
    import(new URL("../src/app/DesktopEnvironment.ts", import.meta.url).href),
    import(new URL("../src/electron/ElectronApp.ts", import.meta.url).href),
    import(new URL("../src/electron/ElectronSafeStorage.ts", import.meta.url).href),
    import(new URL("../src/settings/DesktopPreviewCredentialBroker.ts", import.meta.url).href),
    import(new URL("../src/preview/BrowserSession.ts", import.meta.url).href),
  ]);

  const environmentLayer = DesktopEnvironment.layer({
    dirname: new URL("../src", import.meta.url).pathname,
    homeDirectory: statePath,
    platform: Effect.runSync(HostProcess.HostProcessPlatform),
    processArch: Effect.runSync(HostProcess.HostProcessArchitecture),
    appVersion: "0.0.0-assurance",
    appPath: statePath,
    isPackaged: true,
    resourcesPath: statePath,
    runningUnderArm64Translation: false,
  }).pipe(
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, DesktopConfig.layerTest({ T3CODE_HOME: statePath })),
    ),
  );
  const safeStorageLayer = Layer.succeed(
    ElectronSafeStorage.ElectronSafeStorage,
    ElectronSafeStorage.ElectronSafeStorage.of({
      isEncryptionAvailable: Effect.succeed(true),
      encryptString: (value) =>
        Effect.succeed(textEncoder.encode([...value].toReversed().join(""))),
      decryptString: (value) =>
        Effect.succeed([...textDecoder.decode(value)].toReversed().join("")),
      selectedStorageBackend: Effect.succeed(Option.none()),
    }),
  );
  const brokerLayer = DesktopPreviewCredentialBroker.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(environmentLayer, ElectronApp.layer, safeStorageLayer, NodeServices.layer),
    ),
  );
  const applicationLayer = BrowserSession.layer.pipe(
    Layer.provideMerge(brokerLayer),
    Layer.provideMerge(NodeServices.layer),
  );

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const broker = yield* DesktopPreviewCredentialBroker.DesktopPreviewCredentialBroker;
        const browserSessions = yield* BrowserSession.BrowserSession;
        const desktopEnvironment = yield* DesktopEnvironment.DesktopEnvironment;
        yield* broker.save({
          environmentId,
          label: "Authenticated proxy assurance",
          proxyUrl: `https://127.0.0.1:${proxyPort}`,
          allowedOrigins: [targetOrigin],
          username: proxyUsername,
          password: proxyPassword,
          caCertificatePem: NodeFS.readFileSync(caPath, "utf8"),
        });
        const partition = yield* browserSessions.getPartition(environmentId);
        const browserSession = yield* browserSessions.getSession(environmentId);
        const resolvedTargetProxy = yield* Effect.promise(() =>
          browserSession.resolveProxy(`${targetOrigin}/login`),
        );
        const resolvedDirectProxy = yield* Effect.promise(() =>
          browserSession.resolveProxy(`${directOrigin}/direct`),
        );
        const window = new BrowserWindow({
          show: false,
          webPreferences: { partition, sandbox: true },
        });
        try {
          yield* Effect.promise(() => window.loadURL(`${targetOrigin}/login`));
          const passwordNavigation = waitForNavigation(window.webContents);
          yield* Effect.promise(() =>
            window.webContents.executeJavaScript(`(() => {
              const input = document.querySelector('input[name="password"]');
              if (!(input instanceof HTMLInputElement)) throw new Error("password input missing");
              input.value = ${JSON.stringify(placeholder)};
              input.form.requestSubmit();
            })()`),
          );
          yield* Effect.promise(() => passwordNavigation);
          const finalUrl = window.webContents.getURL();
          const browserCapture = yield* Effect.promise(() =>
            window.webContents.executeJavaScript(`({
              url: location.href,
              text: document.body.innerText,
              html: document.documentElement.outerHTML,
            })`),
          );
          const cookies = yield* Effect.promise(() =>
            browserSession.cookies.get({ url: targetOrigin }),
          );
          yield* Effect.promise(() => window.loadURL(`${directOrigin}/direct`));
          const directText = yield* Effect.promise(() =>
            window.webContents.executeJavaScript("document.body.innerText"),
          );
          const registry = NodeFS.readFileSync(
            NodePath.join(desktopEnvironment.stateDir, "preview-credential-brokers.json"),
            "utf8",
          );
          process.stdout.write(
            `${JSON.stringify({
              finalUrl,
              browserCapture,
              authenticatedCookie: cookies.some(
                (cookie) => cookie.name === "authenticated-proxy" && cookie.value === "ok",
              ),
              directText,
              resolvedTargetProxy,
              resolvedDirectProxy,
              registrySecretLeakage:
                registry.includes(proxyUsername) || registry.includes(proxyPassword),
            })}\n`,
          );
        } finally {
          window.destroy();
        }
      }),
    ).pipe(Effect.provide(applicationLayer)),
  );
  app.quit();
};

void run().catch((error) => {
  process.stderr.write(`assurance failed: ${error instanceof Error ? error.message : "unknown"}\n`);
  app.quit();
  process.exitCode = 1;
});
