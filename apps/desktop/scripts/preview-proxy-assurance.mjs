import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const electronEntry = NodePath.join(__dirname, "preview-proxy-assurance-electron.mjs");
const targetOrigin = "http://preview.fixture.invalid";
const placeholder = "T3_PROXY_PLACEHOLDER_NOT_A_SECRET";
const sentinelSecret = "t3-sentinel-real-secret-never-reaches-browser";

const readBody = async (request) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
};

const listen = (server) =>
  new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.removeListener("error", reject);
      const address = server.address();
      if (!address || typeof address === "string") {
        reject(new Error("fixture server did not expose a TCP port"));
        return;
      }
      resolve(address.port);
    });
  });

const close = (server) => new Promise((resolve) => server.close(resolve));

const upstreamObservations = {
  passwordSecretReceived: false,
  bypassSecretReceived: false,
};

const upstream = NodeHttp.createServer(async (request, response) => {
  const requestUrl = new URL(request.url ?? "/", targetOrigin);

  if (request.method === "GET" && requestUrl.pathname === "/login") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html>
      <html><body>
        <form method="post" action="/login">
          <input name="username" value="fixture-user@example.invalid">
          <input name="password" type="password">
          <button type="submit">Sign in</button>
        </form>
      </body></html>`);
    return;
  }

  if (request.method === "POST" && requestUrl.pathname === "/login") {
    const body = (await readBody(request)).toString("utf8");
    const form = new URLSearchParams(body);
    upstreamObservations.passwordSecretReceived = form.get("password") === sentinelSecret;
    response.writeHead(upstreamObservations.passwordSecretReceived ? 302 : 401, {
      location: upstreamObservations.passwordSecretReceived ? "/authenticated" : "/login-failed",
      ...(upstreamObservations.passwordSecretReceived
        ? { "set-cookie": "fixture-login=ok; HttpOnly; SameSite=Lax" }
        : {}),
    });
    response.end();
    return;
  }

  if (request.method === "GET" && requestUrl.pathname === "/bypass") {
    upstreamObservations.bypassSecretReceived =
      requestUrl.searchParams.get("token") === sentinelSecret;
    response.writeHead(upstreamObservations.bypassSecretReceived ? 302 : 401, {
      location: upstreamObservations.bypassSecretReceived ? "/ready" : "/bypass-failed",
      ...(upstreamObservations.bypassSecretReceived
        ? { "set-cookie": "fixture-bypass=ok; HttpOnly; SameSite=Lax" }
        : {}),
    });
    response.end();
    return;
  }

  if (
    ["/authenticated", "/ready", "/login-failed", "/bypass-failed"].includes(requestUrl.pathname)
  ) {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<html><body>${requestUrl.pathname.slice(1)}</body></html>`);
    return;
  }

  response.writeHead(404);
  response.end("not found");
});

const proxyObservations = {
  requestCount: 0,
  preSubstitutionSecretSeen: false,
  passwordBodySubstituted: false,
  bypassQuerySubstituted: false,
};

const proxy = NodeHttp.createServer(async (request, response) => {
  proxyObservations.requestCount += 1;
  const body = await readBody(request);
  const rawUrl = request.url ?? "/";
  const rawBody = body.toString("utf8");
  proxyObservations.preSubstitutionSecretSeen ||=
    rawUrl.includes(sentinelSecret) || rawBody.includes(sentinelSecret);

  const substitutedUrl = rawUrl.replaceAll(
    encodeURIComponent(placeholder),
    encodeURIComponent(sentinelSecret),
  );
  const substitutedBody = rawBody.replaceAll(
    encodeURIComponent(placeholder),
    encodeURIComponent(sentinelSecret),
  );
  proxyObservations.passwordBodySubstituted ||=
    rawBody.includes(encodeURIComponent(placeholder)) && substitutedBody.includes(sentinelSecret);
  proxyObservations.bypassQuerySubstituted ||=
    rawUrl.includes(encodeURIComponent(placeholder)) && substitutedUrl.includes(sentinelSecret);

  const targetUrl = new URL(substitutedUrl);
  const upstreamRequest = NodeHttp.request(
    {
      hostname: "127.0.0.1",
      port: upstream.address().port,
      method: request.method,
      path: `${targetUrl.pathname}${targetUrl.search}`,
      headers: {
        ...request.headers,
        host: targetUrl.host,
        "content-length": Buffer.byteLength(substitutedBody),
      },
    },
    (upstreamResponse) => {
      response.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
      upstreamResponse.pipe(response);
    },
  );
  upstreamRequest.on("error", (error) => {
    response.writeHead(502);
    response.end("fixture upstream unavailable");
    process.stderr.write(`fixture proxy upstream error: ${error.message}\n`);
  });
  upstreamRequest.end(substitutedBody);
});

