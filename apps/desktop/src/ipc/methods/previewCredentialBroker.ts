import {
  PreviewCredentialBrokerGetResult,
  PreviewCredentialBrokerMetadata,
  PreviewCredentialBrokerScopeInput,
  PreviewCredentialBrokerWriteInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as DesktopPreviewCredentialBroker from "../../settings/DesktopPreviewCredentialBroker.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as IpcChannels from "../channels.ts";

const decodeWriteInput = Schema.decodeUnknownEffect(PreviewCredentialBrokerWriteInput);

export const getPreviewCredentialBroker = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_CREDENTIAL_BROKER_GET_CHANNEL,
  payload: PreviewCredentialBrokerScopeInput,
  result: PreviewCredentialBrokerGetResult,
  handler: Effect.fn("desktop.ipc.previewCredentialBroker.get")(function* (scope) {
    const broker = yield* DesktopPreviewCredentialBroker.DesktopPreviewCredentialBroker;
    return yield* broker.get(scope);
  }),
});

export const savePreviewCredentialBroker = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_CREDENTIAL_BROKER_SAVE_CHANNEL,
  // Decode in the handler so schema failures cannot echo credentials through generic IPC errors.
  payload: Schema.Unknown,
  result: PreviewCredentialBrokerMetadata,
  handler: Effect.fn("desktop.ipc.previewCredentialBroker.save")(function* (raw) {
    const input = yield* decodeWriteInput(raw).pipe(
      Effect.mapError(
        () =>
          new DesktopPreviewCredentialBroker.DesktopPreviewCredentialBrokerError({
            operation: "invalid-configuration",
          }),
      ),
    );
    const broker = yield* DesktopPreviewCredentialBroker.DesktopPreviewCredentialBroker;
    return yield* broker.save(input);
  }),
});

export const removePreviewCredentialBroker = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.PREVIEW_CREDENTIAL_BROKER_REMOVE_CHANNEL,
  payload: PreviewCredentialBrokerScopeInput,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.previewCredentialBroker.remove")(function* (scope) {
    const broker = yield* DesktopPreviewCredentialBroker.DesktopPreviewCredentialBroker;
    yield* broker.remove(scope);
  }),
});
