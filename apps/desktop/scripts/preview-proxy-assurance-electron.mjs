import { app, BrowserWindow } from "electron";

const [proxyPort, targetOrigin, placeholder, userDataPath] = process.argv.slice(2);

if (!proxyPort || !targetOrigin || !placeholder || !userDataPath) {
  throw new Error("preview proxy assurance arguments are required");
}

app.setName("T3 Preview Proxy Assurance");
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
  process.stderr.write("assurance: waiting for Electron ready\n");
  await app.whenReady();
  process.stderr.write("assurance: Electron ready\n");

  process.env.T3CODE_PREVIEW_USE_ENV_PROXY = "1";
  process.env.HTTPS_PROXY = `http://127.0.0.1:${proxyPort}`;
  delete process.env.https_proxy;
  delete process.env.HTTP_PROXY;
  delete process.env.http_proxy;
  delete process.env.NO_PROXY;
  delete process.env.no_proxy;

  const [NodeServices, Effect, Layer, BrowserSession, DesktopPreviewCredentialBroker] =
    await Promise.all([
      import("@effect/platform-node/NodeServices"),
      import("effect/Effect"),
      import("effect/Layer"),
      import(new URL("../src/preview/BrowserSession.ts", import.meta.url).href),
      import(new URL("../src/settings/DesktopPreviewCredentialBroker.ts", import.meta.url).href),
    ]);
  const brokerLayer = Layer.succeed(
    DesktopPreviewCredentialBroker.DesktopPreviewCredentialBroker,
    DesktopPreviewCredentialBroker.DesktopPreviewCredentialBroker.of({
      get: () => Effect.succeed(null),
      save: () => Effect.die("unexpected credential broker save"),
      remove: () => Effect.die("unexpected credential broker remove"),
      configureSession: () => Effect.succeed(false),
    }),
  );
  const service = await Effect.runPromise(
    BrowserSession.make.pipe(Effect.provide(brokerLayer), Effect.provide(NodeServices.layer)),
  );
  const scope = `preview-proxy-assurance-${process.pid}`;
  const partition = await Effect.runPromise(service.getPartition(scope));
  const browserSession = await Effect.runPromise(service.getSession(scope));

  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      partition,
      sandbox: true,
    },
  });

  try {
    process.stderr.write("assurance: loading login\n");
    await window.loadURL(`${targetOrigin}/login`);
    process.stderr.write("assurance: submitting login\n");
    const passwordNavigation = waitForNavigation(window.webContents);
    await window.webContents.executeJavaScript(
      `(() => {
      const input = document.querySelector('input[name="password"]');
      if (!(input instanceof HTMLInputElement)) throw new Error("password input missing");
      input.value = ${JSON.stringify(placeholder)};
      const form = input.form;
      if (!(form instanceof HTMLFormElement)) throw new Error("login form missing");
      form.requestSubmit();
    })()`,
    );
    await passwordNavigation;
    process.stderr.write("assurance: login redirected\n");

    const passwordResult = await window.webContents.executeJavaScript(`({
    url: location.href,
    text: document.body.innerText,
    html: document.documentElement.outerHTML,
  })`);
    const cookiesAfterLogin = await browserSession.cookies.get({ url: targetOrigin });

    const bypassNavigation = waitForNavigation(window.webContents);
    process.stderr.write("assurance: loading bypass\n");
    await window.loadURL(
      `${targetOrigin}/bypass?token=${encodeURIComponent(placeholder)}&return=%2Fready`,
    );
    await bypassNavigation;
    process.stderr.write("assurance: bypass redirected\n");
    const bypassResult = await window.webContents.executeJavaScript(`({
    url: location.href,
    text: document.body.innerText,
    html: document.documentElement.outerHTML,
  })`);
    const cookiesAfterBypass = await browserSession.cookies.get({ url: targetOrigin });

    const historyNavigation = waitForNavigation(window.webContents);
    window.webContents.goBack();
    await historyNavigation;
    process.stderr.write("assurance: history inspected\n");

    process.stdout.write(
      `${JSON.stringify({
        passwordResult,
        bypassResult,
        historyUrl: window.webContents.getURL(),
        loginCookiePresent: cookiesAfterLogin.some(
          (cookie) => cookie.name === "fixture-login" && cookie.value === "ok",
        ),
        bypassCookiePresent: cookiesAfterBypass.some(
          (cookie) => cookie.name === "fixture-bypass" && cookie.value === "ok",
        ),
      })}\n`,
    );
  } finally {
    window.destroy();
    app.quit();
  }
};

void run().catch((error) => {
  process.stderr.write(`assurance failed: ${error instanceof Error ? error.message : "unknown"}\n`);
  app.quit();
  process.exitCode = 1;
});
