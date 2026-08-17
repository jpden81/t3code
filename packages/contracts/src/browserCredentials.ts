import { Schema } from "effect";

import { EnvironmentId, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const BrowserCredentialProfileId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));
export type BrowserCredentialProfileId = typeof BrowserCredentialProfileId.Type;

export const BrowserCredentialEnvironment = Schema.Literals(["development", "staging"]);
export type BrowserCredentialEnvironment = typeof BrowserCredentialEnvironment.Type;

export const BrowserCredentialPurpose = Schema.Literals(["password", "secret-url", "token"]);
export type BrowserCredentialPurpose = typeof BrowserCredentialPurpose.Type;

export const BrowserCredentialConsent = Schema.Literals([
  "always-for-project",
  "ask-each-time",
  "once",
]);
export type BrowserCredentialConsent = typeof BrowserCredentialConsent.Type;

const PublicUrl = Schema.String.check(Schema.isTrimmed())
  .check(Schema.isNonEmpty())
  .check(Schema.isMaxLength(2048));

const ExactOrigin = Schema.String.check(Schema.isTrimmed())
  .check(Schema.isNonEmpty())
  .check(Schema.isMaxLength(512));

export const BrowserCredentialFieldMetadata = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  purpose: BrowserCredentialPurpose,
});
export type BrowserCredentialFieldMetadata = typeof BrowserCredentialFieldMetadata.Type;

export const BrowserCredentialProfileMetadata = Schema.Struct({
  id: BrowserCredentialProfileId,
  environmentId: EnvironmentId,
  projectId: ProjectId,
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  environment: BrowserCredentialEnvironment,
  loginUrl: PublicUrl,
  username: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
  roleLabel: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
  allowedOrigins: Schema.Array(ExactOrigin),
  fields: Schema.Array(BrowserCredentialFieldMetadata),
  consent: BrowserCredentialConsent,
  expiresAt: Schema.optional(Schema.String),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  lastUsedAt: Schema.optional(Schema.String),
  lastUseResult: Schema.optional(
    Schema.Literals([
      "succeeded",
      "credential-invalid",
      "origin-not-allowed",
      "profile-expired",
      "vault-unavailable",
      "failed",
    ]),
  ),
});
export type BrowserCredentialProfileMetadata = typeof BrowserCredentialProfileMetadata.Type;

/** Desktop-only setup payload. Secret values must never cross server or MCP transports. */
export const BrowserCredentialProfileWriteInput = Schema.Struct({
  id: Schema.optional(BrowserCredentialProfileId),
  environmentId: EnvironmentId,
  projectId: ProjectId,
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  environment: BrowserCredentialEnvironment,
  loginUrl: PublicUrl,
  username: Schema.optional(Schema.String.check(Schema.isMaxLength(512))),
  roleLabel: Schema.optional(Schema.String.check(Schema.isMaxLength(128))),
  allowedOrigins: Schema.Array(ExactOrigin),
  consent: BrowserCredentialConsent,
  expiresAt: Schema.optional(Schema.String),
  fields: Schema.Array(
    Schema.Struct({
      name: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
      purpose: BrowserCredentialPurpose,
      /** Present for create or rotation; omitted to retain an existing encrypted value. */
      value: Schema.optional(
        Schema.String.check(Schema.isMinLength(1)).check(Schema.isMaxLength(32_768)),
      ),
    }),
  ),
});
export type BrowserCredentialProfileWriteInput = typeof BrowserCredentialProfileWriteInput.Type;

export const BrowserCredentialProfileScopeInput = Schema.Struct({
  environmentId: EnvironmentId,
  projectId: ProjectId,
});
export type BrowserCredentialProfileScopeInput = typeof BrowserCredentialProfileScopeInput.Type;

export const BrowserCredentialProfileDeleteInput = Schema.Struct({
  ...BrowserCredentialProfileScopeInput.fields,
  profileId: BrowserCredentialProfileId,
});
export type BrowserCredentialProfileDeleteInput = typeof BrowserCredentialProfileDeleteInput.Type;

export const BrowserCredentialProfileListResult = Schema.Array(BrowserCredentialProfileMetadata);
export type BrowserCredentialProfileListResult = typeof BrowserCredentialProfileListResult.Type;
