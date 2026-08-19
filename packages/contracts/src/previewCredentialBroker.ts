import { Schema } from "effect";

import { EnvironmentId, TrimmedNonEmptyString } from "./baseSchemas.ts";

const ExactOrigin = Schema.String.check(Schema.isTrimmed())
  .check(Schema.isNonEmpty())
  .check(Schema.isMaxLength(512));

const ProxyUrl = Schema.String.check(Schema.isTrimmed())
  .check(Schema.isNonEmpty())
  .check(Schema.isMaxLength(2048));

export const PreviewCredentialBrokerMetadata = Schema.Struct({
  environmentId: EnvironmentId,
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  proxyUrl: ProxyUrl,
  allowedOrigins: Schema.Array(ExactOrigin),
  caFingerprint256: Schema.String.check(Schema.isMaxLength(128)),
  updatedAt: Schema.String,
});
export type PreviewCredentialBrokerMetadata = typeof PreviewCredentialBrokerMetadata.Type;

/** Desktop-host setup payload. Authentication values must never cross server or MCP transports. */
export const PreviewCredentialBrokerWriteInput = Schema.Struct({
  environmentId: EnvironmentId,
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  proxyUrl: ProxyUrl,
  allowedOrigins: Schema.Array(ExactOrigin),
  /** Omit either value during an update to retain the encrypted value already in the host vault. */
  username: Schema.optional(
    Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(32_768)),
  ),
  password: Schema.optional(
    Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(32_768)),
  ),
  /** PEM-encoded broker root CA. Omit during an update to retain the pinned fingerprint. */
  caCertificatePem: Schema.optional(
    Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(65_536)),
  ),
});
export type PreviewCredentialBrokerWriteInput = typeof PreviewCredentialBrokerWriteInput.Type;

export const PreviewCredentialBrokerScopeInput = Schema.Struct({
  environmentId: EnvironmentId,
});
export type PreviewCredentialBrokerScopeInput = typeof PreviewCredentialBrokerScopeInput.Type;

export const PreviewCredentialBrokerGetResult = Schema.NullOr(PreviewCredentialBrokerMetadata);
export type PreviewCredentialBrokerGetResult = typeof PreviewCredentialBrokerGetResult.Type;