const collectChild = (child) =>
  new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill();
      reject(
        new Error(`Electron assurance child timed out\nstdout:\n${stdout}\nstderr:\n${stderr}`),
      );
    }, 20_000);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timeout);
      resolve({ code, signal, stdout, stderr });
    });
  });

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

let upstreamPort;
let proxyPort;
let userDataPath;
try {
  upstreamPort = await listen(upstream);
  proxyPort = await listen(proxy);
  userDataPath = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-preview-proxy-assurance-"));

  const previousDevServerUrl = process.env.VITE_DEV_SERVER_URL;
  process.env.VITE_DEV_SERVER_URL = "preview-proxy-assurance";
  const { resolveElectronLaunchCommand } = await import("./electron-launcher.mjs");
  if (previousDevServerUrl === undefined) delete process.env.VITE_DEV_SERVER_URL;
  else process.env.VITE_DEV_SERVER_URL = previousDevServerUrl;
  const electronCommand = resolveElectronLaunchCommand([
    electronEntry,
    String(proxyPort),
    targetOrigin,
    placeholder,
    userDataPath,
  ]);
  const isolatedElectronPath = NodePath.join(
    NodePath.dirname(electronCommand.electronPath),
    "Electron",
  );
  const childEnv = { ...process.env };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  const child = NodeChildProcess.spawn(isolatedElectronPath, electronCommand.args, {
    cwd: NodePath.resolve(__dirname, ".."),
    env: childEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const result = await collectChild(child);
  const combinedOutput = `${result.stdout}\n${result.stderr}`;

  assert(result.code === 0, `Electron assurance child failed (${result.code ?? result.signal})`);
  assert(!combinedOutput.includes(sentinelSecret), "sentinel secret leaked into Electron output");
  const browserResult = JSON.parse(result.stdout.trim());
  const browserCapture = JSON.stringify(browserResult);
  assert(!browserCapture.includes(sentinelSecret), "sentinel secret reached browser-visible state");
  assert(
    upstreamObservations.passwordSecretReceived,
    "upstream did not receive substituted password",
  );
  assert(
    upstreamObservations.bypassSecretReceived,
    "upstream did not receive substituted bypass token",
  );
  assert(proxyObservations.passwordBodySubstituted, "proxy did not substitute the password body");
  assert(proxyObservations.bypassQuerySubstituted, "proxy did not substitute the bypass query");
  assert(
    !proxyObservations.preSubstitutionSecretSeen,
    "browser sent the sentinel before substitution",
  );
  assert(browserResult.loginCookiePresent, "browser did not retain the authenticated login cookie");
  assert(browserResult.bypassCookiePresent, "browser did not retain the bypass cookie");
  assert(
    browserResult.passwordResult.url === `${targetOrigin}/authenticated`,
    "login URL was not sanitized",
  );
  assert(
    browserResult.bypassResult.url === `${targetOrigin}/ready`,
    "bypass URL was not sanitized",
  );
  assert(
    !browserResult.historyUrl.includes(sentinelSecret),
    "browser history retained the sentinel secret",
  );

  process.stdout.write(
    `${JSON.stringify({
      status: "passed",
      requestsObserved: proxyObservations.requestCount,
      passwordBodySubstitution: true,
      bypassQuerySubstitution: true,
      browserSecretLeakage: false,
      outputSecretLeakage: false,
    })}\n`,
  );
} finally {
  if (proxyPort !== undefined) await close(proxy);
  if (upstreamPort !== undefined) await close(upstream);
  if (userDataPath !== undefined) NodeFS.rmSync(userDataPath, { recursive: true, force: true });
}
