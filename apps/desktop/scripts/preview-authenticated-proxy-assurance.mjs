import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const __dirname = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const electronEntry = NodePath.join(
  __dirname,
  "preview-authenticated-proxy-assurance-electron.mjs",
);
const targetOrigin = "https://preview-authenticated.fixture.invalid";
const placeholder = "T3_AUTHENTICATED_PROXY_PLACEHOLDER";
const proxyUsername = "T3_PROXY_AUTH_USERNAME_SENTINEL";
const proxyPassword = "T3_PROXY_AUTH_PASSWORD_SENTINEL";
const expectedProxyAuthorization = `Basic ${Buffer.from(`${proxyUsername}:${proxyPassword}`).toString("base64")}`;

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

const readBody = async (request) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
};

const upstreamState = { placeholderReceived: false };
const handleUpstream = async (request, response) => {
  const requestUrl = new URL(request.url ?? "/", targetOrigin);
  if (request.method === "GET" && requestUrl.pathname === "/login") {
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(`<!doctype html><html><body>
      <form method="post" action="/login">
        <input name="password" type="password">
        <button type="submit">Sign in</button>
      </form>
    </body></html>`);
    return;
  }
  if (request.method === "POST" && requestUrl.pathname === "/login") {
    const form = new URLSearchParams((await readBody(request)).toString("utf8"));
    upstreamState.placeholderReceived = form.get("password") === placeholder;
    response.writeHead(upstreamState.placeholderReceived ? 302 : 401, {
      location: upstreamState.placeholderReceived ? "/authenticated" : "/failed",
      ...(upstreamState.placeholderReceived
        ? { "set-cookie": "authenticated-proxy=ok; HttpOnly; SameSite=Lax" }
        : {}),
    });
    response.end();
    return;
  }
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end(`<html><body>${requestUrl.pathname.slice(1)}</body></html>`);
};

const directState = { requestCount: 0 };
const direct = NodeHttp.createServer((_request, response) => {
  directState.requestCount += 1;
  response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  response.end("<html><body>direct-only</body></html>");
});

const proxyState = {
  requestCount: 0,
  challenged: false,
  authenticated: false,
};

const collectChild = (child) =>
  new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    const timeout = setTimeout(() => {
      child.kill();
      reject(
        new Error(`Electron assurance child timed out\nstdout:\n${stdout}\nstderr:\n${stderr}`),
      );
    }, 25_000);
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

const temporaryPath = NodeFS.mkdtempSync(
  NodePath.join(NodeOS.tmpdir(), "t3-preview-authenticated-proxy-assurance-"),
);
const caKeyPath = NodePath.join(temporaryPath, "ca-key.pem");
const caPath = NodePath.join(temporaryPath, "ca.pem");
const serverKeyPath = NodePath.join(temporaryPath, "server-key.pem");
const serverRequestPath = NodePath.join(temporaryPath, "server.csr");
const serverCertificatePath = NodePath.join(temporaryPath, "server.pem");
const extensionsPath = NodePath.join(temporaryPath, "server-extensions.cnf");
const userDataPath = NodePath.join(temporaryPath, "electron-user-data");
const statePath = NodePath.join(temporaryPath, "t3-state");

