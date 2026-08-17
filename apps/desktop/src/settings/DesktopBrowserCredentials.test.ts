import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";
import { saveBrowserCredential } from "../ipc/methods/browserCredentials.ts";
import * as DesktopBrowserCredentials from "./DesktopBrowserCredentials.ts";

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();
const environmentId = EnvironmentId.make("environment-1");
const projectId = ProjectId.make("project-1");
const SENTINEL = "T3_BROWSER_SECRET_SENTINEL_7f6d2e";
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

function makeSafeStorageLayer(backend?: string) {
  return Layer.succeed(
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
}

function makeLayer(baseDir: string, backend?: string) {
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
  return DesktopBrowserCredentials.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(environmentLayer, makeSafeStorageLayer(backend), NodeServices.layer),
    ),
  );
}

const withStore = <A, E, R>(
  effect: Effect.Effect<A, E, R | DesktopBrowserCredentials.DesktopBrowserCredentials>,
  backend?: string,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const baseDir = yield* fileSystem.makeTempDirectoryScoped({
      prefix: "t3-browser-credentials-test-",
    });
    return yield* effect.pipe(Effect.provide(makeLayer(baseDir, backend)));
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped);

const profileInput = {
  environmentId,
  projectId,
  label: "Dev portal",
  environment: "development" as const,
  loginUrl: "https://dev.example.com/login",
  username: "test@example.com",
  allowedOrigins: ["https://dev.example.com", "https://identity.example.com"],
  consent: "always-for-project" as const,
  fields: [{ name: "password", purpose: "password" as const, value: SENTINEL }],
};

describe("DesktopBrowserCredentials", () => {
  it.effect("persists only encrypted values and returns redacted metadata", () =>
    withStore(
      Effect.gen(function* () {
        const environment = yield* DesktopEnvironment.DesktopEnvironment;
        const fileSystem = yield* FileSystem.FileSystem;
        const store = yield* DesktopBrowserCredentials.DesktopBrowserCredentials;
        const saved = yield* store.save(profileInput);
        const listed = yield* store.list({ environmentId, projectId });
        const raw = yield* fileSystem.readFileString(
          environment.path.join(environment.stateDir, "browser-credentials.json"),
        );

        assert.deepEqual(listed, [saved]);
        assert.notInclude(encodeUnknownJson(listed), SENTINEL);
        assert.notInclude(raw, SENTINEL);

        const resolved = yield* store.resolveForUse({
          environmentId,
          projectId,
          profileId: saved.id,
          field: "password",
          purpose: "password",
        });
        assert.strictEqual(resolved.value, SENTINEL);
      }),
    ),
  );

  it.effect("retains omitted fields during metadata edits and rotates explicit values", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopBrowserCredentials.DesktopBrowserCredentials;
        const saved = yield* store.save(profileInput);
        yield* store.save({
          ...profileInput,
          id: saved.id,
          label: "Renamed portal",
          fields: [{ name: "password", purpose: "password" }],
        });
        const retained = yield* store.resolveForUse({
          environmentId,
          projectId,
          profileId: saved.id,
          field: "password",
          purpose: "password",
        });
        assert.strictEqual(retained.value, SENTINEL);

        const rotatedSecret = "T3_BROWSER_ROTATED_SENTINEL_b825";
        yield* store.save({
          ...profileInput,
          id: saved.id,
          fields: [{ name: "password", purpose: "password", value: rotatedSecret }],
        });
        const rotated = yield* store.resolveForUse({
          environmentId,
          projectId,
          profileId: saved.id,
          field: "password",
          purpose: "password",
        });
        assert.strictEqual(rotated.value, rotatedSecret);
      }),
    ),
  );

  it.effect("fails closed across projects and disallowed profile origins", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopBrowserCredentials.DesktopBrowserCredentials;
        const saved = yield* store.save(profileInput);
        const crossProject = yield* Effect.exit(
          store.resolveForUse({
            environmentId,
            projectId: ProjectId.make("project-2"),
            profileId: saved.id,
            field: "password",
            purpose: "password",
          }),
        );
        const invalidOrigin = yield* Effect.exit(
          store.save({
            ...profileInput,
            loginUrl: "https://lookalike.example.net/login",
          }),
        );
        const invalidSecretUrlOrigin = yield* Effect.exit(
          store.save({
            ...profileInput,
            fields: [
              {
                name: "deployment-bypass",
                purpose: "secret-url",
                value: "https://lookalike.example.net/bypass?token=private",
              },
            ],
          }),
        );
        const invalidExpiry = yield* Effect.exit(
          store.save({ ...profileInput, expiresAt: "not-a-date" }),
        );

        assert.isTrue(crossProject._tag === "Failure");
        assert.isTrue(invalidOrigin._tag === "Failure");
        assert.isTrue(invalidSecretUrlOrigin._tag === "Failure");
        assert.isTrue(invalidExpiry._tag === "Failure");
        assert.notInclude(encodeUnknownJson(crossProject), SENTINEL);
        assert.notInclude(encodeUnknownJson(invalidOrigin), SENTINEL);
        assert.notInclude(encodeUnknownJson(invalidSecretUrlOrigin), SENTINEL);
        assert.notInclude(encodeUnknownJson(invalidExpiry), SENTINEL);
      }),
    ),
  );

  it.effect("redacts secret-bearing IPC schema failures", () =>
    withStore(
      Effect.gen(function* () {
        const exit = yield* Effect.exit(
          saveBrowserCredential.handler({
            ...profileInput,
            label: "",
            fields: [{ name: "password", purpose: "password", value: SENTINEL }],
          }),
        );

        assert.isTrue(exit._tag === "Failure");
        assert.notInclude(encodeUnknownJson(exit), SENTINEL);
      }),
    ),
  );

  it.effect("rejects Electron's unprotected Linux basic_text backend", () =>
    withStore(
      Effect.gen(function* () {
        const store = yield* DesktopBrowserCredentials.DesktopBrowserCredentials;
        const exit = yield* Effect.exit(store.save(profileInput));
        assert.isTrue(exit._tag === "Failure");
        assert.notInclude(encodeUnknownJson(exit), SENTINEL);
      }),
      "basic_text",
    ),
  );
});
