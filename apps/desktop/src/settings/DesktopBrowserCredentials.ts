import {
  BrowserCredentialProfileId,
  BrowserCredentialProfileMetadata,
  BrowserCredentialProfileWriteInput,
  type BrowserCredentialProfileDeleteInput,
  type BrowserCredentialProfileScopeInput,
  type BrowserCredentialPurpose,
} from "@t3tools/contracts";
import { fromLenientJson } from "@t3tools/shared/schemaJson";
import * as Context from "effect/Context";
import * as Crypto from "effect/Crypto";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Encoding from "effect/Encoding";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as ElectronSafeStorage from "../electron/ElectronSafeStorage.ts";

const REGISTRY_VERSION = 1;
const REGISTRY_FILE = "browser-credentials.json";

const StoredField = Schema.Struct({
  name: Schema.String,
  purpose: Schema.Literals(["password", "secret-url", "token"]),
  encryptedValue: Schema.String,
});

const StoredProfile = Schema.Struct({
  ...BrowserCredentialProfileMetadata.fields,
  fields: Schema.Array(StoredField),
});

const RegistryDocument = Schema.Struct({
  version: Schema.optionalKey(Schema.Number),
  profiles: Schema.optionalKey(Schema.Array(StoredProfile)),
});

const RegistryJson = fromLenientJson(RegistryDocument);
const decodeRegistry = Schema.decodeEffect(RegistryJson);
const encodeRegistry = Schema.encodeEffect(RegistryJson);

type StoredProfile = typeof StoredProfile.Type;

const BrowserCredentialStoreOperation = Schema.Literals([
  "read",
  "decode",
  "write",
  "vault-unavailable",
  "encrypt",
  "decrypt",
  "not-found",
  "scope-denied",
  "field-not-found",
  "expired",
  "invalid-profile",
  "consent-required",
]);

/** Deliberately bounded: causes and secret-bearing provider errors never cross IPC. */
export class DesktopBrowserCredentialError extends Schema.TaggedErrorClass<DesktopBrowserCredentialError>()(
  "DesktopBrowserCredentialError",
  {
    operation: BrowserCredentialStoreOperation,
  },
) {
  override get message(): string {
    return `Browser credential operation failed: ${this.operation}.`;
  }
}

export class DesktopBrowserCredentials extends Context.Service<
  DesktopBrowserCredentials,
  {
    readonly list: (
      scope: BrowserCredentialProfileScopeInput,
    ) => Effect.Effect<readonly BrowserCredentialProfileMetadata[], DesktopBrowserCredentialError>;
    readonly save: (
      input: BrowserCredentialProfileWriteInput,
    ) => Effect.Effect<BrowserCredentialProfileMetadata, DesktopBrowserCredentialError>;
    readonly remove: (
      input: BrowserCredentialProfileDeleteInput,
    ) => Effect.Effect<void, DesktopBrowserCredentialError>;
    readonly resolveForUse: (input: {
      readonly environmentId: string;
      readonly projectId: string;
      readonly profileId: string;
      readonly field: string;
      readonly purpose: BrowserCredentialPurpose;
    }) => Effect.Effect<
      { readonly profile: BrowserCredentialProfileMetadata; readonly value: string },
      DesktopBrowserCredentialError
    >;
    readonly recordUse: (input: {
      readonly profileId: string;
      readonly result: NonNullable<BrowserCredentialProfileMetadata["lastUseResult"]>;
    }) => Effect.Effect<void, DesktopBrowserCredentialError>;
  }
>()("@t3tools/desktop/settings/DesktopBrowserCredentials") {}