let upstreamPort;
let directPort;
let proxyPort;
let proxy;
let upstream;
try {
  NodeChildProcess.execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      caKeyPath,
      "-out",
      caPath,
      "-subj",
      "/CN=T3 Authenticated Proxy Assurance CA",
      "-days",
      "2",
    ],
    { stdio: "ignore" },
  );
  NodeChildProcess.execFileSync(
    "openssl",
    [
      "req",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      serverKeyPath,
      "-out",
      serverRequestPath,
      "-subj",
      "/CN=127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  NodeFS.writeFileSync(
    extensionsPath,
    "basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1,DNS:preview-authenticated.fixture.invalid\n",
    { mode: 0o600 },
  );
  NodeChildProcess.execFileSync(
    "openssl",
    [
      "x509",
      "-req",
      "-in",
      serverRequestPath,
      "-CA",
      caPath,
      "-CAkey",
      caKeyPath,
      "-CAcreateserial",
      "-out",
      serverCertificatePath,
      "-days",
      "1",
      "-sha256",
      "-extfile",
      extensionsPath,
    ],
    { stdio: "ignore" },
  );

  const tlsOptions = {
    key: NodeFS.readFileSync(serverKeyPath),
    cert: Buffer.concat([NodeFS.readFileSync(serverCertificatePath), NodeFS.readFileSync(caPath)]),
  };
  upstream = NodeHttps.createServer(tlsOptions, handleUpstream);
  upstreamPort = await listen(upstream);
  directPort = await listen(direct);
  const directOrigin = `http://127.0.0.1:${directPort}`;

  proxy = NodeHttps.createServer(tlsOptions, (_request, response) => {
    response.writeHead(400);
    response.end("CONNECT required");
  });
  proxy.on("connect", (request, clientSocket, head) => {
    proxyState.requestCount += 1;
    if (request.headers["proxy-authorization"] !== expectedProxyAuthorization) {
      proxyState.challenged = true;
      clientSocket.end(
        'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="T3 assurance"\r\nContent-Length: 0\r\n\r\n',
      );
      return;
    }

    proxyState.authenticated = true;
    const upstreamSocket = NodeNet.connect(upstreamPort, "127.0.0.1", () => {
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstreamSocket.write(head);
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
    });
    upstreamSocket.on("error", () => clientSocket.destroy());
    clientSocket.on("error", () => upstreamSocket.destroy());
  });
  proxyPort = await listen(proxy);

  const previousDevServerUrl = process.env.VITE_DEV_SERVER_URL;
  process.env.VITE_DEV_SERVER_URL = "preview-authenticated-proxy-assurance";
  const { resolveElectronLaunchCommand } = await import("./electron-launcher.mjs");
  if (previousDevServerUrl === undefined) delete process.env.VITE_DEV_SERVER_URL;
  else process.env.VITE_DEV_SERVER_URL = previousDevServerUrl;
  const electronCommand = resolveElectronLaunchCommand([
    electronEntry,
    String(proxyPort),
    targetOrigin,
    directOrigin,
    userDataPath,
    statePath,
    caPath,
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
  assert(!combinedOutput.includes(proxyUsername), "proxy username leaked into child output");
  assert(!combinedOutput.includes(proxyPassword), "proxy password leaked into child output");
  assert(
    result.stdout.trim().length > 0,
    `Electron assurance child returned no result\nstderr:\n${result.stderr}`,
  );
  const browserResult = JSON.parse(result.stdout.trim());
  assert(
    proxyState.challenged,
    `proxy did not issue an authentication challenge (${JSON.stringify({ proxyState, browserResult })})`,
  );
  assert(proxyState.authenticated, "Electron did not answer the proxy challenge");
  assert(upstreamState.placeholderReceived, "placeholder did not traverse the TLS proxy");
  assert(directState.requestCount > 0, "disallowed origin was not reached directly");
  assert(browserResult.finalUrl === `${targetOrigin}/authenticated`, "login was not completed");
  assert(browserResult.directText === "direct-only", "disallowed origin did not bypass proxy");
  assert(
    browserResult.registrySecretLeakage === false,
    "registry retained plaintext authentication",
  );

  process.stdout.write(
    `${JSON.stringify({
      status: "passed",
      proxyChallenges: true,
      proxyAuthentication: true,
      caPinning: true,
      exactOriginRouting: true,
      placeholderTransport: true,
      browserSecretLeakage: false,
      outputSecretLeakage: false,
    })}\n`,
  );
} finally {
  if (proxyPort !== undefined) await close(proxy);
  if (directPort !== undefined) await close(direct);
  if (upstreamPort !== undefined) await close(upstream);
  NodeFS.rmSync(temporaryPath, { recursive: true, force: true });
}
