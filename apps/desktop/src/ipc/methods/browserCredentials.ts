import {
  BrowserCredentialProfileDeleteInput,
  BrowserCredentialProfileListResult,
  BrowserCredentialProfileMetadata,
  BrowserCredentialProfileScopeInput,
  BrowserCredentialProfileWriteInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopBrowserCredentials from "../../settings/DesktopBrowserCredentials.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as IpcChannels from "../channels.ts";

const decodeBrowserCredentialProfileWriteInput = Schema.decodeUnknownEffect(
  BrowserCredentialProfileWriteInput,
);

export const listBrowserCredentials = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.BROWSER_CREDENTIAL_LIST_CHANNEL,
  payload: BrowserCredentialProfileScopeInput,
  result: BrowserCredentialProfileListResult,
  handler: Effect.fn("desktop.ipc.browserCredentials.list")(function* (scope) {
    const store = yield* DesktopBrowserCredentials.DesktopBrowserCredentials;
    return yield* store.list(scope);
  }),
});

export const saveBrowserCredential = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.BROWSER_CREDENTIAL_SAVE_CHANNEL,
  // Decode inside the handler so a schema failure cannot echo a secret field
  // through the generic IPC error channel.
  payload: Schema.Unknown,
  result: BrowserCredentialProfileMetadata,
  handler: Effect.fn("desktop.ipc.browserCredentials.save")(function* (raw) {
    const input = yield* decodeBrowserCredentialProfileWriteInput(raw).pipe(
      Effect.mapError(
        () =>
          new DesktopBrowserCredentials.DesktopBrowserCredentialError({
            operation: "invalid-profile",
          }),
      ),
    );
    const store = yield* DesktopBrowserCredentials.DesktopBrowserCredentials;
    return yield* store.save(input);
  }),
});

export const removeBrowserCredential = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.BROWSER_CREDENTIAL_REMOVE_CHANNEL,
  payload: BrowserCredentialProfileDeleteInput,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.browserCredentials.remove")(function* (input) {
    const store = yield* DesktopBrowserCredentials.DesktopBrowserCredentials;
    yield* store.remove(input);
  }),
});