const publicMetadata = (profile: StoredProfile): BrowserCredentialProfileMetadata => ({
  ...profile,
  fields: profile.fields.map(({ name, purpose }) => ({ name, purpose })),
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

const normalizeWriteInput = (
  input: BrowserCredentialProfileWriteInput,
): BrowserCredentialProfileWriteInput | null => {
  const loginOrigin = exactOrigin(input.loginUrl);
  const allowedOrigins = [...new Set(input.allowedOrigins.map(exactOrigin))];
  const expiresAt = input.expiresAt === undefined ? undefined : DateTime.make(input.expiresAt);
  const secretUrlsAreAllowed = input.fields.every(
    (field) =>
      field.purpose !== "secret-url" ||
      field.value === undefined ||
      allowedOrigins.includes(exactOrigin(field.value)),
  );
  if (
    loginOrigin === null ||
    allowedOrigins.includes(null) ||
    !allowedOrigins.includes(loginOrigin) ||
    allowedOrigins.length === 0 ||
    input.fields.length === 0 ||
    new Set(input.fields.map((field) => field.name)).size !== input.fields.length ||
    !secretUrlsAreAllowed ||
    (expiresAt !== undefined && Option.isNone(expiresAt))
  ) {
    return null;
  }
  return {
    ...input,
    loginUrl: new URL(input.loginUrl).toString(),
    allowedOrigins: allowedOrigins as string[],
    ...(expiresAt === undefined || Option.isNone(expiresAt)
      ? {}
      : { expiresAt: DateTime.formatIso(expiresAt.value) }),
  };
};

export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const safeStorage = yield* ElectronSafeStorage.ElectronSafeStorage;
  const crypto = yield* Crypto.Crypto;
  const registryPath = path.join(environment.stateDir, REGISTRY_FILE);
  const semaphore = yield* Semaphore.make(1);

  const requireVault = Effect.fn("desktop.browserCredentials.requireVault")(function* () {
    const available = yield* safeStorage.isEncryptionAvailable.pipe(
      Effect.mapError(() => new DesktopBrowserCredentialError({ operation: "vault-unavailable" })),
    );
    const backend = yield* safeStorage.selectedStorageBackend;
    if (!available || Option.getOrUndefined(backend) === "basic_text") {
      return yield* new DesktopBrowserCredentialError({ operation: "vault-unavailable" });
    }
  });

  const read = Effect.fn("desktop.browserCredentials.read")(function* () {
    const raw = yield* fileSystem
      .readFileString(registryPath)
      .pipe(
        Effect.catch((error) =>
          error.reason._tag === "NotFound"
            ? Effect.succeed<string | null>(null)
            : Effect.fail(new DesktopBrowserCredentialError({ operation: "read" })),
        ),
      );
    if (raw === null) return [] as readonly StoredProfile[];
    const document = yield* decodeRegistry(raw).pipe(
      Effect.mapError(() => new DesktopBrowserCredentialError({ operation: "decode" })),
    );
    return document.profiles ?? [];
  });

  const write = Effect.fn("desktop.browserCredentials.write")(
    function* (profiles: readonly StoredProfile[]) {
      const encoded = yield* encodeRegistry({ version: REGISTRY_VERSION, profiles });
      const directory = path.dirname(registryPath);
      const suffix = yield* crypto.randomUUIDv4;
      const tempPath = `${registryPath}.${suffix}.tmp`;
      yield* fileSystem.makeDirectory(directory, { recursive: true });
      yield* fileSystem.writeFileString(tempPath, `${encoded}\n`, { mode: 0o600 });
      yield* fileSystem.rename(tempPath, registryPath);
    },
    Effect.mapError(() => new DesktopBrowserCredentialError({ operation: "write" })),
  );

  const list: DesktopBrowserCredentials["Service"]["list"] = (scope) =>
    read().pipe(
      Effect.map((profiles) =>
        profiles
          .filter(
            (profile) =>
              profile.environmentId === scope.environmentId &&
              profile.projectId === scope.projectId,
          )
          .map(publicMetadata),
      ),
      (effect) => semaphore.withPermit(effect),
    );

  const saveUnlocked = Effect.fn("desktop.browserCredentials.save")(function* (
    rawInput: BrowserCredentialProfileWriteInput,
  ) {
    const input = normalizeWriteInput(rawInput);
    if (input === null) {
      return yield* new DesktopBrowserCredentialError({ operation: "invalid-profile" });
    }
    yield* requireVault();
    const profiles = yield* read();
    const existing = input.id ? profiles.find((profile) => profile.id === input.id) : undefined;
    if (
      existing &&
      (existing.environmentId !== input.environmentId || existing.projectId !== input.projectId)
    ) {
      return yield* new DesktopBrowserCredentialError({ operation: "scope-denied" });
    }
    const encryptedByName = new Map(existing?.fields.map((field) => [field.name, field]));
    const fields: Array<StoredProfile["fields"][number]> = [];
    for (const field of input.fields) {
      if (field.value === undefined) {
        const retained = encryptedByName.get(field.name);
        if (!retained || retained.purpose !== field.purpose) {
          return yield* new DesktopBrowserCredentialError({ operation: "field-not-found" });
        }
        fields.push(retained);
        continue;
      }
      const encrypted = yield* safeStorage
        .encryptString(field.value)
        .pipe(Effect.mapError(() => new DesktopBrowserCredentialError({ operation: "encrypt" })));
      fields.push({
        name: field.name,
        purpose: field.purpose,
        encryptedValue: Encoding.encodeBase64(encrypted),
      });
    }
    const now = DateTime.formatIso(yield* DateTime.now);
    const id =
      input.id ?? BrowserCredentialProfileId.make(yield* crypto.randomUUIDv4.pipe(Effect.orDie));
    const next: StoredProfile = {
      id,
      environmentId: input.environmentId,
      projectId: input.projectId,
      label: input.label,
      environment: input.environment,
      loginUrl: input.loginUrl,
      ...(input.username === undefined ? {} : { username: input.username }),
      ...(input.roleLabel === undefined ? {} : { roleLabel: input.roleLabel }),
      allowedOrigins: input.allowedOrigins,
      fields,
      consent: input.consent,
      ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      ...(existing?.lastUsedAt === undefined ? {} : { lastUsedAt: existing.lastUsedAt }),
      ...(existing?.lastUseResult === undefined ? {} : { lastUseResult: existing.lastUseResult }),
    };
    yield* write([...profiles.filter((profile) => profile.id !== id), next]);
    return publicMetadata(next);
  });
  const save: DesktopBrowserCredentials["Service"]["save"] = (input) =>
    semaphore.withPermit(saveUnlocked(input));

  const removeUnlocked = Effect.fn("desktop.browserCredentials.remove")(function* (
    input: BrowserCredentialProfileDeleteInput,
  ) {
    const profiles = yield* read();
    const profile = profiles.find((candidate) => candidate.id === input.profileId);
    if (!profile) return;
    if (profile.environmentId !== input.environmentId || profile.projectId !== input.projectId) {
      return yield* new DesktopBrowserCredentialError({ operation: "scope-denied" });
    }
    yield* write(profiles.filter((candidate) => candidate.id !== input.profileId));
  });
  const remove: DesktopBrowserCredentials["Service"]["remove"] = (input) =>
    semaphore.withPermit(removeUnlocked(input));

  type ResolveForUseInput = Parameters<DesktopBrowserCredentials["Service"]["resolveForUse"]>[0];
  const resolveForUseUnlocked = Effect.fn("desktop.browserCredentials.resolveForUse")(function* (
    input: ResolveForUseInput,
  ) {
    yield* requireVault();
    const profiles = yield* read();
    const profile = profiles.find((candidate) => candidate.id === input.profileId);
    if (!profile) return yield* new DesktopBrowserCredentialError({ operation: "not-found" });
    if (profile.environmentId !== input.environmentId || profile.projectId !== input.projectId) {
      return yield* new DesktopBrowserCredentialError({ operation: "scope-denied" });
    }
    if (profile.expiresAt) {
      const expiresAt = DateTime.make(profile.expiresAt);
      if (
        Option.isNone(expiresAt) ||
        DateTime.toEpochMillis(expiresAt.value) <= (yield* Clock.currentTimeMillis)
      ) {
        return yield* new DesktopBrowserCredentialError({ operation: "expired" });
      }
    }
    if (profile.consent !== "always-for-project") {
      return yield* new DesktopBrowserCredentialError({ operation: "consent-required" });
    }
    const field = profile.fields.find(
      (candidate) => candidate.name === input.field && candidate.purpose === input.purpose,
    );
    if (!field) return yield* new DesktopBrowserCredentialError({ operation: "field-not-found" });
    const bytes = yield* Effect.fromResult(Encoding.decodeBase64(field.encryptedValue)).pipe(
      Effect.mapError(() => new DesktopBrowserCredentialError({ operation: "decrypt" })),
    );
    const value = yield* safeStorage
      .decryptString(bytes)
      .pipe(Effect.mapError(() => new DesktopBrowserCredentialError({ operation: "decrypt" })));
    return { profile: publicMetadata(profile), value };
  });
  const resolveForUse: DesktopBrowserCredentials["Service"]["resolveForUse"] = (input) =>
    semaphore.withPermit(resolveForUseUnlocked(input));

  type RecordUseInput = Parameters<DesktopBrowserCredentials["Service"]["recordUse"]>[0];
  const recordUseUnlocked = Effect.fn("desktop.browserCredentials.recordUse")(function* (
    input: RecordUseInput,
  ) {
    const profiles = yield* read();
    const now = DateTime.formatIso(yield* DateTime.now);
    yield* write(
      profiles.map((profile) =>
        profile.id === input.profileId
          ? { ...profile, lastUsedAt: now, lastUseResult: input.result, updatedAt: now }
          : profile,
      ),
    );
  });
  const recordUse: DesktopBrowserCredentials["Service"]["recordUse"] = (input) =>
    semaphore.withPermit(recordUseUnlocked(input));

  return DesktopBrowserCredentials.of({ list, save, remove, resolveForUse, recordUse });
});

export const layer = Layer.effect(DesktopBrowserCredentials, make);
